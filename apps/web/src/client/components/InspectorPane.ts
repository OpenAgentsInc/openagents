import { Command, Component, Mount, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Cause, Effect, Option, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  AgentRuntimeCapabilities,
  AgentRuntimeKind
} from "@openagentsinc/shared/agent-runtimes.ts"
import {
  extractKnowledgeArtifactsFromSnapshot,
  KnowledgeCanvasItem,
  KnowledgeDraftItem,
  KnowledgeSourceItem,
  WorkspaceModeKind
} from "@openagentsinc/shared/briefings.ts"
import { PreviewSessionSnapshotSchema } from "@openagentsinc/shared/preview-schema.ts"
import {
  closeRightPanelTab,
  createEmptyThreadRightPanelState,
  focusRightPanelTab,
  isTabPinnedReference,
  legacyInspectorTabToRightPanelTab,
  makeFileTab,
  makePinnedReferenceTabId,
  makePullRequestTab,
  makeSideChatTab,
  makeSingletonTab,
  openOrFocusTab,
  PinnedReferenceTab,
  readLocalRightPanelLayout,
  reorderRightPanelTabs,
  reopenLastClosedRightPanelTab,
  resizeRightPanel,
  resolveAdaptiveWorkbenchTabs,
  RIGHT_PANEL_MAX_WIDTH_PX,
  RIGHT_PANEL_MIN_WIDTH_PX,
  rightPanelTabToLegacyInspectorTab,
  RightPanelTabKind,
  type RightPanelTab,
  ThreadRightPanelState,
  toggleRightPanelMaximized,
  writeLocalRightPanelLayout
} from "@openagentsinc/shared/right-panel.ts"
import { PullRequestDetail } from "@openagentsinc/shared/source-control.ts"
import { SessionSnapshot, type ToolCallEntry } from "@openagentsinc/shared/wire.ts"
import {
  DiffReviewCommentChip,
  SessionRewindResponse,
  WorkspaceDiffSourceSchema,
  WorkspaceGenerateGitTextResult,
  WorkspaceGitActionRequest,
  WorkspaceGitActionResult,
  WorkspaceGitHookLine,
  WorkspaceGitStatus,
  WorkspaceTurnCheckpointSummary,
  type WorkspaceDiffSource
} from "@openagentsinc/shared/workspace.ts"
import { SideChatMessage, SideChatPane } from "@openagentsinc/ui/ai"
import { dispatchComposerContextChip, dispatchComposerPrefill } from "@openagentsinc/ui/composer/prosemirror"
import { Icon } from "@openagentsinc/ui/icons"
import { Alert, Badge, Button, Card, CollapsiblePanel, EmptyMessage, Input, LoadingIndicator } from "@openagentsinc/ui/primitives"
import { LazyTerminalWorkspace } from "@openagentsinc/ui/terminal"
import { DiffPanel, FileEditor, GitActionsBar, PreviewPane, PullRequestReviewPane, RightPanelTabs } from "@openagentsinc/ui/workbench"
import {
  WorkspaceDiffQuery,
  WorkspaceFileQuery,
  WorkspaceTreeQuery,
  type WorkspaceQueryError
} from "../queries/WorkspaceQueries.ts"
import { invokeDesktopRpc } from "../services/DesktopBridge.ts"

export const InspectorTab = Schema.Literals(["diffs", "files", "preview", "terminal", "activity"])
export type InspectorTab = typeof InspectorTab.Type

export const RightPanelOpenRequest = Schema.Struct({
  nonce: Schema.Number,
  kind: RightPanelTabKind,
  filePath: Schema.optional(Schema.String),
  prompt: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String)
})
export type RightPanelOpenRequest = typeof RightPanelOpenRequest.Type

export const InspectorRemotePrSummary = Schema.Struct({
  url: Schema.String,
  title: Schema.optional(Schema.String),
  branch: Schema.optional(Schema.String),
  status: Schema.optional(Schema.String)
})
export type InspectorRemotePrSummary = typeof InspectorRemotePrSummary.Type

export const InspectorRemoteArtifactSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: Schema.optional(Schema.String),
  summary: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String)
})
export type InspectorRemoteArtifactSummary = typeof InspectorRemoteArtifactSummary.Type

export const InspectorPaneProps = Schema.Struct({
  sessionId: Schema.String,
  activeTab: InspectorTab,
  snapshot: Schema.NullOr(SessionSnapshot),
  parentTitle: Schema.optional(Schema.String),
  pullRequestDetail: Schema.optional(Schema.NullOr(PullRequestDetail)),
  openTabRequest: Schema.optional(Schema.NullOr(RightPanelOpenRequest)),
  reopenClosedTabNonce: Schema.optional(Schema.Number),
  initialSelectedFile: Schema.optional(Schema.NullOr(Schema.String)),
  isDesktop: Schema.optional(Schema.Boolean),
  canEdit: Schema.optional(Schema.Boolean),
  activeHarness: Schema.optional(Schema.String),
  floatingPreview: Schema.optional(Schema.Boolean),
  runtimeId: Schema.optional(Schema.NullOr(Schema.String)),
  runtimeLabel: Schema.optional(Schema.NullOr(Schema.String)),
  runtimeKind: Schema.optional(Schema.NullOr(AgentRuntimeKind)),
  runtimeCapabilities: Schema.optional(Schema.NullOr(AgentRuntimeCapabilities)),
  remoteSessionId: Schema.optional(Schema.NullOr(Schema.String)),
  remoteSessionUrl: Schema.optional(Schema.NullOr(Schema.String)),
  remoteSessionStatus: Schema.optional(Schema.NullOr(Schema.String)),
  remotePullRequests: Schema.optional(Schema.Array(InspectorRemotePrSummary)),
  remoteArtifacts: Schema.optional(Schema.Array(InspectorRemoteArtifactSummary)),
  workspaceMode: Schema.optional(WorkspaceModeKind),
  knowledgeSources: Schema.optional(Schema.Array(KnowledgeSourceItem)),
  knowledgeCanvasItems: Schema.optional(Schema.Array(KnowledgeCanvasItem)),
  knowledgeDrafts: Schema.optional(Schema.Array(KnowledgeDraftItem)),
  pinnedReferenceTabs: Schema.optional(Schema.Array(PinnedReferenceTab)),
  activePinnedRefId: Schema.optional(Schema.NullOr(Schema.String))
})
export type InspectorPaneProps = typeof InspectorPaneProps.Type

const CheckpointListPayloadSchema = Schema.Struct({
  checkpoints: Schema.Array(WorkspaceTurnCheckpointSummary),
  harness: Schema.String,
  supportsConversationRollback: Schema.Boolean,
  supportsPortableHandoffFork: Schema.Boolean
})

const RewindTargetSchema = Schema.Struct({
  turnId: Schema.String,
  ordinal: Schema.Number,
  promptPreview: Schema.String
})

export const InspectorPaneModel = Schema.Struct({
  dir: Schema.String,
  selectedFile: Schema.NullOr(Schema.String),
  fileFilter: Schema.String,
  refreshNonce: Schema.Number,
  // 4-source diff state
  diffSource: WorkspaceDiffSourceSchema,
  diffBaseRef: Schema.String,
  diffCommitSha: Schema.String,
  diffTurnId: Schema.String,
  diffRepoDir: Schema.String,
  diffIgnoreWhitespace: Schema.Boolean,
  // File editor save state
  savingFile: Schema.Boolean,
  saveError: Schema.NullOr(Schema.String),
  saveNotice: Schema.NullOr(Schema.String),
  // Git actions state
  gitStatus: Schema.NullOr(WorkspaceGitStatus),
  gitStatusSessionId: Schema.String,
  gitBusy: Schema.Boolean,
  gitGeneratingText: Schema.Boolean,
  gitGeneratedCommitMessage: Schema.String,
  gitGeneratedPrTitle: Schema.String,
  gitGeneratedPrBody: Schema.String,
  gitHookLines: Schema.Array(WorkspaceGitHookLine),
  gitLastError: Schema.NullOr(Schema.String),
  gitLastPrUrl: Schema.NullOr(Schema.String),
  gitLastPrNumber: Schema.NullOr(Schema.Number),
  // Checkpoint timeline & rewind state
  checkpoints: Schema.Array(WorkspaceTurnCheckpointSummary),
  checkpointsSessionId: Schema.String,
  checkpointsLoading: Schema.Boolean,
  checkpointHarness: Schema.String,
  supportsConversationRollback: Schema.Boolean,
  rewindTarget: Schema.NullOr(RewindTargetSchema),
  rewindBusy: Schema.Boolean,
  rewindError: Schema.NullOr(Schema.String),
  rewindErrorCode: Schema.NullOr(Schema.String),
  rewindNotice: Schema.NullOr(Schema.String),
  // Multi-tab per-thread right panel & side chat state
  panelState: ThreadRightPanelState,
  appliedOpenRequestNonce: Schema.Number,
  appliedReopenNonce: Schema.Number,
  sideChatId: Schema.NullOr(Schema.String),
  sideChatTitle: Schema.String,
  sideChatMessages: Schema.Array(SideChatMessage),
  sideChatStreaming: Schema.Boolean,
  sideChatPromoting: Schema.Boolean,
  sideChatPromotedId: Schema.NullOr(Schema.String),
  sideChatError: Schema.NullOr(Schema.String)
})
export type InspectorPaneModel = typeof InspectorPaneModel.Type

export const InspectorPaneMessage = UiSchema.TaggedEnum({
  SelectedTab: { tab: Schema.String },
  SelectedPanelTabId: { tabId: Schema.String },
  ClosedPanelTabId: { tabId: Schema.String },
  ReorderedPanelTabs: { fromIndex: Schema.Number, toIndex: Schema.Number },
  AddedPanelTabKind: { kind: RightPanelTabKind },
  ReopenedClosedPanelTab: {},
  ClickedTogglePinActiveTab: {},
  SelectedPinnedRefTab: { pinId: Schema.String },
  UnpinnedRefTab: { pinId: Schema.String },
  ToggledPanelMaximize: {},
  ResizedPanelWidth: { widthPx: Schema.Number },
  SyncedExternalTabRequest: { request: RightPanelOpenRequest },
  SyncedExternalReopen: { nonce: Schema.Number },
  SentSideChatPrompt: { text: Schema.String },
  CompletedSideChatPrompt: {
    ok: Schema.Boolean,
    sideChatId: Schema.NullOr(Schema.String),
    title: Schema.String,
    assistantText: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  RequestedPromoteSideChat: {},
  CompletedPromoteSideChat: {
    ok: Schema.Boolean,
    conversationId: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  ClickedOpenPromotedSideChat: { conversationId: Schema.String },
  ClickedInsertSideChatToMain: { text: Schema.String },
  ClickedClearSideChat: {},
  OpenedDir: { dir: Schema.String },
  SelectedFile: { path: Schema.NullOr(Schema.String) },
  UpdatedFileFilter: { value: Schema.String },
  ClickedRefresh: {},
  ClickedClose: {},
  SentTerminalSelection: {
    terminalId: Schema.String,
    terminalLabel: Schema.String,
    text: Schema.String,
    lineStart: Schema.Number,
    lineEnd: Schema.Number
  },
  OpenedTerminalFile: { path: Schema.String },
  ToggledTerminalDock: {},
  // DiffPanel events
  ChangedDiffSource: { source: WorkspaceDiffSourceSchema },
  SelectedDiffBaseRef: { baseRef: Schema.String },
  SelectedDiffCommit: { commitSha: Schema.String },
  SelectedDiffTurn: { turnId: Schema.String },
  SelectedDiffRepo: { repoDir: Schema.String },
  ToggledDiffWhitespace: { ignoreWhitespace: Schema.Boolean },
  AddedDiffComment: { chip: DiffReviewCommentChip },
  OpenedFileFromDiff: { path: Schema.String },
  // FileEditor events
  RequestedSaveFile: { path: Schema.String, content: Schema.String },
  CompletedSaveFile: { ok: Schema.Boolean, message: Schema.String },
  RequestedOpenInEditor: { path: Schema.String },
  CompletedOpenInEditor: { ok: Schema.Boolean, message: Schema.String },
  ClickedMentionFileLine: { path: Schema.String, line: Schema.Number },
  // GitActionsBar events
  RequestedGitStatus: {},
  CompletedGitStatus: { sessionId: Schema.String, status: Schema.NullOr(WorkspaceGitStatus) },
  RequestedGitAction: { request: WorkspaceGitActionRequest },
  CompletedGitAction: { result: WorkspaceGitActionResult },
  RequestedGenerateGitText: {},
  CompletedGenerateGitText: {
    ok: Schema.Boolean,
    draft: Schema.NullOr(WorkspaceGenerateGitTextResult),
    error: Schema.NullOr(Schema.String)
  },
  // Checkpoints & Rewind events
  RequestedLoadCheckpoints: {},
  CompletedLoadCheckpoints: {
    sessionId: Schema.String,
    payload: Schema.NullOr(CheckpointListPayloadSchema)
  },
  ViewedTurnDiff: { turnId: Schema.String },
  OpenedRewindConfirm: { target: RewindTargetSchema },
  ClosedRewindConfirm: {},
  ConfirmedRewind: { restoreFiles: Schema.Boolean, createHandoffFork: Schema.Boolean },
  CompletedRewind: {
    ok: Schema.Boolean,
    response: Schema.NullOr(SessionRewindResponse),
    error: Schema.NullOr(Schema.String),
    code: Schema.NullOr(Schema.String)
  },
  ToggledFloatingPreview: {
    floating: Schema.Boolean,
    session: Schema.NullOr(PreviewSessionSnapshotSchema)
  },
  UpdatedPreviewSession: { session: Schema.NullOr(PreviewSessionSnapshotSchema) }
})
export type InspectorPaneMessage = typeof InspectorPaneMessage.Type

export const InspectorPaneEmit = UiSchema.TaggedEnum({
  ChangedTab: { tab: InspectorTab },
  RequestedClose: {},
  RequestedToggleTerminalDrawer: {},
  RewoundSession: {
    sessionId: Schema.String,
    forkedSessionId: Schema.optional(Schema.String)
  },
  ToggledFloatingPreview: {
    floating: Schema.Boolean,
    session: Schema.NullOr(PreviewSessionSnapshotSchema)
  },
  UpdatedPreviewSession: { session: Schema.NullOr(PreviewSessionSnapshotSchema) },
  PromotedSideChat: { conversationId: Schema.String },
  ToggledPinReferenceTab: { entry: PinnedReferenceTab },
  SelectedPinnedReferenceTab: { pinId: Schema.NullOr(Schema.String) },
  UnpinnedReferenceTab: { pinId: Schema.String },
  AnnouncedStatus: { text: Schema.String }
})
export type InspectorPaneEmit = typeof InspectorPaneEmit.Type

const SendTerminalSelectionToComposerCommand = Command.make(
  "inspector/SendTerminalSelectionToComposer",
  {
    args: {
      terminalId: Schema.String,
      terminalLabel: Schema.String,
      text: Schema.String,
      lineStart: Schema.Number,
      lineEnd: Schema.Number
    },
    mode: "queue"
  },
  (payload) =>
    Effect.sync(() => {
      dispatchComposerContextChip({
        id: `term_${payload.terminalId}_${payload.lineStart}_${payload.lineEnd}_${Date.now()}`,
        terminalId: payload.terminalId,
        terminalLabel: payload.terminalLabel,
        lineStart: payload.lineStart,
        lineEnd: payload.lineEnd,
        text: payload.text
      })
      return Component.noop
    })
)

const parentDirOf = (dir: string): string => {
  const parts = dir.split("/").filter((p) => p.length > 0)
  parts.pop()
  return parts.join("/")
}

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

// ---- Stateless Commands (R = never so InspectorPane keeps its exact 3 Query.Service requirements) ----

const SaveWorkspaceFileCmd = Command.make(
  "inspector/SaveWorkspaceFile",
  {
    args: { sessionId: Schema.String, path: Schema.String, content: Schema.String },
    mode: "queue"
  },
  ({ sessionId, path, content }) =>
    Effect.promise(async () => {
      try {
        const res = await fetch("/api/workspace/file", {
          method: "PUT",
          headers: { "content-type": "application/json", accept: "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ sessionId, path, content })
        })
        const body = (await res.json().catch(() => ({}))) as { error?: unknown; bytes?: unknown }
        if (!res.ok) {
          return InspectorPaneMessage.CompletedSaveFile({
            ok: false,
            message: typeof body.error === "string" ? body.error : `Save failed (${res.status})`
          })
        }
        const savedBytes = typeof body.bytes === "number" ? ` (${formatBytes(body.bytes)})` : ""
        return InspectorPaneMessage.CompletedSaveFile({
          ok: true,
          message: `Saved ${path}${savedBytes}`
        })
      } catch (err) {
        return InspectorPaneMessage.CompletedSaveFile({
          ok: false,
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

const OpenInDesktopEditorCmd = Command.make(
  "inspector/OpenInDesktopEditor",
  {
    args: { sessionId: Schema.String, path: Schema.String },
    mode: "queue"
  },
  ({ sessionId, path }) =>
    Effect.promise(async () => {
      try {
        await invokeDesktopRpc("workspace.openInEditor", { sessionId, path })
        return InspectorPaneMessage.CompletedOpenInEditor({
          ok: true,
          message: `Opened ${path} in desktop editor`
        })
      } catch (err) {
        return InspectorPaneMessage.CompletedOpenInEditor({
          ok: false,
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

const LoadGitStatusCmd = Command.make(
  "inspector/LoadGitStatus",
  {
    args: { sessionId: Schema.String, repoDir: Schema.String },
    mode: "switch"
  },
  ({ sessionId, repoDir }) =>
    Effect.promise(async () => {
      try {
        const qs = new URLSearchParams()
        if (sessionId.trim()) qs.set("sessionId", sessionId.trim())
        if (repoDir.trim()) qs.set("repoDir", repoDir.trim())
        const res = await fetch(`/api/workspace/git/status?${qs.toString()}`, {
          headers: { accept: "application/json" },
          credentials: "same-origin"
        })
        if (!res.ok) {
          return InspectorPaneMessage.CompletedGitStatus({ sessionId, status: null })
        }
        const status = (await res.json()) as WorkspaceGitStatus
        return InspectorPaneMessage.CompletedGitStatus({ sessionId, status })
      } catch {
        return InspectorPaneMessage.CompletedGitStatus({ sessionId, status: null })
      }
    })
)

const RunGitActionCmd = Command.make(
  "inspector/RunGitAction",
  {
    args: { sessionId: Schema.String, request: WorkspaceGitActionRequest },
    mode: "queue"
  },
  ({ sessionId, request }) =>
    Effect.promise(async () => {
      try {
        const res = await fetch("/api/workspace/git/action", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "text/event-stream, application/json"
          },
          credentials: "same-origin",
          body: JSON.stringify({ ...request, sessionId })
        })
        const ct = res.headers.get("content-type") ?? ""
        if (ct.includes("text/event-stream") && res.body) {
          const reader = res.body.getReader()
          const decoder = new TextDecoder()
          let buf = ""
          const lines: Array<WorkspaceGitHookLine> = []
          let finalResult: WorkspaceGitActionResult | null = null
          while (true) {
            const { value, done } = await reader.read()
            if (done) break
            buf += decoder.decode(value, { stream: true })
            const frames = buf.split("\n\n")
            buf = frames.pop() ?? ""
            for (const frame of frames) {
              let evName = "message"
              let dataStr = ""
              for (const row of frame.split("\n")) {
                if (row.startsWith("event:")) evName = row.slice(6).trim()
                else if (row.startsWith("data:")) dataStr += row.slice(5).trim()
              }
              if (!dataStr) continue
              try {
                const payload = JSON.parse(dataStr)
                if (evName === "line") lines.push(payload as WorkspaceGitHookLine)
                else if (evName === "result") finalResult = payload as WorkspaceGitActionResult
              } catch {
                // ignore malformed SSE chunk
              }
            }
          }
          if (finalResult) {
            return InspectorPaneMessage.CompletedGitAction({
              result: {
                ...finalResult,
                outputLines: finalResult.outputLines.length > 0 ? finalResult.outputLines : lines
              }
            })
          }
          return InspectorPaneMessage.CompletedGitAction({
            result: {
              ok: false,
              action: request.action,
              outputLines: lines,
              error: "Git action stream closed without a final result."
            }
          })
        }

        const body = (await res.json().catch(() => null)) as WorkspaceGitActionResult | null
        if (body && typeof body === "object" && "ok" in body) {
          return InspectorPaneMessage.CompletedGitAction({ result: body })
        }
        return InspectorPaneMessage.CompletedGitAction({
          result: {
            ok: false,
            action: request.action,
            outputLines: [],
            error: `Git action failed (${res.status})`
          }
        })
      } catch (err) {
        return InspectorPaneMessage.CompletedGitAction({
          result: {
            ok: false,
            action: request.action,
            outputLines: [],
            error: err instanceof Error ? err.message : String(err)
          }
        })
      }
    })
)

const GenerateGitTextCmd = Command.make(
  "inspector/GenerateGitText",
  {
    args: { sessionId: Schema.String, repoDir: Schema.String, baseRef: Schema.String },
    mode: "switch"
  },
  ({ sessionId, repoDir, baseRef }) =>
    Effect.promise(async () => {
      try {
        const res = await fetch("/api/workspace/git/generate-text", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            sessionId,
            ...(repoDir ? { repoDir } : {}),
            ...(baseRef ? { baseRef } : {})
          })
        })
        const body = (await res.json().catch(() => ({}))) as WorkspaceGenerateGitTextResult & {
          error?: unknown
        }
        if (!res.ok) {
          return InspectorPaneMessage.CompletedGenerateGitText({
            ok: false,
            draft: null,
            error: typeof body.error === "string" ? body.error : `Generation failed (${res.status})`
          })
        }
        return InspectorPaneMessage.CompletedGenerateGitText({
          ok: true,
          draft: body,
          error: null
        })
      } catch (err) {
        return InspectorPaneMessage.CompletedGenerateGitText({
          ok: false,
          draft: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

const LoadCheckpointsCmd = Command.make(
  "inspector/LoadCheckpoints",
  {
    args: { sessionId: Schema.String },
    mode: "switch"
  },
  ({ sessionId }) =>
    Effect.promise(async () => {
      if (!sessionId.trim()) {
        return InspectorPaneMessage.CompletedLoadCheckpoints({ sessionId, payload: null })
      }
      try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/checkpoints`, {
          headers: { accept: "application/json" },
          credentials: "same-origin"
        })
        if (!res.ok) {
          return InspectorPaneMessage.CompletedLoadCheckpoints({ sessionId, payload: null })
        }
        const body = (await res.json()) as {
          readonly checkpoints?: ReadonlyArray<WorkspaceTurnCheckpointSummary>
          readonly harness?: string
          readonly supportsConversationRollback?: boolean
          readonly supportsPortableHandoffFork?: boolean
        }
        return InspectorPaneMessage.CompletedLoadCheckpoints({
          sessionId,
          payload: {
            checkpoints: [...(body.checkpoints ?? [])],
            harness: body.harness ?? "oa-worker",
            supportsConversationRollback: body.supportsConversationRollback !== false,
            supportsPortableHandoffFork: body.supportsPortableHandoffFork !== false
          }
        })
      } catch {
        return InspectorPaneMessage.CompletedLoadCheckpoints({ sessionId, payload: null })
      }
    })
)

const RewindSessionCmd = Command.make(
  "inspector/RewindSession",
  {
    args: {
      sessionId: Schema.String,
      targetOrdinal: Schema.Number,
      targetTurnId: Schema.String,
      restoreFiles: Schema.Boolean,
      createHandoffFork: Schema.Boolean
    },
    mode: "queue"
  },
  ({ sessionId, targetOrdinal, targetTurnId, restoreFiles, createHandoffFork }) =>
    Effect.promise(async () => {
      try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/rewind`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            targetOrdinal,
            targetTurnId,
            restoreFiles,
            createHandoffFork
          })
        })
        const body = (await res.json().catch(() => ({}))) as SessionRewindResponse & {
          error?: unknown
          code?: unknown
        }
        if (!res.ok) {
          return InspectorPaneMessage.CompletedRewind({
            ok: false,
            response: null,
            error: typeof body.error === "string" ? body.error : `Rewind failed (${res.status})`,
            code: typeof body.code === "string" ? body.code : null
          })
        }
        return InspectorPaneMessage.CompletedRewind({
          ok: true,
          response: body,
          error: null,
          code: null
        })
      } catch (err) {
        return InspectorPaneMessage.CompletedRewind({
          ok: false,
          response: null,
          error: err instanceof Error ? err.message : String(err),
          code: null
        })
      }
    })
)

const SendSideChatPromptCmd = Command.make(
  "inspector/SendSideChatPrompt",
  {
    args: {
      parentSessionId: Schema.String,
      sideChatId: Schema.NullOr(Schema.String),
      prompt: Schema.String,
      title: Schema.String
    },
    mode: "queue"
  },
  ({ parentSessionId, sideChatId, prompt, title }) =>
    Effect.promise(async () => {
      try {
        const res = await fetch(
          `/api/sessions/${encodeURIComponent(parentSessionId)}/side-chat`,
          {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({
              ...(sideChatId ? { sideChatId } : {}),
              prompt,
              ...(title ? { title } : {}),
              persistPrompt: true
            })
          }
        )
        const body = (await res.json().catch(() => ({}))) as {
          readonly conversation?: { readonly id?: string; readonly title?: string }
          readonly contextSummary?: string
          readonly error?: string
        }
        if (!res.ok) {
          return InspectorPaneMessage.CompletedSideChatPrompt({
            ok: false,
            sideChatId,
            title,
            assistantText: null,
            error: body.error || `Side chat request failed (${res.status})`
          })
        }
        const resolvedId = body.conversation?.id ?? sideChatId
        const resolvedTitle = body.conversation?.title ?? title
        // Also kick off a live turn on the side-chat session if available.
        let assistantReply: string | null = null
        if (resolvedId) {
          const contextPrefix = body.contextSummary
            ? `Context from parent thread:\n${body.contextSummary}\n\nSide question: `
            : ""
          const turnRes = await fetch(
            `/api/sessions/${encodeURIComponent(resolvedId)}/turn`,
            {
              method: "POST",
              headers: { "content-type": "application/json", accept: "application/json" },
              credentials: "same-origin",
              body: JSON.stringify({
                task: `${contextPrefix}${prompt}`,
                model: "",
                effort: "medium",
                gated: false,
                mode: "auto"
              })
            }
          ).catch(() => null)
          if (turnRes && turnRes.ok) {
            const turnBody = (await turnRes.json().catch(() => ({}))) as {
              readonly output?: string
              readonly text?: string
            }
            assistantReply =
              typeof turnBody.output === "string" && turnBody.output.trim().length > 0
                ? turnBody.output
                : typeof turnBody.text === "string" && turnBody.text.trim().length > 0
                  ? turnBody.text
                  : "Side question sent with parent thread context."
          } else {
            assistantReply = "Saved to side chat with parent thread context."
          }
        }
        return InspectorPaneMessage.CompletedSideChatPrompt({
          ok: true,
          sideChatId: resolvedId,
          title: resolvedTitle,
          assistantText: assistantReply,
          error: null
        })
      } catch (err) {
        return InspectorPaneMessage.CompletedSideChatPrompt({
          ok: false,
          sideChatId,
          title,
          assistantText: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

const PromoteSideChatCmd = Command.make(
  "inspector/PromoteSideChat",
  {
    args: {
      parentSessionId: Schema.String,
      sideChatId: Schema.String,
      title: Schema.String
    },
    mode: "queue"
  },
  ({ parentSessionId, sideChatId, title }) =>
    Effect.promise(async () => {
      try {
        const res = await fetch(
          `/api/sessions/${encodeURIComponent(parentSessionId)}/side-chat/${encodeURIComponent(sideChatId)}/promote`,
          {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            credentials: "same-origin",
            body: JSON.stringify({ ...(title ? { title } : {}) })
          }
        )
        const body = (await res.json().catch(() => ({}))) as {
          readonly conversation?: { readonly id?: string }
          readonly error?: string
        }
        if (!res.ok) {
          return InspectorPaneMessage.CompletedPromoteSideChat({
            ok: false,
            conversationId: null,
            error: body.error || `Failed to promote side chat (${res.status})`
          })
        }
        return InspectorPaneMessage.CompletedPromoteSideChat({
          ok: true,
          conversationId: body.conversation?.id ?? sideChatId,
          error: null
        })
      } catch (err) {
        return InspectorPaneMessage.CompletedPromoteSideChat({
          ok: false,
          conversationId: null,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

const AttachRightPanelResize = Mount.makeStream(
  "inspector/AttachRightPanelResize",
  { args: { currentWidth: Schema.Number } },
  (el: HTMLElement, initialArgs) =>
    Stream.callback<number>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const onPointerDown = (down: PointerEvent) => {
            down.preventDefault()
            const startX = down.clientX
            const startW = initialArgs.currentWidth
            el.setAttribute("data-dragging", "true")
            const onMove = (move: PointerEvent) => {
              const delta = startX - move.clientX
              const next = Math.max(
                RIGHT_PANEL_MIN_WIDTH_PX,
                Math.min(RIGHT_PANEL_MAX_WIDTH_PX, Math.round(startW + delta))
              )
              Queue.offerUnsafe(queue, next)
            }
            const onUp = () => {
              el.removeAttribute("data-dragging")
              window.removeEventListener("pointermove", onMove)
              window.removeEventListener("pointerup", onUp)
            }
            window.addEventListener("pointermove", onMove)
            window.addEventListener("pointerup", onUp)
          }
          el.addEventListener("pointerdown", onPointerDown)
          return () => el.removeEventListener("pointerdown", onPointerDown)
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

const findActivePanelTab = (state: ThreadRightPanelState): RightPanelTab | null =>
  state.tabs.find((t) => t.id === state.activeTabId) ?? state.tabs[0] ?? null

const makeTabForKind = (
  kind: RightPanelTabKind,
  opts?: {
    readonly sessionId?: string | undefined
    readonly filePath?: string | undefined
    readonly title?: string | undefined
    readonly prompt?: string | undefined
  }
): RightPanelTab => {
  switch (kind) {
    case "diff":
    case "files":
    case "terminal":
    case "preview":
    case "activity":
    case "remote-session":
    case "artifacts":
    case "sources":
    case "canvas":
    case "drafts":
      return makeSingletonTab(kind)
    case "file":
      return makeFileTab(opts?.filePath || "untitled")
    case "pull-request":
      return makePullRequestTab()
    case "side-chat":
      return makeSideChatTab({
        sideChatId: `side-${opts?.sessionId || "session"}`,
        parentSessionId: opts?.sessionId || "",
        ...(opts?.title ? { title: opts.title } : {}),
        ...(opts?.prompt ? { initialPrompt: opts.prompt } : {})
      })
  }
}

const persistPanelState = (sessionId: string, state: ThreadRightPanelState): void => {
  if (!sessionId.trim()) return
  const layout = readLocalRightPanelLayout()
  writeLocalRightPanelLayout({
    ...layout,
    byThreadId: {
      ...layout.byThreadId,
      [sessionId]: state
    }
  })
}

const effectiveRuntimeCapabilities = (
  props: InspectorPaneProps
): AgentRuntimeCapabilities | null =>
  props.runtimeCapabilities ?? props.snapshot?.runtimeCapabilities ?? null

const REMOTE_PR_URL_SCAN_RE =
  /https?:\/\/(?:github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+|gitlab\.com\/[A-Za-z0-9_./-]+\/-\/merge_requests\/\d+)/gi

const collectLinkedPullRequests = (
  props: InspectorPaneProps
): ReadonlyArray<InspectorRemotePrSummary> => {
  const byUrl = new Map<string, InspectorRemotePrSummary>()
  for (const pr of props.remotePullRequests ?? []) {
    if (pr.url.trim().length > 0) {
      byUrl.set(pr.url.trim(), pr)
    }
  }
  const handoffPrUrl = props.snapshot?.lastHandoff?.remotePrUrl
  if (handoffPrUrl && !byUrl.has(handoffPrUrl)) {
    byUrl.set(handoffPrUrl, {
      url: handoffPrUrl,
      ...(props.snapshot?.lastHandoff?.remotePrBranch
        ? { branch: props.snapshot.lastHandoff.remotePrBranch }
        : {})
    })
  }
  for (const msg of props.snapshot?.messages ?? []) {
    if (!msg.text) continue
    const matches = msg.text.match(REMOTE_PR_URL_SCAN_RE)
    if (!matches) continue
    for (const url of matches) {
      if (!byUrl.has(url)) {
        byUrl.set(url, { url })
      }
    }
  }
  return Array.from(byUrl.values())
}

const initThreadPanelState = (props: InspectorPaneProps): ThreadRightPanelState => {
  const sid = props.sessionId.trim()
  const caps = effectiveRuntimeCapabilities(props)
  const adaptive = resolveAdaptiveWorkbenchTabs(caps, { workspaceMode: props.workspaceMode })
  if (adaptive.mode === "knowledge") {
    let base = createEmptyThreadRightPanelState("sources", caps, { workspaceMode: "knowledge" })
    if (props.openTabRequest) {
      base = openOrFocusTab(
        base,
        makeTabForKind(props.openTabRequest.kind, {
          sessionId: sid,
          filePath: props.openTabRequest.filePath,
          title: props.openTabRequest.title,
          prompt: props.openTabRequest.prompt
        })
      )
    }
    return base
  }
  if (adaptive.mode === "remote") {
    let base = createEmptyThreadRightPanelState("remote-session", caps)
    if (props.openTabRequest) {
      base = openOrFocusTab(
        base,
        makeTabForKind(props.openTabRequest.kind, {
          sessionId: sid,
          filePath: props.openTabRequest.filePath,
          title: props.openTabRequest.title,
          prompt: props.openTabRequest.prompt
        })
      )
    }
    return base
  }
  const savedLayout = readLocalRightPanelLayout()
  const initialTab = legacyInspectorTabToRightPanelTab(props.activeTab)
  let base: ThreadRightPanelState =
    (sid && savedLayout.byThreadId[sid]) ||
    createEmptyThreadRightPanelState(initialTab.id)
  if (props.initialSelectedFile && props.initialSelectedFile.trim().length > 0) {
    base = openOrFocusTab(base, makeFileTab(props.initialSelectedFile.trim()))
  } else if (props.openTabRequest) {
    base = openOrFocusTab(
      base,
      makeTabForKind(props.openTabRequest.kind, {
        sessionId: sid,
        filePath: props.openTabRequest.filePath,
        title: props.openTabRequest.title,
        prompt: props.openTabRequest.prompt
      })
    )
  } else {
    base = openOrFocusTab(base, initialTab)
  }
  return base
}

export const InspectorPane = Html.component({
  name: "InspectorPane",
  props: InspectorPaneProps,
  model: InspectorPaneModel,
  message: InspectorPaneMessage,
  events: InspectorPaneEmit,
  queries: {
    diff: {
      query: WorkspaceDiffQuery,
      dropPrevious: true,
      args: ({ props, model }) => {
        const adaptive = resolveAdaptiveWorkbenchTabs(effectiveRuntimeCapabilities(props), {
          workspaceMode: props.workspaceMode
        })
        if (!adaptive.supportsLocalWorkspaceQueries) return undefined
        const activePanelTab = findActivePanelTab(model.panelState)
        const isDiffActive = activePanelTab ? activePanelTab.kind === "diff" : props.activeTab === "diffs"
        return isDiffActive && props.sessionId.trim().length > 0
          ? {
              sessionId: props.sessionId,
              refresh: model.refreshNonce,
              ...(model.diffSource !== "uncommitted" ? { source: model.diffSource } : {}),
              ...(model.diffSource === "branch" && model.diffBaseRef ? { baseRef: model.diffBaseRef } : {}),
              ...(model.diffSource === "commit" && model.diffCommitSha ? { commitSha: model.diffCommitSha } : {}),
              ...(model.diffSource === "turn" && model.diffTurnId ? { turnId: model.diffTurnId } : {}),
              ...(model.diffIgnoreWhitespace ? { ignoreWhitespace: true } : {}),
              ...(model.diffRepoDir ? { repoDir: model.diffRepoDir } : {})
            }
          : undefined
      }
    },
    tree: {
      query: WorkspaceTreeQuery,
      dropPrevious: true,
      args: ({ props, model }) => {
        const adaptive = resolveAdaptiveWorkbenchTabs(effectiveRuntimeCapabilities(props), {
          workspaceMode: props.workspaceMode
        })
        if (!adaptive.supportsLocalWorkspaceQueries) return undefined
        const activePanelTab = findActivePanelTab(model.panelState)
        const isFilesActive = activePanelTab ? activePanelTab.kind === "files" : props.activeTab === "files"
        return isFilesActive && props.sessionId.trim().length > 0
          ? { sessionId: props.sessionId, dir: model.dir, refresh: model.refreshNonce }
          : undefined
      }
    },
    file: {
      query: WorkspaceFileQuery,
      dropPrevious: true,
      args: ({ props, model }) => {
        const adaptive = resolveAdaptiveWorkbenchTabs(effectiveRuntimeCapabilities(props), {
          workspaceMode: props.workspaceMode
        })
        if (!adaptive.supportsLocalWorkspaceQueries) return undefined
        const activePanelTab = findActivePanelTab(model.panelState)
        const activeFilePath =
          activePanelTab?.kind === "file"
            ? (activePanelTab.path ?? model.selectedFile)
            : activePanelTab?.kind === "files"
              ? model.selectedFile
              : props.activeTab === "files"
                ? model.selectedFile
                : null
        return props.sessionId.trim().length > 0 && activeFilePath !== null && activeFilePath.length > 0
          ? { sessionId: props.sessionId, path: activeFilePath, refresh: model.refreshNonce }
          : undefined
      }
    }
  }
}).make({
  init: ($) => {
    const initialPanel = initThreadPanelState($.props)
    const initialOpenReq = $.props.openTabRequest ?? null
    const initialPrompt =
      initialOpenReq && initialOpenReq.kind === "side-chat" && initialOpenReq.prompt?.trim()
        ? initialOpenReq.prompt.trim()
        : null
    const initialSideMessages: Array<SideChatMessage> = initialPrompt
      ? [
          {
            id: `side-u-${Date.now()}`,
            role: "user",
            text: initialPrompt,
            createdAtMs: Date.now()
          }
        ]
      : []
    const baseModel: InspectorPaneModel = {
      dir: "",
      selectedFile: $.props.initialSelectedFile ?? null,
      fileFilter: "",
      refreshNonce: 0,
      diffSource: "uncommitted" as WorkspaceDiffSource,
      diffBaseRef: "",
      diffCommitSha: "",
      diffTurnId: "",
      diffRepoDir: "",
      diffIgnoreWhitespace: false,
      savingFile: false,
      saveError: null,
      saveNotice: null,
      gitStatus: null,
      gitStatusSessionId: "",
      gitBusy: false,
      gitGeneratingText: false,
      gitGeneratedCommitMessage: "",
      gitGeneratedPrTitle: "",
      gitGeneratedPrBody: "",
      gitHookLines: [],
      gitLastError: null,
      gitLastPrUrl: null,
      gitLastPrNumber: null,
      checkpoints: [],
      checkpointsSessionId: "",
      checkpointsLoading: false,
      checkpointHarness: "oa-worker",
      supportsConversationRollback: true,
      rewindTarget: null,
      rewindBusy: false,
      rewindError: null,
      rewindErrorCode: null,
      rewindNotice: null,
      panelState: initialPanel,
      appliedOpenRequestNonce: initialOpenReq?.nonce ?? 0,
      appliedReopenNonce: $.props.reopenClosedTabNonce ?? 0,
      sideChatId: null,
      sideChatTitle: initialOpenReq?.title || "Side chat",
      sideChatMessages: initialSideMessages,
      sideChatStreaming: Boolean(initialPrompt),
      sideChatPromoting: false,
      sideChatPromotedId: null,
      sideChatError: null
    }
    if (initialPrompt && $.props.sessionId.trim().length > 0) {
      return $.set(baseModel).run(
        SendSideChatPromptCmd.make({
          parentSessionId: $.props.sessionId.trim(),
          sideChatId: null,
          prompt: initialPrompt,
          title: initialOpenReq?.title || initialPrompt.slice(0, 64)
        })
      )
    }
    return baseModel
  },
  subscriptions: ({ props, model }) => [
    ...(props.openTabRequest && props.openTabRequest.nonce > model.appliedOpenRequestNonce
      ? [
          Subscription.make(
            `inspector/open-req-${props.openTabRequest.nonce}`,
            Stream.succeed(
              InspectorPaneMessage.SyncedExternalTabRequest({ request: props.openTabRequest })
            )
          )
        ]
      : []),
    ...(props.reopenClosedTabNonce !== undefined &&
    props.reopenClosedTabNonce > model.appliedReopenNonce
      ? [
          Subscription.make(
            `inspector/reopen-${props.reopenClosedTabNonce}`,
            Stream.succeed(
              InspectorPaneMessage.SyncedExternalReopen({ nonce: props.reopenClosedTabNonce })
            )
          )
        ]
      : [])
  ],
  update: {
    SelectedTab: ($, { tab }) => {
      if (
        tab === "diffs" ||
        tab === "files" ||
        tab === "preview" ||
        tab === "terminal" ||
        tab === "activity"
      ) {
        const nextPanel = openOrFocusTab(
          $.model.panelState,
          legacyInspectorTabToRightPanelTab(tab)
        )
        persistPanelState($.props.sessionId, nextPanel)
        const next = $.evolve({ panelState: nextPanel }).emit(InspectorPaneEmit.ChangedTab({ tab }))
        const sid = $.props.sessionId.trim()
        const canQueryFs = resolveAdaptiveWorkbenchTabs(
          effectiveRuntimeCapabilities($.props),
          { workspaceMode: $.props.workspaceMode }
        ).supportsLocalWorkspaceQueries
        if (tab === "diffs" && sid.length > 0 && canQueryFs) {
          return next.run(LoadGitStatusCmd.make({ sessionId: sid, repoDir: $.model.diffRepoDir }))
        }
        if (tab === "activity" && sid.length > 0) {
          return next.evolve({ checkpointsLoading: true }).run(
            LoadCheckpointsCmd.make({ sessionId: sid })
          )
        }
        return next
      }
      return $.model
    },
    SelectedPanelTabId: ($, { tabId }) => {
      const nextPanel = focusRightPanelTab($.model.panelState, tabId)
      persistPanelState($.props.sessionId, nextPanel)
      const active = findActivePanelTab(nextPanel)
      const sid = $.props.sessionId.trim()
      let res = $.evolve({
        panelState: nextPanel,
        ...(active?.kind === "file" && active.path ? { selectedFile: active.path } : {})
      })
      if ($.props.activePinnedRefId != null) {
        res = res.emit(InspectorPaneEmit.SelectedPinnedReferenceTab({ pinId: null }))
      }
      if (active) {
        res = res.emit(
          InspectorPaneEmit.ChangedTab({ tab: rightPanelTabToLegacyInspectorTab(active) })
        )
        const canQueryFs = resolveAdaptiveWorkbenchTabs(
          effectiveRuntimeCapabilities($.props),
          { workspaceMode: $.props.workspaceMode }
        ).supportsLocalWorkspaceQueries
        if (active.kind === "diff" && sid.length > 0 && canQueryFs) {
          return res.run(LoadGitStatusCmd.make({ sessionId: sid, repoDir: $.model.diffRepoDir }))
        }
        if (active.kind === "activity" && sid.length > 0) {
          return res.evolve({ checkpointsLoading: true }).run(
            LoadCheckpointsCmd.make({ sessionId: sid })
          )
        }
      }
      return res
    },
    ClosedPanelTabId: ($, { tabId }) => {
      const nextPanel = closeRightPanelTab($.model.panelState, tabId)
      persistPanelState($.props.sessionId, nextPanel)
      const active = findActivePanelTab(nextPanel)
      const evolved = $.evolve({
        panelState: nextPanel,
        ...(active?.kind === "file" && active.path ? { selectedFile: active.path } : {})
      })
      return active
        ? evolved.emit(
            InspectorPaneEmit.ChangedTab({ tab: rightPanelTabToLegacyInspectorTab(active) })
          )
        : evolved
    },
    ReorderedPanelTabs: ($, { fromIndex, toIndex }) => {
      const src = $.model.panelState.tabs[fromIndex]
      const dst = $.model.panelState.tabs[toIndex]
      if (!src || !dst) return $.model
      const nextPanel = reorderRightPanelTabs($.model.panelState, src.id, dst.id)
      persistPanelState($.props.sessionId, nextPanel)
      return $.evolve({ panelState: nextPanel })
    },
    AddedPanelTabKind: ($, { kind }) => {
      const tab = makeTabForKind(kind, { sessionId: $.props.sessionId.trim() })
      const nextPanel = openOrFocusTab($.model.panelState, tab)
      persistPanelState($.props.sessionId, nextPanel)
      const evolved = $.evolve({ panelState: nextPanel }).emit(
        InspectorPaneEmit.ChangedTab({ tab: rightPanelTabToLegacyInspectorTab(tab) })
      )
      const sid = $.props.sessionId.trim()
      const canQueryFs = resolveAdaptiveWorkbenchTabs(
        effectiveRuntimeCapabilities($.props),
        { workspaceMode: $.props.workspaceMode }
      ).supportsLocalWorkspaceQueries
      if (kind === "diff" && sid.length > 0 && canQueryFs) {
        return evolved.run(LoadGitStatusCmd.make({ sessionId: sid, repoDir: $.model.diffRepoDir }))
      }
      if (kind === "activity" && sid.length > 0) {
        return evolved.evolve({ checkpointsLoading: true }).run(
          LoadCheckpointsCmd.make({ sessionId: sid })
        )
      }
      return evolved
    },
    ReopenedClosedPanelTab: ($) => {
      const nextPanel = reopenLastClosedRightPanelTab($.model.panelState)
      persistPanelState($.props.sessionId, nextPanel)
      const active = findActivePanelTab(nextPanel)
      let evolved = $.evolve({
        panelState: nextPanel,
        ...(active?.kind === "file" && active.path ? { selectedFile: active.path } : {})
      })
      if ($.props.activePinnedRefId != null) {
        evolved = evolved.emit(InspectorPaneEmit.SelectedPinnedReferenceTab({ pinId: null }))
      }
      return evolved.emit(
        InspectorPaneEmit.AnnouncedStatus({
          text: active ? `Reopened ${active.title} tab.` : "No closed tab to reopen."
        })
      )
    },
    ClickedTogglePinActiveTab: ($) => {
      const pinnedRefs = $.props.pinnedReferenceTabs ?? []
      if ($.props.activePinnedRefId != null) {
        return $.emit(
          InspectorPaneEmit.UnpinnedReferenceTab({ pinId: $.props.activePinnedRefId })
        )
      }
      const active = findActivePanelTab($.model.panelState)
      if (!active) return $.model
      const sid = $.props.sessionId.trim() || "session"
      const pinId = makePinnedReferenceTabId(sid, active.id)
      if (pinnedRefs.some((item) => item.pinId === pinId)) {
        return $.emit(InspectorPaneEmit.UnpinnedReferenceTab({ pinId }))
      }
      const extracted = extractKnowledgeArtifactsFromSnapshot($.props.snapshot)
      const mergedSources = [
        ...($.props.knowledgeSources ?? []),
        ...extracted.sources.filter(
          (s) => !($.props.knowledgeSources ?? []).some((p) => p.url === s.url)
        )
      ]
      const mergedCanvases = [
        ...($.props.knowledgeCanvasItems ?? []),
        ...extracted.canvases.filter(
          (c) => !($.props.knowledgeCanvasItems ?? []).some((p) => p.id === c.id)
        )
      ]
      const mergedDrafts = [
        ...($.props.knowledgeDrafts ?? []),
        ...extracted.drafts.filter(
          (d) => !($.props.knowledgeDrafts ?? []).some((p) => p.id === d.id)
        )
      ]
      const sourceThreadTitle =
        $.props.parentTitle?.trim() ||
        $.props.snapshot?.title?.trim() ||
        sid
      const summary =
        active.kind === "sources"
          ? `${mergedSources.length} source(s) pinned from ${sourceThreadTitle}`
          : active.kind === "canvas"
            ? `${mergedCanvases.length} canvas item(s) pinned from ${sourceThreadTitle}`
            : active.kind === "drafts"
              ? `${mergedDrafts.length} draft(s) pinned from ${sourceThreadTitle}`
              : active.kind === "file" && active.path
                ? `Pinned file ${active.path} from ${sourceThreadTitle}`
                : active.kind === "pull-request" && active.repoSlug && active.prNumber !== undefined
                  ? `Pinned PR ${active.repoSlug}#${active.prNumber} from ${sourceThreadTitle}`
                  : `Pinned ${active.title} tab from ${sourceThreadTitle}`
      const entry: PinnedReferenceTab = {
        pinId,
        sourceSessionId: sid,
        sourceThreadTitle,
        tab: active,
        pinnedAtMs: Date.now(),
        ...(mergedSources.length > 0 ? { sources: mergedSources } : {}),
        ...(mergedCanvases.length > 0 ? { canvases: mergedCanvases } : {}),
        ...(mergedDrafts.length > 0 ? { drafts: mergedDrafts } : {}),
        summary
      }
      return $.emit(InspectorPaneEmit.ToggledPinReferenceTab({ entry }))
    },
    SelectedPinnedRefTab: ($, { pinId }) =>
      $.emit(InspectorPaneEmit.SelectedPinnedReferenceTab({ pinId })),
    UnpinnedRefTab: ($, { pinId }) =>
      $.emit(InspectorPaneEmit.UnpinnedReferenceTab({ pinId })),
    ToggledPanelMaximize: ($) => {
      const nextPanel = toggleRightPanelMaximized($.model.panelState)
      persistPanelState($.props.sessionId, nextPanel)
      return $.evolve({ panelState: nextPanel })
    },
    ResizedPanelWidth: ($, { widthPx }) => {
      const nextPanel = resizeRightPanel($.model.panelState, widthPx)
      persistPanelState($.props.sessionId, nextPanel)
      return $.evolve({ panelState: nextPanel })
    },
    SyncedExternalTabRequest: ($, { request }) => {
      if (request.nonce <= $.model.appliedOpenRequestNonce) return $.model
      const tab = makeTabForKind(request.kind, {
        sessionId: $.props.sessionId.trim(),
        filePath: request.filePath,
        title: request.title,
        prompt: request.prompt
      })
      const nextPanel = openOrFocusTab($.model.panelState, tab)
      persistPanelState($.props.sessionId, nextPanel)
      const prompt = request.prompt?.trim() ?? ""
      if (request.kind === "side-chat" && prompt.length > 0) {
        const userMsg: SideChatMessage = {
          id: `side-u-${Date.now()}`,
          role: "user",
          text: prompt,
          createdAtMs: Date.now()
        }
        return $.evolve({
          panelState: nextPanel,
          appliedOpenRequestNonce: request.nonce,
          sideChatTitle: request.title || $.model.sideChatTitle || "Side chat",
          sideChatMessages: [...$.model.sideChatMessages, userMsg],
          sideChatStreaming: true,
          sideChatError: null
        }).run(
          SendSideChatPromptCmd.make({
            parentSessionId: $.props.sessionId.trim(),
            sideChatId: $.model.sideChatId,
            prompt,
            title: request.title || prompt.slice(0, 64)
          })
        )
      }
      return $.evolve({
        panelState: nextPanel,
        appliedOpenRequestNonce: request.nonce,
        ...(request.filePath ? { selectedFile: request.filePath } : {})
      })
    },
    SyncedExternalReopen: ($, { nonce }) => {
      if (nonce <= $.model.appliedReopenNonce) return $.model
      const nextPanel = reopenLastClosedRightPanelTab($.model.panelState)
      persistPanelState($.props.sessionId, nextPanel)
      return $.evolve({
        panelState: nextPanel,
        appliedReopenNonce: nonce
      })
    },
    SentSideChatPrompt: ($, { text }) => {
      const cleaned = text.trim()
      if (cleaned.length === 0) return $.model
      const userMsg: SideChatMessage = {
        id: `side-u-${Date.now()}`,
        role: "user",
        text: cleaned,
        createdAtMs: Date.now()
      }
      const nextTitle =
        $.model.sideChatMessages.length === 0 ? cleaned.slice(0, 64) : $.model.sideChatTitle
      return $.evolve({
        sideChatMessages: [...$.model.sideChatMessages, userMsg],
        sideChatTitle: nextTitle,
        sideChatStreaming: true,
        sideChatError: null
      }).run(
        SendSideChatPromptCmd.make({
          parentSessionId: $.props.sessionId.trim(),
          sideChatId: $.model.sideChatId,
          prompt: cleaned,
          title: nextTitle
        })
      )
    },
    CompletedSideChatPrompt: ($, { ok, sideChatId, title, assistantText, error }) => {
      if (!ok) {
        return $.evolve({
          sideChatStreaming: false,
          sideChatError: error ?? "Side chat failed."
        })
      }
      const appended: Array<SideChatMessage> = assistantText
        ? [
            ...$.model.sideChatMessages,
            {
              id: `side-a-${Date.now()}`,
              role: "assistant",
              text: assistantText,
              createdAtMs: Date.now()
            }
          ]
        : [...$.model.sideChatMessages]
      return $.evolve({
        sideChatId: sideChatId ?? $.model.sideChatId,
        sideChatTitle: title || $.model.sideChatTitle,
        sideChatMessages: appended,
        sideChatStreaming: false,
        sideChatError: null
      })
    },
    RequestedPromoteSideChat: ($) => {
      const sid = $.model.sideChatId
      const parentId = $.props.sessionId.trim()
      if (!sid || !parentId || $.model.sideChatPromoting) return $.model
      return $.evolve({ sideChatPromoting: true, sideChatError: null }).run(
        PromoteSideChatCmd.make({
          parentSessionId: parentId,
          sideChatId: sid,
          title: $.model.sideChatTitle
        })
      )
    },
    CompletedPromoteSideChat: ($, { ok, conversationId, error }) => {
      if (!ok || !conversationId) {
        return $.evolve({
          sideChatPromoting: false,
          sideChatError: error ?? "Failed to promote side chat."
        })
      }
      return $.evolve({
        sideChatPromoting: false,
        sideChatPromotedId: conversationId,
        sideChatError: null
      }).emit(InspectorPaneEmit.PromotedSideChat({ conversationId }))
    },
    ClickedOpenPromotedSideChat: ($, { conversationId }) =>
      $.emit(InspectorPaneEmit.PromotedSideChat({ conversationId })),
    ClickedInsertSideChatToMain: ($, { text }) => {
      dispatchComposerPrefill(text, true)
      return $.emit(
        InspectorPaneEmit.AnnouncedStatus({ text: "Inserted side chat note into main composer." })
      )
    },
    ClickedClearSideChat: ($) =>
      $.evolve({
        sideChatId: null,
        sideChatTitle: "Side chat",
        sideChatMessages: [],
        sideChatStreaming: false,
        sideChatPromoting: false,
        sideChatPromotedId: null,
        sideChatError: null
      }),
    OpenedDir: ($, { dir }) => $.evolve({ dir, selectedFile: null, saveError: null, saveNotice: null }),
    SelectedFile: ($, { path }) => {
      if (path === null) {
        const nextPanel = openOrFocusTab($.model.panelState, makeSingletonTab("files"))
        persistPanelState($.props.sessionId, nextPanel)
        return $.evolve({ selectedFile: null, panelState: nextPanel, saveError: null, saveNotice: null })
      }
      const nextPanel = openOrFocusTab($.model.panelState, makeFileTab(path))
      persistPanelState($.props.sessionId, nextPanel)
      return $.evolve({
        selectedFile: path,
        panelState: nextPanel,
        saveError: null,
        saveNotice: null
      })
    },
    UpdatedFileFilter: ($, { value }) => $.evolve({ fileFilter: value }),
    ClickedRefresh: ($) => {
      const sid = $.props.sessionId.trim()
      const evolved = $.evolve({ refreshNonce: $.model.refreshNonce + 1 })
      if ($.props.activeTab === "diffs" && sid.length > 0) {
        return evolved.run(LoadGitStatusCmd.make({ sessionId: sid, repoDir: $.model.diffRepoDir }))
      }
      if ($.props.activeTab === "activity" && sid.length > 0) {
        return evolved.evolve({ checkpointsLoading: true }).run(
          LoadCheckpointsCmd.make({ sessionId: sid })
        )
      }
      return evolved
    },
    ClickedClose: ($) => $.emit(InspectorPaneEmit.RequestedClose()),
    SentTerminalSelection: ($, payload) =>
      $.run(SendTerminalSelectionToComposerCommand.make(payload)),
    OpenedTerminalFile: ($, { path }) => {
      const nextPanel = openOrFocusTab($.model.panelState, makeFileTab(path))
      persistPanelState($.props.sessionId, nextPanel)
      return $.evolve({
        selectedFile: path,
        panelState: nextPanel,
        saveError: null,
        saveNotice: null
      }).emit(InspectorPaneEmit.ChangedTab({ tab: "files" }))
    },
    ToggledTerminalDock: ($) => $.emit(InspectorPaneEmit.RequestedToggleTerminalDrawer()),

    // 4-source diff controls
    ChangedDiffSource: ($, { source }) =>
      $.evolve({ diffSource: source, refreshNonce: $.model.refreshNonce + 1 }),
    SelectedDiffBaseRef: ($, { baseRef }) =>
      $.evolve({ diffBaseRef: baseRef, refreshNonce: $.model.refreshNonce + 1 }),
    SelectedDiffCommit: ($, { commitSha }) =>
      $.evolve({ diffCommitSha: commitSha, refreshNonce: $.model.refreshNonce + 1 }),
    SelectedDiffTurn: ($, { turnId }) =>
      $.evolve({ diffTurnId: turnId, refreshNonce: $.model.refreshNonce + 1 }),
    SelectedDiffRepo: ($, { repoDir }) => {
      const sid = $.props.sessionId.trim()
      const next = $.evolve({ diffRepoDir: repoDir, refreshNonce: $.model.refreshNonce + 1 })
      return sid.length > 0
        ? next.run(LoadGitStatusCmd.make({ sessionId: sid, repoDir }))
        : next
    },
    ToggledDiffWhitespace: ($, { ignoreWhitespace }) =>
      $.evolve({ diffIgnoreWhitespace: ignoreWhitespace, refreshNonce: $.model.refreshNonce + 1 }),
    AddedDiffComment: ($, { chip }) => {
      dispatchComposerContextChip(chip)
      return $.model
    },
    OpenedFileFromDiff: ($, { path }) => {
      const nextPanel = openOrFocusTab($.model.panelState, makeFileTab(path))
      persistPanelState($.props.sessionId, nextPanel)
      return $.evolve({
        selectedFile: path,
        panelState: nextPanel,
        saveError: null,
        saveNotice: null
      }).emit(InspectorPaneEmit.ChangedTab({ tab: "files" }))
    },

    // FileEditor save + desktop open
    RequestedSaveFile: ($, { path, content }) =>
      $.evolve({ savingFile: true, saveError: null, saveNotice: null }).run(
        SaveWorkspaceFileCmd.make({ sessionId: $.props.sessionId.trim(), path, content })
      ),
    CompletedSaveFile: ($, { ok, message }) =>
      $.evolve({
        savingFile: false,
        saveError: ok ? null : message,
        saveNotice: ok ? message : null,
        ...(ok ? { refreshNonce: $.model.refreshNonce + 1 } : {})
      }),
    RequestedOpenInEditor: ($, { path }) =>
      $.evolve({ saveError: null, saveNotice: null }).run(
        OpenInDesktopEditorCmd.make({ sessionId: $.props.sessionId.trim(), path })
      ),
    CompletedOpenInEditor: ($, { ok, message }) =>
      $.evolve({
        saveError: ok ? null : message,
        saveNotice: ok ? message : null
      }),
    ClickedMentionFileLine: ($, { path, line }) => {
      dispatchComposerPrefill(`@${path}:L${line} `, true)
      return $.model
    },

    // GitActionsBar
    RequestedGitStatus: ($) => {
      const sid = $.props.sessionId.trim()
      if (!sid) return $.model
      return $.run(LoadGitStatusCmd.make({ sessionId: sid, repoDir: $.model.diffRepoDir }))
    },
    CompletedGitStatus: ($, { sessionId, status }) =>
      $.evolve({ gitStatus: status, gitStatusSessionId: sessionId }),
    RequestedGitAction: ($, { request }) => {
      const sid = $.props.sessionId.trim()
      const reqWithRepo: WorkspaceGitActionRequest = {
        ...request,
        ...(request.repoDir === undefined && $.model.diffRepoDir
          ? { repoDir: $.model.diffRepoDir }
          : {})
      }
      return $.evolve({
        gitBusy: true,
        gitLastError: null,
        gitHookLines: []
      }).run(RunGitActionCmd.make({ sessionId: sid, request: reqWithRepo }))
    },
    CompletedGitAction: ($, { result }) =>
      $.evolve({
        gitBusy: false,
        gitHookLines: [...result.outputLines],
        gitLastError: result.ok ? null : (result.error ?? "Git action failed"),
        ...(result.status !== undefined ? { gitStatus: result.status } : {}),
        ...(result.prUrl !== undefined ? { gitLastPrUrl: result.prUrl } : {}),
        ...(result.prNumber !== undefined ? { gitLastPrNumber: result.prNumber } : {}),
        refreshNonce: $.model.refreshNonce + 1
      }),
    RequestedGenerateGitText: ($) =>
      $.evolve({ gitGeneratingText: true, gitLastError: null }).run(
        GenerateGitTextCmd.make({
          sessionId: $.props.sessionId.trim(),
          repoDir: $.model.diffRepoDir,
          baseRef: $.model.diffBaseRef
        })
      ),
    CompletedGenerateGitText: ($, { ok, draft, error }) =>
      $.evolve({
        gitGeneratingText: false,
        gitLastError: ok ? null : error,
        ...(draft !== null
          ? {
              gitGeneratedCommitMessage: draft.commitMessage,
              gitGeneratedPrTitle: draft.prTitle,
              gitGeneratedPrBody: draft.prBody
            }
          : {})
      }),

    // Checkpoints & Rewind
    RequestedLoadCheckpoints: ($) => {
      const sid = $.props.sessionId.trim()
      if (!sid) return $.model
      return $.evolve({ checkpointsLoading: true }).run(LoadCheckpointsCmd.make({ sessionId: sid }))
    },
    CompletedLoadCheckpoints: ($, { sessionId, payload }) =>
      $.evolve({
        checkpointsLoading: false,
        checkpointsSessionId: sessionId,
        ...(payload !== null
          ? {
              checkpoints: [...payload.checkpoints],
              checkpointHarness: payload.harness,
              supportsConversationRollback: payload.supportsConversationRollback
            }
          : {})
      }),
    ViewedTurnDiff: ($, { turnId }) => {
      const nextPanel = openOrFocusTab($.model.panelState, makeSingletonTab("diff"))
      persistPanelState($.props.sessionId, nextPanel)
      return $.evolve({
        panelState: nextPanel,
        diffSource: "turn",
        diffTurnId: turnId,
        refreshNonce: $.model.refreshNonce + 1
      }).emit(InspectorPaneEmit.ChangedTab({ tab: "diffs" }))
    },
    OpenedRewindConfirm: ($, { target }) =>
      $.evolve({
        rewindTarget: target,
        rewindError: null,
        rewindErrorCode: null,
        rewindNotice: null
      }),
    ClosedRewindConfirm: ($) =>
      $.evolve({ rewindTarget: null, rewindError: null, rewindErrorCode: null }),
    ConfirmedRewind: ($, { restoreFiles, createHandoffFork }) => {
      const target = $.model.rewindTarget
      const sid = $.props.sessionId.trim()
      if (!target || !sid || $.model.rewindBusy) return $
      return $.evolve({ rewindBusy: true, rewindError: null, rewindErrorCode: null }).run(
        RewindSessionCmd.make({
          sessionId: sid,
          targetOrdinal: target.ordinal,
          targetTurnId: target.turnId,
          restoreFiles,
          createHandoffFork
        })
      )
    },
    CompletedRewind: ($, { ok, response, error, code }) => {
      if (!ok || !response) {
        return $.evolve({
          rewindBusy: false,
          rewindError: error ?? "Rewind failed",
          rewindErrorCode: code
        })
      }
      if (response.restoredPrompt && response.restoredPrompt.trim().length > 0) {
        dispatchComposerPrefill(response.restoredPrompt, false)
      }
      const notice =
        response.mode === "handoff_fork" && response.forkedSessionId
          ? `Created portable handoff fork (${response.forkedSessionId.slice(0, 12)}) at Turn #${response.targetOrdinal}.`
          : response.restoredFiles
            ? `Rewound conversation and restored workspace files to Turn #${response.targetOrdinal}.`
            : `Rewound conversation to Turn #${response.targetOrdinal} (workspace files preserved).`
      const sid = $.props.sessionId.trim()
      return $.evolve({
        rewindBusy: false,
        rewindTarget: null,
        rewindError: null,
        rewindErrorCode: null,
        rewindNotice: notice,
        refreshNonce: $.model.refreshNonce + 1
      })
        .emit(
          InspectorPaneEmit.RewoundSession({
            sessionId: response.sessionId,
            ...(response.forkedSessionId !== undefined
              ? { forkedSessionId: response.forkedSessionId }
              : {})
          })
        )
        .run(LoadCheckpointsCmd.make({ sessionId: sid }))
    },
    ToggledFloatingPreview: ($, { floating, session }) =>
      $.emit(InspectorPaneEmit.ToggledFloatingPreview({ floating, session })),
    UpdatedPreviewSession: ($, { session }) =>
      $.emit(InspectorPaneEmit.UpdatedPreviewSession({ session }))
  },
  view: (h, model) => {
    const activeTab = h.props.activeTab
    const sessionId = h.props.sessionId.trim()
    const snapshot = h.props.snapshot
    const isDesktop = Boolean(h.props.isDesktop)
    const canEdit = h.props.canEdit !== false
    const diffRes = h.queries.diff
    const treeRes = h.queries.tree
    const fileRes = h.queries.file

    const retryButton = () =>
      Button(h, {
        color: "secondary",
        variant: "outline",
        size: "2xs",
        attrs: { "data-testid": "inspector-retry-btn" },
        onClick: InspectorPaneMessage.ClickedRefresh(),
        children: "Retry"
      })

    const renderWorkspaceFailure = (
      cause: Cause.Cause<WorkspaceQueryError>,
      context: "diff" | "tree" | "file"
    ) => {
      const errOpt = Cause.findErrorOption(cause)
      const err = Option.isSome(errOpt) ? errOpt.value : null
      const code = err?.code ?? ""
      const status = err?.status
      const message = err?.message ?? String(cause)

      if (code === "desktop_host_offline") {
        return Alert(h, {
          color: "warning",
          variant: "soft",
          title: "Desktop host offline",
          description: message || "Reconnect your desktop host bridge to inspect workspace files.",
          actions: retryButton(),
          actionsPlacement: "bottom"
        })
      }
      if (code === "desktop_host_timeout") {
        return Alert(h, {
          color: "warning",
          variant: "soft",
          title: "Desktop host offline",
          description: message || "Desktop host timed out while reading workspace files.",
          actions: retryButton(),
          actionsPlacement: "bottom"
        })
      }
      if (code === "desktop_host_upgrade_required") {
        return Alert(h, {
          color: "warning",
          variant: "soft",
          title: "Desktop bridge update required",
          description:
            message ||
            "Update desktop-host-bridge.mjs on your workstation to inspect workspace files.",
          actions: retryButton(),
          actionsPlacement: "bottom"
        })
      }
      if (code === "session_not_found" || code === "workspace_not_ready" || code === "session_required") {
        return EmptyMessage(h, {
          icon: context === "diff" ? "git-diff" : "folder",
          title: "No workspace attached yet",
          description: "Start a turn in this session to inspect its files and diffs.",
          actions: retryButton()
        })
      }
      if (code === "sandbox_unavailable" || code === "workspace_unattached") {
        return Alert(h, {
          color: "info",
          variant: "soft",
          title: "Workspace unavailable",
          description: message || "No workspace sandbox is attached to this session.",
          actions: retryButton(),
          actionsPlacement: "bottom"
        })
      }
      if (code === "binary_file" || status === 415) {
        return EmptyMessage(h, {
          icon: "file-text",
          title: "Binary file",
          description: message || "Binary file preview is not supported."
        })
      }
      if (code === "forbidden" || code === "path_forbidden" || code === "symlink_escape") {
        return Alert(h, {
          color: "danger",
          variant: "soft",
          title: "Access denied",
          description: message || "You do not have permission to inspect this path."
        })
      }
      return Alert(h, {
        color: "danger",
        variant: "soft",
        title:
          context === "diff"
            ? "Diff unavailable"
            : context === "file"
              ? "Cannot open file"
              : "Workspace unavailable",
        description: message,
        actions: retryButton(),
        actionsPlacement: "bottom"
      })
    }

    const allTools: Array<{ readonly turn: number; readonly tool: ToolCallEntry }> = []
    for (const msg of snapshot?.messages ?? []) {
      for (const tool of msg.tools) {
        allTools.push({ turn: msg.turn, tool })
      }
    }
    const commandTools = allTools.filter((t) => t.tool.kind === "command")

    const renderDiffsPanel = () => {
      if (sessionId.length === 0) {
        return h.div.class("flex flex-1 items-center justify-center p-4").children(
          EmptyMessage(h, {
            icon: "git-diff",
            title: "No workspace attached yet",
            description: "Start a turn in this session to inspect its files and diffs."
          })
        )
      }
      if (AsyncResult.isInitial(diffRes)) {
        return h.div.class("flex flex-1 items-center justify-center p-6").children(
          LoadingIndicator(h, { size: 18, label: "Loading workspace diff" })
        )
      }
      if (AsyncResult.isFailure(diffRes)) {
        return h.div.class("p-3").children(renderWorkspaceFailure(diffRes.cause, "diff"))
      }
      const data = diffRes.value
      const notHydrated = data.unavailableReason === "sandbox_not_hydrated"
      const effectiveGitStatus =
        model.gitStatus !== null && model.gitStatusSessionId === sessionId
          ? model.gitStatus
          : (data.gitStatus ?? null)

      return h.div.class("flex flex-1 flex-col gap-2 overflow-y-auto p-2").children(
        h.div.class("flex items-center justify-between gap-1.5").children(
          h.div.class("flex items-center gap-1.5 min-w-0").children(
            Icon(h, { name: "git-branch", size: 13 }),
            h.span.class("truncate font-mono text-xs text-primary").children(
              data.isGitRepo ? data.branch || "HEAD" : "No git repository"
            ),
            Badge(h, {
              color: data.clean ? "success" : "warning",
              variant: "soft",
              size: "sm",
              children: data.clean ? "clean" : `${data.files.length} changed`
            })
          ),
          h.div.class("flex items-center gap-1").children(
            data.isGitRepo && effectiveGitStatus === null
              ? Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "2xs",
                  attrs: { "data-testid": "git-load-controls-btn" },
                  onClick: InspectorPaneMessage.RequestedGitStatus(),
                  children: "Git"
                })
              : null,
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "2xs",
              uniform: true,
              attrs: { "aria-label": "Refresh diff", "data-testid": "diff-refresh" },
              onClick: InspectorPaneMessage.ClickedRefresh(),
              children: Icon(h, { name: "refresh", size: 12 })
            })
          )
        ),

        // Interactive Git & Worktree Controls
        effectiveGitStatus !== null
          ? GitActionsBar(h, {
              key: `git-bar-${sessionId}`,
              props: {
                status: effectiveGitStatus,
                busy: model.gitBusy,
                generatingText: model.gitGeneratingText,
                generatedCommitMessage: model.gitGeneratedCommitMessage,
                generatedPrTitle: model.gitGeneratedPrTitle,
                generatedPrBody: model.gitGeneratedPrBody,
                hookLines: [...model.gitHookLines],
                lastError: model.gitLastError,
                lastPrUrl: model.gitLastPrUrl,
                lastPrNumber: model.gitLastPrNumber,
                canMutate: canEdit
              },
              onEmit: {
                RequestedAction: ({ request }) =>
                  InspectorPaneMessage.RequestedGitAction({ request }),
                RequestedGenerateText: () => InspectorPaneMessage.RequestedGenerateGitText(),
                RequestedRefreshStatus: () => InspectorPaneMessage.RequestedGitStatus()
              }
            })
          : null,

        // 4-Source Interactive Diffs Panel (or clean empty state for non-hydrated / non-git)
        notHydrated || (!data.isGitRepo && data.files.length === 0)
          ? EmptyMessage(h, {
              icon: "git-diff",
              title: notHydrated ? "No workspace attached yet" : "No workspace diffs yet",
              description: notHydrated
                ? "Start a turn in this session to hydrate its repository and inspect live diffs."
                : "Attach a local worker or Linux sandbox repository to inspect live git diffs.",
              ...(notHydrated ? { actions: retryButton() } : {})
            })
          : DiffPanel(h, {
              key: `diff-panel-${sessionId}`,
              props: {
                files: [...data.files],
                diffSource: data.diffSource ?? model.diffSource,
                branch: data.branch,
                ...(data.baseRef !== undefined
                  ? { baseRef: data.baseRef }
                  : model.diffBaseRef
                    ? { baseRef: model.diffBaseRef }
                    : {}),
                ...(data.availableBaseRefs !== undefined
                  ? { availableBaseRefs: [...data.availableBaseRefs] }
                  : {}),
                ...(data.commitSha !== undefined
                  ? { commitSha: data.commitSha }
                  : model.diffCommitSha
                    ? { commitSha: model.diffCommitSha }
                    : {}),
                ...(data.commits !== undefined ? { commits: [...data.commits] } : {}),
                ...(data.turnId !== undefined
                  ? { turnId: data.turnId }
                  : model.diffTurnId
                    ? { turnId: model.diffTurnId }
                    : {}),
                ...(data.turns !== undefined ? { turns: [...data.turns] } : {}),
                ...(data.repos !== undefined ? { repos: [...data.repos] } : {}),
                ...(data.activeRepoDir !== undefined
                  ? { activeRepoDir: data.activeRepoDir }
                  : model.diffRepoDir
                    ? { activeRepoDir: model.diffRepoDir }
                    : {}),
                ignoreWhitespace: model.diffIgnoreWhitespace,
                ...(data.truncated !== undefined ? { truncated: data.truncated } : {}),
                ...(data.unavailableReason !== undefined
                  ? { unavailableReason: data.unavailableReason }
                  : {})
              },
              onEmit: {
                ChangedSource: ({ source }) => InspectorPaneMessage.ChangedDiffSource({ source }),
                SelectedBaseRef: ({ baseRef }) =>
                  InspectorPaneMessage.SelectedDiffBaseRef({ baseRef }),
                SelectedCommit: ({ commitSha }) =>
                  InspectorPaneMessage.SelectedDiffCommit({ commitSha }),
                SelectedTurn: ({ turnId }) => InspectorPaneMessage.SelectedDiffTurn({ turnId }),
                SelectedRepo: ({ repoDir }) => InspectorPaneMessage.SelectedDiffRepo({ repoDir }),
                ToggledIgnoreWhitespace: ({ ignoreWhitespace }) =>
                  InspectorPaneMessage.ToggledDiffWhitespace({ ignoreWhitespace }),
                AddedReviewComment: ({ chip }) =>
                  InspectorPaneMessage.AddedDiffComment({ chip }),
                RequestedOpenFile: ({ path }) =>
                  InspectorPaneMessage.OpenedFileFromDiff({ path })
              }
            })
      )
    }

    const renderFilesPanel = () => {
      if (sessionId.length === 0) {
        return h.div.class("flex flex-1 items-center justify-center p-4").children(
          EmptyMessage(h, {
            icon: "folder",
            title: "No workspace attached yet",
            description: "Start a turn in this session to inspect its files and diffs."
          })
        )
      }
      if (model.selectedFile !== null) {
        return h.div.class("flex flex-1 flex-col gap-2 overflow-y-auto p-3").children(
          h.div.class("flex items-center justify-between gap-2").children(
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              attrs: { "data-testid": "files-back-btn" },
              onClick: InspectorPaneMessage.SelectedFile({ path: null }),
              children: [
                Icon(h, { name: "arrow-left", size: 13 }),
                h.span("Files")
              ]
            }),
            h.span.class("truncate font-mono text-xs text-secondary").children(model.selectedFile)
          ),
          AsyncResult.isInitial(fileRes)
            ? h.div.class("flex items-center justify-center py-8").children(
                LoadingIndicator(h, { size: 16, label: "Reading file" })
              )
            : AsyncResult.isFailure(fileRes)
              ? renderWorkspaceFailure(fileRes.cause, "file")
              : [
                  h.div.class("flex items-center gap-2").children(
                    Badge(h, {
                      color: "secondary",
                      variant: "outline",
                      size: "sm",
                      className: "font-mono",
                      children: fileRes.value.language
                    }),
                    Badge(h, {
                      color: "secondary",
                      variant: "soft",
                      size: "sm",
                      className: "font-mono",
                      children: formatBytes(fileRes.value.bytes)
                    }),
                    fileRes.value.truncated
                      ? Badge(h, { color: "warning", variant: "soft", size: "sm", children: "truncated" })
                      : null
                  ),
                  FileEditor(h, {
                    key: `file-editor-${fileRes.value.path}`,
                    props: {
                      path: fileRes.value.path,
                      content: fileRes.value.content,
                      language: fileRes.value.language,
                      bytes: fileRes.value.bytes,
                      truncated: fileRes.value.truncated,
                      canEdit,
                      saving: model.savingFile,
                      saveError: model.saveError,
                      saveNotice: model.saveNotice,
                      isDesktop
                    },
                    onEmit: {
                      RequestedSave: ({ path, content }) =>
                        InspectorPaneMessage.RequestedSaveFile({ path, content }),
                      RequestedOpenInEditor: ({ path }) =>
                        InspectorPaneMessage.RequestedOpenInEditor({ path }),
                      RequestedMentionLine: ({ path, line }) =>
                        InspectorPaneMessage.ClickedMentionFileLine({ path, line })
                    }
                  })
                ]
        )
      }

      const entries = AsyncResult.isSuccess(treeRes) ? treeRes.value.entries : []
      const treeNotHydrated =
        AsyncResult.isSuccess(treeRes) && treeRes.value.unavailableReason === "sandbox_not_hydrated"
      const filter = model.fileFilter.trim().toLowerCase()
      const visible =
        filter.length === 0
          ? entries
          : entries.filter((e) => e.name.toLowerCase().includes(filter))

      return h.div.class("flex flex-1 flex-col gap-2 overflow-y-auto p-3").children(
        h.div.class("flex items-center gap-1.5").children(
          Input(h, {
            value: model.fileFilter,
            placeholder: "Filter files…",
            size: "xs",
            variant: "outline",
            clearable: true,
            startAdornment: Icon(h, { name: "search", size: 12 }),
            ariaLabel: "Filter workspace files",
            testId: "files-filter-input",
            onInput: (value) => InspectorPaneMessage.UpdatedFileFilter({ value }),
            onClear: InspectorPaneMessage.UpdatedFileFilter({ value: "" })
          }),
          Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "xs",
            uniform: true,
            attrs: { "aria-label": "Refresh file tree" },
            onClick: InspectorPaneMessage.ClickedRefresh(),
            children: Icon(h, { name: "refresh", size: 12 })
          })
        ),
        model.dir.length > 0
          ? h.div.class("flex items-center gap-1.5 font-mono text-xs text-secondary").children(
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "2xs",
                onClick: InspectorPaneMessage.OpenedDir({ dir: parentDirOf(model.dir) }),
                children: [Icon(h, { name: "arrow-left", size: 12 }), h.span("..")]
              }),
              h.span.class("truncate").children(`/${model.dir}`)
            )
          : null,
        AsyncResult.isInitial(treeRes)
          ? h.div.class("flex items-center justify-center py-8").children(
              LoadingIndicator(h, { size: 16, label: "Listing workspace" })
            )
          : AsyncResult.isFailure(treeRes)
            ? renderWorkspaceFailure(treeRes.cause, "tree")
            : visible.length === 0
              ? EmptyMessage(h, {
                  icon: "folder",
                  title: treeNotHydrated ? "No workspace attached yet" : "No files found",
                  description: treeNotHydrated
                    ? "Start a turn in this session to hydrate its workspace files."
                    : filter.length > 0
                      ? "Clear filter to see entries."
                      : "Directory is empty.",
                  ...(treeNotHydrated ? { actions: retryButton() } : {})
                })
              : h.div.class("flex flex-col gap-0.5").children(
                  ...visible.map((entry, idx) =>
                    Button(h, {
                      key: `${entry.kind}:${entry.path}:${idx}`,
                      color: "secondary",
                      variant: "ghost",
                      size: "xs",
                      block: true,
                      className: "justify-between font-mono",
                      attrs: { "data-testid": `ws-entry-${entry.name}` },
                      onClick:
                        entry.kind === "dir"
                          ? InspectorPaneMessage.OpenedDir({ dir: entry.path })
                          : InspectorPaneMessage.SelectedFile({ path: entry.path }),
                      children: [
                        h.span.class("inline-flex items-center gap-2 min-w-0 truncate").children(
                          Icon(h, {
                            name: entry.kind === "dir" ? "folder" : "file-text",
                            size: 13
                          }),
                          h.span.class("truncate").children(entry.name)
                        ),
                        entry.kind === "file"
                          ? h.span.class("shrink-0 text-2xs text-tertiary").children(
                              formatBytes(entry.size)
                            )
                          : Icon(h, { name: "chevron-right", size: 12 })
                      ]
                    })
                  )
                )
      )
    }

    const renderTerminalPanel = () =>
      h.div.class("flex flex-1 min-h-0 flex-col overflow-hidden").children(
        h.div.class("flex flex-1 min-h-[220px] flex-col overflow-hidden").children(
          LazyTerminalWorkspace(h, {
            key: `inspector-pty-${sessionId || "none"}`,
            props: {
              sessionId,
              dockMode: "inspector"
            },
            onEmit: {
              SentSelectionToComposer: (sel) => InspectorPaneMessage.SentTerminalSelection(sel),
              RequestedOpenFile: ({ path }) => InspectorPaneMessage.OpenedTerminalFile({ path }),
              RequestedToggleDock: () => InspectorPaneMessage.ToggledTerminalDock()
            },
            fallback: (result) =>
              h.div.class("flex flex-1 items-center justify-center p-4").children(
                result._tag === "Failure"
                  ? Alert(h, {
                    color: "danger",
                    variant: "soft",
                    title: "Terminal bundle failed to load",
                    description: "Reload the page to retry loading the interactive terminal."
                  })
                  : LoadingIndicator(h, { size: 16, label: "Loading interactive terminal" })
              )
          })
        ),
        commandTools.length > 0
          ? h.div
            .class("border-t border-default max-h-[42%] overflow-y-auto p-3 flex flex-col gap-2")
            .attrs({ "data-testid": "inspector-agent-command-logs" })
            .children(
              h.div.class("flex items-center justify-between").children(
                h.span.class("font-mono text-2xs font-semibold uppercase tracking-wide text-secondary").children(
                  "Agent Command Logs"
                ),
                Badge(h, {
                  color: "secondary",
                  variant: "soft",
                  size: "sm",
                  children: String(commandTools.length)
                })
              ),
              ...commandTools.map(({ turn, tool }, idx) =>
                CollapsiblePanel(h, {
                  key: `term-${turn}-${idx}-${tool.id}`,
                  props: {
                    title: `$ ${tool.command} [turn #${turn} · exit ${tool.exit ?? "?"}${tool.timedOut ? " timeout" : ""}]`,
                    content: tool.output.length > 0 ? tool.output : "(no output)",
                    defaultOpen: true,
                    mono: true,
                    preformatted: true
                  }
                })
              )
            )
          : null
      )

    const renderActivityPanel = () => {
      const todos = snapshot?.todos ?? []
      const stats = snapshot?.stats ?? null
      const messages = snapshot?.messages ?? []
      const tokPerSec =
        stats && stats.decodeMs > 0
          ? Math.round((stats.outputTokens / stats.decodeMs) * 1000)
          : null
      const activeCheckpoints =
        model.checkpointsSessionId === sessionId ? model.checkpoints : []
      const userTurns = messages.filter((m) => m.role === "user")

      return h.div.class("flex flex-1 flex-col gap-3 overflow-y-auto p-3").children(
        Card(h, { className: "p-3 flex flex-col gap-2" }).children(
          h.div.class("flex items-center justify-between").children(
            h.span.class("font-mono text-xs font-semibold text-primary").children("Session Telemetry"),
            Badge(h, {
              color:
                snapshot?.status === "ready"
                  ? "success"
                  : snapshot?.status === "running"
                    ? "info"
                    : "secondary",
              variant: "soft",
              size: "sm",
              children: snapshot?.status ?? "idle"
            })
          ),
          h.div.class("grid grid-cols-2 gap-2 font-mono text-xs").children(
            h.div.class("flex flex-col gap-0.5").children(
              h.span.class("text-2xs text-tertiary").children("SESSION"),
              h.span.class("truncate text-primary").children(snapshot?.sessionId ?? "—")
            ),
            h.div.class("flex flex-col gap-0.5").children(
              h.span.class("text-2xs text-tertiary").children("TURNS"),
              h.span.class("text-primary").children(String(snapshot?.activeTurn ?? 0))
            ),
            h.div.class("flex flex-col gap-0.5").children(
              h.span.class("text-2xs text-tertiary").children("TTFT"),
              h.span.class("text-primary").children(stats ? `${stats.ttftMs}ms` : "—")
            ),
            h.div.class("flex flex-col gap-0.5").children(
              h.span.class("text-2xs text-tertiary").children("THROUGHPUT"),
              h.span.class("text-primary").children(tokPerSec !== null ? `${tokPerSec} tok/s` : "—")
            )
          )
        ),

        Card(h, { className: "p-3 flex flex-col gap-2" }).children(
          h.div.class("flex items-center justify-between").children(
            h.span.class("font-mono text-xs font-semibold text-primary").children("Tasks"),
            Badge(h, { color: "secondary", variant: "soft", size: "sm", children: String(todos.length) })
          ),
          todos.length === 0
            ? h.p.class("text-xs text-tertiary").children("No active agent checklist items.")
            : h.ul.class("flex flex-col gap-1.5 font-mono text-xs").children(
                ...todos.map((item, idx) =>
                  h.li.key(`todo-${idx}-${item.id || item.content}`).class("flex items-center gap-2").children(
                    Badge(h, {
                      color:
                        item.status === "completed" || item.status === "done"
                          ? "success"
                          : item.status === "in_progress"
                            ? "info"
                            : "secondary",
                      variant: "soft",
                      size: "sm",
                      children: item.status
                    }),
                    h.span.class("truncate text-primary").children(item.content)
                  )
                )
              )
        ),

        // Per-Turn Checkpoints & Safe Rewind Card
        Card(h, { className: "p-3 flex flex-col gap-2" }).children(
          h.div.class("flex items-center justify-between gap-2").children(
            h.span.class("font-mono text-xs font-semibold text-primary").children("Checkpoints"),
            h.div.class("flex items-center gap-1").children(
              Badge(h, {
                color: "secondary",
                variant: "soft",
                size: "sm",
                children: String(
                  activeCheckpoints.length > 0 ? activeCheckpoints.length : messages.length
                )
              }),
              sessionId.length > 0
                ? Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "2xs",
                    uniform: true,
                    attrs: {
                      "aria-label": "Refresh checkpoints",
                      "data-testid": "checkpoints-refresh-btn"
                    },
                    onClick: InspectorPaneMessage.RequestedLoadCheckpoints(),
                    children: Icon(h, { name: "refresh", size: 11 })
                  })
                : null
            )
          ),

          model.rewindNotice
            ? Alert(h, {
                color: "info",
                variant: "soft",
                title: "Checkpoint updated",
                description: model.rewindNotice,
                attrs: { "data-testid": "rewind-notice" }
              })
            : null,

          model.rewindError
            ? Alert(h, {
                color: "danger",
                variant: "soft",
                title:
                  model.rewindErrorCode === "rollback_unsupported"
                    ? "Provider rollback unsupported"
                    : "Rewind failed",
                description: model.rewindError,
                attrs: { "data-testid": "rewind-error" },
                ...(model.rewindErrorCode === "rollback_unsupported" && model.rewindTarget !== null
                  ? {
                      actions: Button(h, {
                        color: "primary",
                        variant: "solid",
                        size: "2xs",
                        attrs: { "data-testid": "rewind-handoff-fork-btn" },
                        onClick: InspectorPaneMessage.ConfirmedRewind({
                          restoreFiles: false,
                          createHandoffFork: true
                        }),
                        children: "Create handoff fork"
                      }),
                      actionsPlacement: "bottom" as const
                    }
                  : {})
              })
            : null,

          // Monochrome Rewind confirmation card
          model.rewindTarget !== null
            ? h.div
                .class("flex flex-col gap-2 rounded-md border border-strong bg-surface-subtle p-2.5")
                .attrs({ "data-testid": "rewind-confirm-card" })
                .children(
                  h.div.class("text-xs font-medium text-primary").children(
                    `Rewind to Turn #${model.rewindTarget.ordinal}?`
                  ),
                  model.rewindTarget.promptPreview
                    ? h.div.class("text-xs font-mono text-secondary truncate").children(
                        model.rewindTarget.promptPreview
                      )
                    : null,
                  !model.supportsConversationRollback
                    ? h.div.class("text-xs text-secondary").children(
                        `Active harness (${model.checkpointHarness}) does not support native conversation rollback. You can create a portable handoff fork instead.`
                      )
                    : h.div.class("text-xs text-tertiary").children(
                        "Choose whether to rewind conversation history only, or also revert workspace files to this turn's hidden Git checkpoint."
                      ),
                  h.div.class("flex flex-wrap items-center gap-1.5").children(
                    model.supportsConversationRollback
                      ? Button(h, {
                          color: "secondary",
                          variant: "outline",
                          size: "2xs",
                          disabled: model.rewindBusy,
                          attrs: { "data-testid": "rewind-conv-only-btn" },
                          onClick: InspectorPaneMessage.ConfirmedRewind({
                            restoreFiles: false,
                            createHandoffFork: false
                          }),
                          children: "Rewind conversation only"
                        })
                      : null,
                    model.supportsConversationRollback
                      ? Button(h, {
                          color: "primary",
                          variant: "solid",
                          size: "2xs",
                          disabled: model.rewindBusy,
                          attrs: { "data-testid": "rewind-with-files-btn" },
                          onClick: InspectorPaneMessage.ConfirmedRewind({
                            restoreFiles: true,
                            createHandoffFork: false
                          }),
                          children: "Revert workspace files too"
                        })
                      : Button(h, {
                          color: "primary",
                          variant: "solid",
                          size: "2xs",
                          disabled: model.rewindBusy,
                          attrs: { "data-testid": "rewind-handoff-fork-btn" },
                          onClick: InspectorPaneMessage.ConfirmedRewind({
                            restoreFiles: false,
                            createHandoffFork: true
                          }),
                          children: "Create handoff fork"
                        }),
                    Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "2xs",
                      attrs: { "data-testid": "rewind-cancel-btn" },
                      onClick: InspectorPaneMessage.ClosedRewindConfirm(),
                      children: "Cancel"
                    })
                  )
                )
            : null,

          model.checkpointsLoading
            ? h.div.class("py-3 flex justify-center").children(
                LoadingIndicator(h, { size: 14, label: "Loading checkpoints" })
              )
            : activeCheckpoints.length > 0
              ? h.div.class("flex flex-col gap-1.5").children(
                  ...activeCheckpoints.map((cp, idx) =>
                    h.div
                      .key(`cp-${cp.ordinal}-${idx}-${cp.turnId}`)
                      .class("flex items-center justify-between gap-2 text-xs py-1 border-b border-subtle last:border-b-0")
                      .attrs({ "data-testid": `checkpoint-row-${cp.ordinal}` })
                      .children(
                        h.div.class("flex flex-col min-w-0 flex-1").children(
                          h.span.class("truncate font-mono text-primary").children(
                            `#${cp.ordinal} ${cp.promptPreview || cp.turnId}`
                          ),
                          h.span.class("text-2xs font-mono text-tertiary truncate").children(
                            cp.fileCount !== undefined
                              ? `${cp.fileCount} files (+${cp.additions ?? 0}/-${cp.deletions ?? 0}) · ${cp.status}`
                              : cp.status
                          )
                        ),
                        h.div.class("flex items-center gap-1 shrink-0").children(
                          cp.status === "ready"
                            ? Button(h, {
                                color: "secondary",
                                variant: "ghost",
                                size: "2xs",
                                attrs: { "data-testid": "checkpoint-diff-btn" },
                                onClick: InspectorPaneMessage.ViewedTurnDiff({ turnId: cp.turnId }),
                                children: "Diff"
                              })
                            : null,
                          canEdit
                            ? Button(h, {
                                color: "secondary",
                                variant: "outline",
                                size: "2xs",
                                attrs: { "data-testid": "checkpoint-rewind-btn" },
                                onClick: InspectorPaneMessage.OpenedRewindConfirm({
                                  target: {
                                    turnId: cp.turnId,
                                    ordinal: cp.ordinal,
                                    promptPreview: cp.promptPreview ?? ""
                                  }
                                }),
                                children: [Icon(h, { name: "rotate-ccw", size: 11 }), h.span("Rewind")]
                              })
                            : null
                        )
                      )
                  )
                )
              : messages.length === 0
                ? h.p.class("text-xs text-tertiary").children(
                    "Turn checkpoints appear here after your first prompt."
                  )
                : h.div.class("flex flex-col gap-1.5").children(
                    ...messages.map((m, idx) =>
                      h.div.key(`msg-${m.turn}-${idx}-${m.id}`).class("flex items-center justify-between gap-2 text-xs").children(
                        h.span.class("truncate font-mono text-secondary").children(
                          `#${m.turn} ${m.role}: ${(m.text || m.thinking || "(streaming)").slice(0, 48)}`
                        ),
                        h.div.class("flex items-center gap-1 shrink-0").children(
                          m.tools.length > 0
                            ? Badge(h, {
                                color: "info",
                                variant: "soft",
                                size: "sm",
                                children: `${m.tools.length} tools`
                              })
                            : null,
                          m.role === "user" && userTurns.length > 0 && canEdit
                            ? Button(h, {
                                color: "secondary",
                                variant: "ghost",
                                size: "2xs",
                                attrs: { "data-testid": "checkpoint-rewind-btn" },
                                onClick: InspectorPaneMessage.OpenedRewindConfirm({
                                  target: {
                                    turnId: m.id,
                                    ordinal: m.turn,
                                    promptPreview: (m.text || "").slice(0, 100)
                                  }
                                }),
                                children: Icon(h, { name: "rotate-ccw", size: 11 })
                              })
                            : null
                        )
                      )
                    )
                  )
        )
      )
    }

    const renderPreviewPanel = () =>
      PreviewPane(h, {
        key: `inspector-preview-${sessionId || "none"}`,
        props: {
          sessionId,
          ...(h.props.floatingPreview !== undefined ? { floating: h.props.floatingPreview } : {})
        },
        onEmit: {
          AttachedContextChip: () => undefined,
          ToggledFloating: ({ floating, session }) =>
            InspectorPaneMessage.ToggledFloatingPreview({ floating, session }),
          UpdatedSession: ({ session }) =>
            InspectorPaneMessage.UpdatedPreviewSession({ session })
        }
      })

    const renderFileTabPanel = (filePath: string) =>
      h.div.class("flex flex-1 flex-col gap-2 overflow-y-auto p-3").children(
        h.div.class("flex items-center justify-between gap-2").children(
          Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "xs",
            attrs: { "data-testid": "files-back-btn" },
            onClick: InspectorPaneMessage.SelectedFile({ path: null }),
            children: [
              Icon(h, { name: "arrow-left", size: 13 }),
              h.span("Files")
            ]
          }),
          h.span.class("truncate font-mono text-xs text-secondary").children(filePath)
        ),
        AsyncResult.isInitial(fileRes)
          ? h.div.class("flex items-center justify-center py-8").children(
              LoadingIndicator(h, { size: 16, label: "Reading file" })
            )
          : AsyncResult.isFailure(fileRes)
            ? renderWorkspaceFailure(fileRes.cause, "file")
            : [
                h.div.class("flex items-center gap-2").children(
                  Badge(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "sm",
                    className: "font-mono",
                    children: fileRes.value.language
                  }),
                  Badge(h, {
                    color: "secondary",
                    variant: "soft",
                    size: "sm",
                    className: "font-mono",
                    children: formatBytes(fileRes.value.bytes)
                  }),
                  fileRes.value.truncated
                    ? Badge(h, { color: "warning", variant: "soft", size: "sm", children: "truncated" })
                    : null
                ),
                FileEditor(h, {
                  key: `file-editor-${fileRes.value.path}`,
                  props: {
                    path: fileRes.value.path,
                    content: fileRes.value.content,
                    language: fileRes.value.language,
                    bytes: fileRes.value.bytes,
                    truncated: fileRes.value.truncated,
                    canEdit,
                    saving: model.savingFile,
                    saveError: model.saveError,
                    saveNotice: model.saveNotice,
                    isDesktop
                  },
                  onEmit: {
                    RequestedSave: ({ path, content }) =>
                      InspectorPaneMessage.RequestedSaveFile({ path, content }),
                    RequestedOpenInEditor: ({ path }) =>
                      InspectorPaneMessage.RequestedOpenInEditor({ path }),
                    RequestedMentionLine: ({ path, line }) =>
                      InspectorPaneMessage.ClickedMentionFileLine({ path, line })
                  }
                })
              ]
      )

    const adaptivePlan = resolveAdaptiveWorkbenchTabs(effectiveRuntimeCapabilities(h.props), {
      workspaceMode: h.props.workspaceMode
    })
    const linkedPullRequests = collectLinkedPullRequests(h.props)
    const extractedKnowledge = extractKnowledgeArtifactsFromSnapshot(snapshot)
    const knowledgeSources = [
      ...(h.props.knowledgeSources ?? []),
      ...extractedKnowledge.sources.filter(
        (s) => !(h.props.knowledgeSources ?? []).some((p) => p.url === s.url)
      )
    ]
    const knowledgeCanvasItems = [
      ...(h.props.knowledgeCanvasItems ?? []),
      ...extractedKnowledge.canvases.filter(
        (c) => !(h.props.knowledgeCanvasItems ?? []).some((p) => p.id === c.id)
      )
    ]
    const knowledgeDrafts = [
      ...(h.props.knowledgeDrafts ?? []),
      ...extractedKnowledge.drafts.filter(
        (d) => !(h.props.knowledgeDrafts ?? []).some((p) => p.id === d.id)
      )
    ]

    const renderSourcesPanel = () => {
      if (knowledgeSources.length === 0) {
        return h.div
          .class("flex flex-1 items-center justify-center p-4")
          .attrs({ "data-testid": "inspector-sources-empty" })
          .children(
            EmptyMessage(h, {
              icon: "bookmark",
              title: "No sources yet",
              description:
                "Shared URLs, arXiv papers, PDFs, and briefing citations from this thread appear here automatically."
            })
          )
      }
      return h.div
        .class("flex flex-1 min-h-0 flex-col gap-2 overflow-y-auto p-3")
        .attrs({ "data-testid": "inspector-sources-pane" })
        .children(
          ...knowledgeSources.map((src, idx) =>
            Card(h, { elevation: "secondary", className: "p-2.5 flex flex-col gap-1.5" })
              .key(src.id)
              .attrs({ "data-testid": `inspector-source-item-${idx + 1}` })
              .children(
                h.div.class("flex items-center justify-between gap-2").children(
                  h.span.class("truncate text-xs font-medium text-primary").children(src.title),
                  Badge(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "sm",
                    className: "font-mono shrink-0",
                    children: src.kind
                  })
                ),
                h.div.class("text-[11px] font-mono text-tertiary truncate").children(src.domain),
                src.excerpt
                  ? h.p.class("text-xs text-secondary line-clamp-2").children(src.excerpt)
                  : null,
                h.div.class("flex items-center justify-between gap-2 pt-1").children(
                  h.a
                    .class("inline-flex items-center gap-1 text-xs text-primary underline truncate")
                    .attrs({
                      href: src.url,
                      target: "_blank",
                      rel: "noopener noreferrer"
                    })
                    .children(Icon(h, { name: "external-link", size: 11 }), "Open source"),
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "2xs",
                    attrs: { "data-testid": `inspector-source-cite-${idx + 1}` },
                    onClick: InspectorPaneMessage.ClickedInsertSideChatToMain({
                      text: `Summarize and cross-check [${src.title}](${src.url})`
                    }),
                    children: "Cite"
                  })
                )
              )
          )
        )
    }

    const renderCanvasPanel = () => {
      if (knowledgeCanvasItems.length === 0) {
        return h.div
          .class("flex flex-1 items-center justify-center p-4")
          .attrs({ "data-testid": "inspector-canvas-empty" })
          .children(
            EmptyMessage(h, {
              icon: "layers",
              title: "Canvas ready",
              description:
                "Rendered visual explainers and 5-version perspectives produced via html_render appear here.",
              actions: Button(h, {
                color: "secondary",
                variant: "outline",
                size: "xs",
                attrs: { "data-testid": "inspector-canvas-five-versions-btn" },
                onClick: InspectorPaneMessage.ClickedInsertSideChatToMain({
                  text: "Use html_render to create a 5 versions visual explainer for this thread (ELI5, executive brief, technical deep-dive, skeptic view, and action checklist)."
                }),
                children: [Icon(h, { name: "layers", size: 12 }), "Generate 5 versions"]
              })
            })
          )
      }
      return h.div
        .class("flex flex-1 min-h-0 flex-col gap-2 overflow-y-auto p-3")
        .attrs({ "data-testid": "inspector-canvas-pane" })
        .children(
          ...knowledgeCanvasItems.map((canvas, idx) =>
            Card(h, { elevation: "secondary", className: "p-3 flex flex-col gap-1.5" })
              .key(canvas.id)
              .attrs({ "data-testid": `inspector-canvas-item-${idx + 1}` })
              .children(
                h.div.class("flex items-center justify-between gap-2").children(
                  h.span.class("truncate text-xs font-medium text-primary").children(canvas.title),
                  Badge(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "sm",
                    className: "font-mono shrink-0",
                    children: canvas.versionLabel ?? "Canvas"
                  })
                ),
                canvas.summary
                  ? h.p.class("text-xs text-secondary").children(canvas.summary)
                  : null,
                canvas.perspectives && canvas.perspectives.length > 0
                  ? h.div.class("flex flex-wrap gap-1 pt-0.5").children(
                      ...canvas.perspectives.map((p) =>
                        h.span
                          .key(p)
                          .class(
                            "rounded border border-subtle bg-surface px-1.5 py-0.5 text-[10px] text-tertiary"
                          )
                          .children(p)
                      )
                    )
                  : null
              )
          )
        )
    }

    const renderDraftsPanel = () => {
      if (knowledgeDrafts.length === 0) {
        return h.div
          .class("flex flex-1 items-center justify-center p-4")
          .attrs({ "data-testid": "inspector-drafts-empty" })
          .children(
            EmptyMessage(h, {
              icon: "file-text",
              title: "No drafts yet",
              description:
                "Pending email replies, notes, memos, and structured write-ups drafted in this thread appear here."
            })
          )
      }
      return h.div
        .class("flex flex-1 min-h-0 flex-col gap-2 overflow-y-auto p-3")
        .attrs({ "data-testid": "inspector-drafts-pane" })
        .children(
          ...knowledgeDrafts.map((draft, idx) =>
            Card(h, { elevation: "secondary", className: "p-3 flex flex-col gap-1.5" })
              .key(draft.id)
              .attrs({ "data-testid": `inspector-draft-item-${idx + 1}` })
              .children(
                h.div.class("flex items-center justify-between gap-2").children(
                  h.span.class("truncate text-xs font-medium text-primary").children(draft.title),
                  Badge(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "sm",
                    className: "font-mono shrink-0",
                    children: draft.kind
                  })
                ),
                h.p.class("text-xs text-secondary whitespace-pre-wrap line-clamp-5").children(draft.body),
                h.div.class("flex items-center justify-end pt-1").children(
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "2xs",
                    attrs: { "data-testid": `inspector-draft-insert-${idx + 1}` },
                    onClick: InspectorPaneMessage.ClickedInsertSideChatToMain({
                      text: draft.body
                    }),
                    children: "Insert to composer"
                  })
                )
              )
          )
        )
    }

    const renderRemoteSessionPanel = () => {
      const runtimeLabel =
        h.props.runtimeLabel ??
        snapshot?.runtimeLabel ??
        h.props.runtimeId ??
        snapshot?.runtimeId ??
        "Remote Runtime"
      const runtimeKind = h.props.runtimeKind ?? snapshot?.runtimeKind ?? "remote_api"
      const remoteSessionId = h.props.remoteSessionId ?? null
      const remoteSessionUrl = h.props.remoteSessionUrl ?? null
      const remoteStatus = h.props.remoteSessionStatus ?? snapshot?.status ?? "ready"
      const artifacts = h.props.remoteArtifacts ?? []

      return h.div
        .class("flex flex-1 min-h-0 flex-col gap-3 overflow-y-auto p-3")
        .attrs({ "data-testid": "inspector-remote-session-pane" })
        .children(
          Card(h, { elevation: "secondary", className: "p-3" }).children(
            h.div.class("flex items-center justify-between gap-2").children(
              h.div.class("flex min-w-0 items-center gap-2").children(
                Icon(h, { name: "cloud", size: 14, className: "shrink-0 text-secondary" }),
                h.span
                  .class("truncate text-xs font-medium text-primary")
                  .attrs({ "data-testid": "inspector-remote-runtime-label" })
                  .children(runtimeLabel)
              ),
              Badge(h, {
                color: "secondary",
                variant: "outline",
                size: "sm",
                children: remoteStatus
              })
            ),
            h.div.class("mt-2 flex flex-col gap-1 text-xs text-secondary").children(
              h.div.class("flex items-center justify-between gap-2").children(
                h.span.class("text-tertiary").children("Transport"),
                h.span.class("font-mono text-primary").children(runtimeKind)
              ),
              remoteSessionId
                ? h.div.class("flex items-center justify-between gap-2").children(
                    h.span.class("text-tertiary").children("External session"),
                    h.span
                      .class("truncate font-mono text-primary")
                      .attrs({ "data-testid": "inspector-remote-session-id" })
                      .children(remoteSessionId)
                  )
                : null
            ),
            remoteSessionUrl
              ? h.div.class("mt-2.5 flex items-center gap-2").children(
                  h.a
                    .class(
                      "inline-flex items-center gap-1.5 rounded-md border border-default bg-surface px-2.5 py-1 text-xs font-medium text-primary hover:bg-surface-secondary"
                    )
                    .attrs({
                      href: remoteSessionUrl,
                      target: "_blank",
                      rel: "noopener noreferrer",
                      "data-testid": "inspector-remote-session-link"
                    })
                    .children(
                      Icon(h, { name: "external-link", size: 12 }),
                      "Open external session"
                    )
                )
              : null
          ),
          Card(h, { elevation: "secondary", className: "p-3" }).children(
            h.div.class("flex items-center justify-between gap-2").children(
              h.span.class("text-xs font-medium text-primary").children("Linked Pull Requests"),
              h.span.class("text-[11px] text-tertiary").children(String(linkedPullRequests.length))
            ),
            linkedPullRequests.length > 0
              ? h.div.class("mt-2 flex flex-col gap-1.5").children(
                  ...linkedPullRequests.map((pr, idx) =>
                    h.a
                      .key(pr.url)
                      .class(
                        "flex items-center justify-between gap-2 rounded-md border border-subtle bg-surface px-2.5 py-1.5 text-xs text-primary hover:bg-surface-secondary"
                      )
                      .attrs({
                        href: pr.url,
                        target: "_blank",
                        rel: "noopener noreferrer",
                        "data-testid": `inspector-remote-pr-${idx + 1}`
                      })
                      .children(
                        h.span.class("inline-flex min-w-0 items-center gap-1.5").children(
                          Icon(h, { name: "git-pull-request", size: 12, className: "shrink-0 text-secondary" }),
                          h.span.class("truncate").children(pr.title || pr.url)
                        ),
                        pr.branch
                          ? h.span.class("shrink-0 font-mono text-[11px] text-tertiary").children(pr.branch)
                          : Icon(h, { name: "external-link", size: 11, className: "shrink-0 text-tertiary" })
                      )
                  )
                )
              : h.p.class("mt-1.5 text-xs text-tertiary").children(
                  "Pull requests opened by this remote agent appear here automatically."
                )
          ),
          artifacts.length > 0
            ? Card(h, { elevation: "secondary", className: "p-3" }).children(
                h.div.class("flex items-center justify-between gap-2").children(
                  h.span.class("text-xs font-medium text-primary").children("Synced Artifacts"),
                  h.span.class("text-[11px] text-tertiary").children(String(artifacts.length))
                ),
                h.div.class("mt-2 flex flex-col gap-1.5").children(
                  ...artifacts.map((art) =>
                    h.div
                      .key(art.id)
                      .class("flex items-center justify-between gap-2 rounded-md border border-subtle bg-surface px-2.5 py-1.5 text-xs")
                      .children(
                        h.span.class("truncate font-medium text-primary").children(art.name),
                        art.kind
                          ? h.span.class("shrink-0 font-mono text-[11px] text-tertiary").children(art.kind)
                          : null
                      )
                  )
                )
              )
            : null
        )
    }

    const renderArtifactsPanel = () => {
      const artifacts = h.props.remoteArtifacts ?? []
      if (artifacts.length === 0) {
        return h.div
          .class("flex flex-1 items-center justify-center p-4")
          .attrs({ "data-testid": "inspector-artifacts-empty" })
          .children(
            EmptyMessage(h, {
              icon: "layers",
              title: "No artifacts yet",
              description:
                "Files, reports, and structured outputs produced by this runtime will appear here."
            })
          )
      }
      return h.div
        .class("flex flex-1 min-h-0 flex-col gap-2 overflow-y-auto p-3")
        .attrs({ "data-testid": "inspector-artifacts-pane" })
        .children(
          ...artifacts.map((art) =>
            Card(h, { elevation: "secondary", className: "p-2.5" })
              .key(art.id)
              .children(
                h.div.class("flex items-center justify-between gap-2").children(
                  h.span.class("truncate text-xs font-medium text-primary").children(art.name),
                  art.kind
                    ? Badge(h, { color: "secondary", variant: "outline", size: "sm", children: art.kind })
                    : null
                ),
                art.summary
                  ? h.p.class("mt-1 text-xs text-secondary").children(art.summary)
                  : null,
                art.url
                  ? h.a
                      .class("mt-1.5 inline-flex items-center gap-1 text-xs text-primary underline")
                      .attrs({ href: art.url, target: "_blank", rel: "noopener noreferrer" })
                      .children(Icon(h, { name: "external-link", size: 11 }), "Open artifact")
                  : null
              )
          )
        )
    }

    const renderPullRequestPanel = () => {
      const prDetail = h.props.pullRequestDetail ?? null
      if (prDetail !== null) {
        return h.div
          .class("flex flex-1 min-h-0 flex-col overflow-y-auto p-3")
          .attrs({ "data-testid": "inspector-pr-pane" })
          .children(
            PullRequestReviewPane(h, {
              key: `rp-pr-${prDetail.prNumber}-${prDetail.headSha}`,
              props: { detail: prDetail }
            })
          )
      }
      if (linkedPullRequests.length > 0) {
        return h.div
          .class("flex flex-1 min-h-0 flex-col gap-2 overflow-y-auto p-3")
          .attrs({ "data-testid": "inspector-pr-pane" })
          .children(
            ...linkedPullRequests.map((pr, idx) =>
              Card(h, { elevation: "secondary", className: "p-3" })
                .key(pr.url)
                .children(
                  h.div.class("flex items-center justify-between gap-2").children(
                    h.span.class("inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-primary").children(
                      Icon(h, { name: "git-pull-request", size: 13, className: "shrink-0 text-secondary" }),
                      h.span.class("truncate").children(pr.title || pr.url)
                    ),
                    pr.status
                      ? Badge(h, { color: "secondary", variant: "outline", size: "sm", children: pr.status })
                      : null
                  ),
                  pr.branch
                    ? h.div.class("mt-1 font-mono text-[11px] text-tertiary").children(pr.branch)
                    : null,
                  h.a
                    .class("mt-2 inline-flex items-center gap-1 text-xs text-primary underline")
                    .attrs({
                      href: pr.url,
                      target: "_blank",
                      rel: "noopener noreferrer",
                      "data-testid": `inspector-linked-pr-link-${idx + 1}`
                    })
                    .children(Icon(h, { name: "external-link", size: 11 }), pr.url)
                )
            )
          )
      }
      return h.div
        .class("flex flex-1 items-center justify-center p-4")
        .attrs({ "data-testid": "inspector-pr-empty" })
        .children(
          EmptyMessage(h, {
            icon: "git-pull-request",
            title: "No pull request linked",
            description: adaptivePlan.supportsLocalWorkspaceQueries
              ? "Create or link a pull request from the Diffs tab or Project Workspace to review diffs, checks, and comments here."
              : "Pull requests created by this remote runtime will appear here automatically.",
            ...(adaptivePlan.supportsLocalWorkspaceQueries
              ? {
                  actions: Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    attrs: { "data-testid": "inspector-pr-open-diffs-btn" },
                    onClick: InspectorPaneMessage.AddedPanelTabKind({ kind: "diff" }),
                    children: [Icon(h, { name: "git-diff", size: 12 }), "Open Diffs & Git"]
                  })
                }
              : {})
          })
        )
    }

    const renderSideChatPanel = () =>
      SideChatPane(h, {
        key: `inspector-side-chat-${sessionId || "none"}`,
        props: {
          parentSessionId: sessionId,
          parentTitle: h.props.parentTitle ?? snapshot?.sessionId ?? "Active thread",
          sideChatId: model.sideChatId,
          title: model.sideChatTitle,
          messages: [...model.sideChatMessages],
          streaming: model.sideChatStreaming,
          promoting: model.sideChatPromoting,
          promotedConversationId: model.sideChatPromotedId,
          error: model.sideChatError
        },
        onEmit: {
          SentPrompt: ({ text }) => InspectorPaneMessage.SentSideChatPrompt({ text }),
          RequestedPromote: () => InspectorPaneMessage.RequestedPromoteSideChat(),
          RequestedOpenPromoted: ({ conversationId }) =>
            InspectorPaneMessage.ClickedOpenPromotedSideChat({ conversationId }),
          RequestedSendToMain: ({ text }) =>
            InspectorPaneMessage.ClickedInsertSideChatToMain({ text }),
          RequestedClear: () => InspectorPaneMessage.ClickedClearSideChat()
        }
      })

    const pinnedReferenceTabs = h.props.pinnedReferenceTabs ?? []
    const activePinnedRef =
      h.props.activePinnedRefId != null
        ? (pinnedReferenceTabs.find((ref) => ref.pinId === h.props.activePinnedRefId) ?? null)
        : null

    const renderPinnedReferencePanel = (ref: PinnedReferenceTab) => {
      const safeSlug = ref.pinId.replace(/[^a-zA-Z0-9._:-]+/g, "-")
      const refSources = ref.sources ?? []
      const refCanvases = ref.canvases ?? []
      const refDrafts = ref.drafts ?? []
      const body =
        ref.tab.kind === "sources"
          ? refSources.length > 0
            ? h.div
                .class("flex flex-1 min-h-0 flex-col gap-2 overflow-y-auto p-3")
                .attrs({ "data-testid": "pinned-reference-sources" })
                .children(
                  ...refSources.map((src, idx) =>
                    Card(h, { elevation: "secondary", className: "p-2.5 flex flex-col gap-1.5" })
                      .key(`pinned-src-${src.id}`)
                      .attrs({ "data-testid": `pinned-reference-source-${idx + 1}` })
                      .children(
                        h.div.class("flex items-center justify-between gap-2").children(
                          h.span.class("truncate text-xs font-medium text-primary").children(src.title),
                          Badge(h, {
                            color: "secondary",
                            variant: "outline",
                            size: "sm",
                            className: "font-mono shrink-0",
                            children: src.kind
                          })
                        ),
                        h.div.class("text-[11px] font-mono text-tertiary truncate").children(src.domain),
                        src.excerpt
                          ? h.p.class("text-xs text-secondary line-clamp-2").children(src.excerpt)
                          : null,
                        h.a
                          .class("inline-flex items-center gap-1 text-xs text-primary underline truncate")
                          .attrs({
                            href: src.url,
                            target: "_blank",
                            rel: "noopener noreferrer"
                          })
                          .children(Icon(h, { name: "external-link", size: 11 }), "Open source")
                      )
                  )
                )
            : h.div.class("flex flex-1 items-center justify-center p-4").children(
                EmptyMessage(h, {
                  icon: "bookmark",
                  title: `Pinned ${ref.tab.title}`,
                  description: ref.summary ?? `Reference pinned from ${ref.sourceThreadTitle}.`
                })
              )
          : ref.tab.kind === "canvas" && refCanvases.length > 0
            ? h.div
                .class("flex flex-1 min-h-0 flex-col gap-2 overflow-y-auto p-3")
                .attrs({ "data-testid": "pinned-reference-canvas" })
                .children(
                  ...refCanvases.map((canvas) =>
                    Card(h, { elevation: "secondary", className: "p-3 flex flex-col gap-1.5" })
                      .key(`pinned-canvas-${canvas.id}`)
                      .children(
                        h.div.class("flex items-center justify-between gap-2").children(
                          h.span.class("truncate text-xs font-medium text-primary").children(canvas.title),
                          Badge(h, {
                            color: "secondary",
                            variant: "outline",
                            size: "sm",
                            className: "font-mono shrink-0",
                            children: canvas.versionLabel ?? "Canvas"
                          })
                        ),
                        canvas.summary
                          ? h.p.class("text-xs text-secondary").children(canvas.summary)
                          : null
                      )
                  )
                )
            : ref.tab.kind === "drafts" && refDrafts.length > 0
              ? h.div
                  .class("flex flex-1 min-h-0 flex-col gap-2 overflow-y-auto p-3")
                  .attrs({ "data-testid": "pinned-reference-drafts" })
                  .children(
                    ...refDrafts.map((draft) =>
                      Card(h, { elevation: "secondary", className: "p-3 flex flex-col gap-1.5" })
                        .key(`pinned-draft-${draft.id}`)
                        .children(
                          h.div.class("flex items-center justify-between gap-2").children(
                            h.span.class("truncate text-xs font-medium text-primary").children(draft.title),
                            Badge(h, {
                              color: "secondary",
                              variant: "outline",
                              size: "sm",
                              children: draft.kind
                            })
                          ),
                          h.p.class("text-xs text-secondary whitespace-pre-wrap").children(draft.body)
                        )
                    )
                  )
              : h.div
                  .class("flex flex-1 min-h-0 flex-col gap-2 overflow-y-auto p-3")
                  .attrs({ "data-testid": "pinned-reference-body" })
                  .children(
                    Card(h, { elevation: "secondary", className: "p-3 flex flex-col gap-1.5" }).children(
                      h.div.class("flex items-center justify-between gap-2").children(
                        h.span.class("text-xs font-medium text-primary").children(ref.tab.title),
                        Badge(h, {
                          color: "secondary",
                          variant: "outline",
                          size: "sm",
                          className: "font-mono",
                          children: ref.tab.kind
                        })
                      ),
                      h.p
                        .class("text-xs text-secondary")
                        .children(ref.summary ?? `Pinned from ${ref.sourceThreadTitle}.`),
                      ref.tab.path
                        ? h.div.class("font-mono text-[11px] text-tertiary").children(ref.tab.path)
                        : null,
                      ref.previewUrl
                        ? h.a
                            .class("inline-flex items-center gap-1 text-xs text-primary underline")
                            .attrs({
                              href: ref.previewUrl,
                              target: "_blank",
                              rel: "noopener noreferrer"
                            })
                            .children(Icon(h, { name: "external-link", size: 11 }), ref.previewUrl)
                        : null
                    )
                  )

      return h.div
        .class("flex flex-1 min-h-0 flex-col overflow-hidden")
        .attrs({
          "data-testid": `pinned-reference-view-${safeSlug}`,
          "data-pinned-source-session": ref.sourceSessionId
        })
        .children(
          h.div
            .class(
              "flex items-center justify-between gap-2 border-b border-subtle bg-surface-secondary/60 px-3 py-1.5 text-[11px] text-secondary shrink-0"
            )
            .attrs({ "data-testid": "pinned-reference-banner" })
            .children(
              h.span.class("inline-flex min-w-0 items-center gap-1.5").children(
                Icon(h, { name: "pin", size: 11, className: "shrink-0 text-tertiary" }),
                h.span.class("truncate").children(`Pinned from ${ref.sourceThreadTitle}`)
              ),
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "2xs",
                attrs: {
                  "data-testid": "pinned-reference-banner-unpin",
                  "aria-label": `Unpin ${ref.tab.title} reference`
                },
                onClick: InspectorPaneMessage.UnpinnedRefTab({ pinId: ref.pinId }),
                children: [Icon(h, { name: "x", size: 10 }), "Unpin"]
              })
            ),
          body
        )
    }

    const activePanelTab = findActivePanelTab(model.panelState)
    const activeTabPinned =
      activePanelTab !== null &&
      isTabPinnedReference(pinnedReferenceTabs, sessionId.trim() || "session", activePanelTab.id)
    const activePanelKind =
      activePinnedRef?.tab.kind ??
      activePanelTab?.kind ??
      (adaptivePlan.mode === "knowledge"
        ? "sources"
        : adaptivePlan.mode === "remote"
          ? "remote-session"
          : legacyInspectorTabToRightPanelTab(activeTab).kind)
    const activePanelBody =
      activePinnedRef !== null
        ? renderPinnedReferencePanel(activePinnedRef)
        : (() => {
            switch (activePanelKind) {
              case "diff":
                return renderDiffsPanel()
              case "files":
                return renderFilesPanel()
              case "file":
                return renderFileTabPanel(activePanelTab?.path ?? model.selectedFile ?? "")
              case "preview":
                return renderPreviewPanel()
              case "terminal":
                return renderTerminalPanel()
              case "remote-session":
                return renderRemoteSessionPanel()
              case "artifacts":
                return renderArtifactsPanel()
              case "sources":
                return renderSourcesPanel()
              case "canvas":
                return renderCanvasPanel()
              case "drafts":
                return renderDraftsPanel()
              case "pull-request":
                return renderPullRequestPanel()
              case "side-chat":
                return renderSideChatPanel()
              case "activity":
                return renderActivityPanel()
            }
          })()

    const panelWidthStyle = model.panelState.maximized
      ? { width: "min(72vw, 920px)" }
      : { width: `${model.panelState.widthPx}px` }

    return h.aside
      .class("oa-inspector relative flex flex-col min-h-0 min-w-0")
      .style(panelWidthStyle)
      .attrs({
        "aria-label": "Workspace inspector",
        "data-workspace-landmark": "right-panel",
        "data-maximized": model.panelState.maximized ? "true" : undefined,
        "data-active-tab-kind": activePanelKind,
        "data-workbench-mode": adaptivePlan.mode,
        tabindex: "-1",
        "data-testid": "inspector-pane"
      })
      .children(
        h.div
          .class("oa-rp-resize-handle")
          .attrs({
            role: "separator",
            "aria-orientation": "vertical",
            "aria-label": "Resize right panel",
            "data-testid": "right-panel-resize-handle"
          })
          .onMount(
            AttachRightPanelResize({ currentWidth: model.panelState.widthPx }).pipe(
              Mount.map((widthPx) => InspectorPaneMessage.ResizedPanelWidth({ widthPx }))
            )
          ),
        RightPanelTabs(h, {
          key: `rp-tabs-${sessionId || "default"}-${adaptivePlan.mode}`,
          props: {
            tabs: [...model.panelState.tabs],
            activeTabId: model.panelState.activeTabId,
            canReopenClosed: model.panelState.closedTabs.length > 0,
            maximized: model.panelState.maximized,
            allowedAddKinds: [...adaptivePlan.addableKinds],
            pinnedReferenceTabs: [...pinnedReferenceTabs],
            activePinnedRefId: activePinnedRef?.pinId ?? null,
            activeTabPinned
          },
          onEmit: {
            SelectedTab: ({ tabId }) => InspectorPaneMessage.SelectedPanelTabId({ tabId }),
            ClosedTab: ({ tabId }) => InspectorPaneMessage.ClosedPanelTabId({ tabId }),
            ReorderedTabs: ({ fromIndex, toIndex }) =>
              InspectorPaneMessage.ReorderedPanelTabs({ fromIndex, toIndex }),
            AddedTab: ({ kind }) => InspectorPaneMessage.AddedPanelTabKind({ kind }),
            ReopenedClosedTab: () => InspectorPaneMessage.ReopenedClosedPanelTab(),
            ToggledPinActiveTab: () => InspectorPaneMessage.ClickedTogglePinActiveTab(),
            SelectedPinnedReferenceTab: ({ pinId }) =>
              InspectorPaneMessage.SelectedPinnedRefTab({ pinId }),
            UnpinnedReferenceTab: ({ pinId }) =>
              InspectorPaneMessage.UnpinnedRefTab({ pinId }),
            ToggledMaximize: () => InspectorPaneMessage.ToggledPanelMaximize(),
            ClosedPanel: () => InspectorPaneMessage.ClickedClose()
          }
        }),
        h.div.class("flex flex-1 min-h-0 flex-col overflow-hidden").children(activePanelBody)
      )
  }
})
