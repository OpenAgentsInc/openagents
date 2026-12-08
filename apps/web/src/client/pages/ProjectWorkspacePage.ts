import { Command, Component } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  CANONICAL_AGENT_Q_MODEL_ID,
  isCanonicalAgentQModelId
} from "@openagentsinc/shared/agent-q-routing.ts"
import { MANAGED_PROVIDER_ACCOUNT_ID, providerDisplayName } from "@openagentsinc/shared/provider-accounts.ts"
import type { ProjectLibraryItem, ProjectThreadSummary } from "@openagentsinc/shared/teams-projects.ts"
import type { ChatMessage } from "@openagentsinc/shared/wire.ts"
import { ErrorBanner, OfflineOutboxIndicator, renderTodosPanel, renderTranscript } from "@openagentsinc/ui/ai"
import { buildComposerModelOptions } from "@openagentsinc/ui/composer"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Button,
  Dialog,
  EmptyMessage,
  Input,
  LoadingIndicator,
  MarkdownView,
  Switch,
  Textarea
} from "@openagentsinc/ui/primitives"
import {
  ProjectPaneHeader,
  ProjectThreadsPanel
} from "@openagentsinc/ui/workbench"
import {
  DeleteRoutineCommand,
  FocusComposerCommand,
  PatchProjectThreadCommand,
  PrefillComposerCommand,
  RunRoutineNowCommand,
  SendCoordinatorMessageCommand,
  SpawnProjectThreadCommand,
  SteerCommand,
  StopCommand,
  ToggleRoutineCommand,
  UpdateProjectMemoryCommand,
  UpsertRoutineCommand
} from "../commands/SessionCommands.ts"
import {
  ProjectInteractionsQuery,
  ResolveProjectInteractionCommand
} from "../queries/InteractionQueries.ts"
import { ProviderAccountsQuery } from "../queries/ProviderAccountQueries.ts"
import { SessionStream } from "../queries/SessionStream.ts"
import {
  classifyWorkspaceQueryFailure,
  DesktopHostsQuery,
  ProjectWorkspaceQuery
} from "../queries/WorkspaceQueries.ts"
import { ApprovalCard } from "../components/ApprovalCard.ts"
import { ScopedConnectorsHost } from "../components/ScopedConnectorsHost.ts"
import { ProjectArtifactSurfaceModal } from "../components/ProjectArtifactSurfaceModal.ts"
import { ProjectKnowledgeSearchHost } from "../components/ProjectKnowledgeSearchHost.ts"
import { ProjectSettingsModal } from "../components/ProjectSettingsModal.ts"
import { ProjectThreadDetail } from "../components/ProjectThreadDetail.ts"
import { applyOutboxTriageOverlay, getDefaultOfflineOutbox } from "../services/OfflineOutbox.ts"
import {
  buildFirstRunSuggestions,
  fromRuntimeMode,
  ProjectWorkspacePageEmit,
  ProjectWorkspacePageMessage,
  ProjectWorkspacePageModel,
  ProjectWorkspacePageProps,
  projectOutboxSubscription,
  safeProjectIcon,
  toRuntimeMode
} from "./projectWorkspaceSchemas.ts"

export {
  ProjectWorkspacePageEmit,
  ProjectWorkspacePageMessage,
  ProjectWorkspacePageModel,
  ProjectWorkspacePageProps
} from "./projectWorkspaceSchemas.ts"

const LEGACY_SENT_TO_THREAD_RE =
  /↳\s*Sent to thread \*\*([^*]+)\*\*(?:\s*\(`([^`]+)`\))?\.?/g

/**
 * Turns legacy plain-text `↳ Sent to thread **Title** (\`branch\`).` replies into
 * clickable markdown links to the matching thread so old transcripts are 1-click navigable.
 */
const linkifyLegacyThreadMentions = (
  text: string,
  threads: ReadonlyArray<ProjectThreadSummary>
): string => {
  if (!text.includes("Sent to thread") || threads.length === 0) return text
  return text.replace(LEGACY_SENT_TO_THREAD_RE, (full, rawTitle: string, rawBranch?: string) => {
    const titleLower = rawTitle.trim().toLowerCase()
    const branchLower = (rawBranch ?? "").trim().toLowerCase()
    const match = threads.find(
      (t) =>
        t.title.trim().toLowerCase() === titleLower ||
        (branchLower.length > 0 && t.branchName.trim().toLowerCase() === branchLower)
    )
    if (!match) return full
    return `↗ [${match.title}](/chat/${encodeURIComponent(match.conversationId)})`
  })
}

const ProjectFlushOutboxCommand = Command.make(
  "openagents/ProjectFlushOutbox",
  { mode: "switch" },
  () =>
    Effect.promise(async () => {
      await getDefaultOfflineOutbox().flush({ forceRetry: true })
      return Component.noop
    })
)

const ProjectRetryOutboxItemCommand = Command.make(
  "openagents/ProjectRetryOutboxItem",
  { args: { id: Schema.String }, mode: "queue" },
  ({ id }) =>
    Effect.promise(async () => {
      await getDefaultOfflineOutbox().retryEntry(id)
      return Component.noop
    })
)

const ProjectDiscardOutboxItemCommand = Command.make(
  "openagents/ProjectDiscardOutboxItem",
  { args: { id: Schema.String }, mode: "queue" },
  ({ id }) =>
    Effect.promise(async () => {
      await getDefaultOfflineOutbox().discardEntry(id)
      return Component.noop
    })
)

export const ProjectWorkspacePage = Html.component({
  name: "ProjectWorkspacePage",
  props: ProjectWorkspacePageProps,
  model: ProjectWorkspacePageModel,
  message: ProjectWorkspacePageMessage,
  events: ProjectWorkspacePageEmit,
  queries: {
    workspace: {
      query: ProjectWorkspaceQuery,
      args: ({ model, props }) => ({
        projectId: props.projectId,
        refresh: model.refreshNonce
      })
    },
    coordinatorSession: {
      query: SessionStream,
      dropPrevious: true,
      args: ({ props }) => ({
        sessionId: `coord_${props.projectId}`
      })
    },
    providerAccounts: {
      query: ProviderAccountsQuery,
      args: ({ model }) => ({ refresh: model.refreshNonce })
    },
    desktopHosts: {
      query: DesktopHostsQuery,
      args: ({ model }) => ({ refresh: model.refreshNonce })
    },
    interactions: {
      query: ProjectInteractionsQuery,
      args: ({ model, props }) => ({
        projectId: props.projectId,
        refresh: model.refreshNonce
      })
    }
  }
}).make({
  subscriptions: () => [projectOutboxSubscription],
  init: ($) => ({
    refreshNonce: 0,
    overviewTab: "threads" as const,
    overviewExpanded: false,
    selectedThreadId: $.props.initialSelectedThreadId ?? null,
    selectedArtifactId:
      $.props.initialArtifactId ??
      (() => {
        if (typeof window === "undefined" || !window.location?.search) return null
        try {
          const raw = new URLSearchParams(window.location.search).get("artifact")?.trim() ?? ""
          return raw.length > 0 ? raw : null
        } catch {
          return null
        }
      })(),
    threadSearchOpen: false,
    threadSearchQuery: "",
    executionTarget: "cloud" as const,
    coordinatorModel: null,
    coordinatorProviderAccountId: null,
    coordinatorHarness: null,
    coordinatorEffort: null,
    coordinatorRuntimeMode: null,
    pendingCoordinatorPrompt: null,
    pendingCoordinatorSteers: [],
    sendingCoordinator: false,
    error: null,
    dismissedStreamError: null,
    dismissedWorkerError: null,
    newThreadOpen: false,
    newThreadTitle: "",
    newThreadPrompt: "",
    newRoutineOpen: false,
    newRoutineName: "",
    newRoutineSchedule: "Every weekday at 9am",
    newRoutinePrompt: "",
    editingMemory: false,
    memoryDraft: "",
    savingMemory: false,
    outboxOnline: getDefaultOfflineOutbox().getSnapshot().online,
    outboxSyncing: getDefaultOfflineOutbox().getSnapshot().syncing,
    outboxItems: [...getDefaultOfflineOutbox().getSnapshot().summaries]
  }),

  update: {
    SubmittedCoordinatorPrompt: (
      $,
      {
        prompt,
        attachments,
        providerAccountId,
        harness,
        effort,
        runtimeMode,
        messageCount,
        coordinatorConversationId,
        activeTurn,
        running
      }
    ) => {
      const text = prompt.trim()
      const atts = attachments ?? []
      if (text.length === 0 && atts.length === 0) return $.model
      if ($.model.sendingCoordinator) return $.model
      const nextEffort = effort
      const nextRuntimeMode = runtimeMode
      const coordMode = fromRuntimeMode(nextRuntimeMode)
      const coordGated = coordMode === "ask"
      const effectiveProviderAccountId =
        providerAccountId ?? $.model.coordinatorProviderAccountId ?? undefined
      const effectiveHarness = harness ?? $.model.coordinatorHarness ?? undefined

      if (running && atts.length === 0) {
        return $.evolve({
          sendingCoordinator: true,
          error: null,
          pendingCoordinatorSteers: [
            ...$.model.pendingCoordinatorSteers,
            {
              sessionId: coordinatorConversationId,
              text,
              minCount: messageCount + 1
            }
          ]
        }).run(
          Command.map(
            SteerCommand.make({
              sessionId: coordinatorConversationId,
              steer: text,
              turn: activeTurn > 0 ? activeTurn : 1
            }),
            (result) =>
              ProjectWorkspacePageMessage.SettledCoordinatorMessage({
                result:
                  result._tag === "Ok"
                    ? {
                        _tag: "Handled" as const,
                        response: {
                          action: "replied_coordinator" as const,
                          summary: "",
                          coordinatorConversationId,
                          spawnedThreadIds: [],
                          routedThreadId: null,
                          routineId: null,
                          mergedPrIds: []
                        }
                      }
                    : { _tag: "Failed" as const, message: result.message }
              })
          )
        )
      }

      return $.evolve({
        sendingCoordinator: true,
        error: null,
        coordinatorModel: CANONICAL_AGENT_Q_MODEL_ID,
        ...(effectiveProviderAccountId !== undefined
          ? { coordinatorProviderAccountId: effectiveProviderAccountId }
          : {}),
        ...(effectiveHarness !== undefined ? { coordinatorHarness: effectiveHarness } : {}),
        coordinatorEffort: nextEffort,
        coordinatorRuntimeMode: nextRuntimeMode,
        pendingCoordinatorPrompt: {
          sessionId: coordinatorConversationId,
          text,
          ...(atts.length > 0 ? { attachments: [...atts] } : {}),
          minCount: messageCount + 1
        }
      }).run(
        Command.map(
          SendCoordinatorMessageCommand.make({
            projectId: $.props.projectId,
            text,
            ...(atts.length > 0 ? { attachments: [...atts] } : {}),
            model: CANONICAL_AGENT_Q_MODEL_ID,
            effort: nextEffort,
            ...(effectiveProviderAccountId !== undefined
              ? { providerAccountId: effectiveProviderAccountId }
              : {}),
            ...(effectiveHarness !== undefined ? { harness: effectiveHarness } : {}),
            gated: coordGated,
            mode: coordMode
          }),
          (result) => ProjectWorkspacePageMessage.SettledCoordinatorMessage({ result })
        )
      )
    },

    PickedSuggestion: ($, { prompt, messageCount, coordinatorConversationId }) => {
      const text = prompt.trim()
      if (text.length === 0 || $.model.sendingCoordinator) return $.model
      const coordEffort = $.model.coordinatorEffort ?? "low"
      const coordRuntimeMode =
        $.model.coordinatorRuntimeMode ??
        toRuntimeMode($.props.executionMode, Boolean($.props.gated))
      const coordMode = fromRuntimeMode(coordRuntimeMode)
      return $.evolve({
        sendingCoordinator: true,
        error: null,
        pendingCoordinatorPrompt: {
          sessionId: coordinatorConversationId,
          text,
          minCount: messageCount + 1
        }
      }).run(
        Command.map(
          SendCoordinatorMessageCommand.make({
            projectId: $.props.projectId,
            text,
            model: CANONICAL_AGENT_Q_MODEL_ID,
            effort: coordEffort,
            ...($.model.coordinatorProviderAccountId
              ? { providerAccountId: $.model.coordinatorProviderAccountId }
              : {}),
            ...($.model.coordinatorHarness ? { harness: $.model.coordinatorHarness } : {}),
            gated: coordMode === "ask",
            mode: coordMode
          }),
          (result) => ProjectWorkspacePageMessage.SettledCoordinatorMessage({ result })
        )
      )
    },

    EditedCoordinatorPrompt: ($, { text }) =>
      $.run(
        Command.map(PrefillComposerCommand.make({ text }), () => Component.noop),
        Command.map(FocusComposerCommand.make({}), () => Component.noop)
      ),

    PickedCoordinatorModel: ($, { providerAccountId, harness }) =>
      $.evolve({
        coordinatorModel: CANONICAL_AGENT_Q_MODEL_ID,
        ...(providerAccountId !== undefined
          ? { coordinatorProviderAccountId: providerAccountId }
          : {}),
        ...(harness !== undefined ? { coordinatorHarness: harness } : {})
      }),

    PickedCoordinatorEffort: ($, { effort }) => $.evolve({ coordinatorEffort: effort }),

    PickedCoordinatorRuntimeMode: ($, { mode }) => $.evolve({ coordinatorRuntimeMode: mode }),

    ClickedStopCoordinator: ($, { coordinatorConversationId }) =>
      $.evolve({ sendingCoordinator: false }).run(
        Command.map(StopCommand.make({ sessionId: coordinatorConversationId }), (result) =>
          ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      ),

    SettledCoordinatorMessage: ($, { result }) => {
      if (result._tag === "Failed") {
        return $.evolve({
          sendingCoordinator: false,
          pendingCoordinatorPrompt: null,
          pendingCoordinatorSteers: [],
          error: result.message
        })
      }
      return $.evolve({
        sendingCoordinator: false,
        pendingCoordinatorSteers: [],
        refreshNonce: $.model.refreshNonce + 1,
        error: null
      })
    },

    SelectedOverviewTab: ($, { tab }) =>
      $.evolve({
        overviewTab: tab,
        selectedThreadId: tab === "threads" ? $.model.selectedThreadId : null
      }),

    ToggledOverviewExpanded: ($) =>
      $.evolve({ overviewExpanded: !$.model.overviewExpanded }),

    ClickedCloseOverview: ($) => $.emit(ProjectWorkspacePageEmit.RequestedCloseOverview()),

    ToggledThreadSearch: ($) =>
      $.evolve({
        threadSearchOpen: !$.model.threadSearchOpen,
        ...($.model.threadSearchOpen ? { threadSearchQuery: "" } : {})
      }),

    UpdatedThreadSearch: ($, { value }) => $.evolve({ threadSearchQuery: value }),

    SelectedThread: ($, { conversationId }) => {
      const next = $.evolve({
        overviewTab: "threads" as const,
        selectedThreadId: conversationId
      }).run(
        Command.map(
          PatchProjectThreadCommand.make({
            projectId: $.props.projectId,
            threadId: conversationId,
            unread: false
          }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      )
      return !$.props.overviewOpen
        ? next.emit(ProjectWorkspacePageEmit.RequestedOpenOverview())
        : next
    },

    ClearedSelectedThread: ($) => $.evolve({ selectedThreadId: null }),

    RequestedOpenSession: ($, { conversationId }) =>
      $.emit(ProjectWorkspacePageEmit.RequestedOpenSession({ conversationId })),

    RequestedOpenSettings: ($) => $.emit(ProjectWorkspacePageEmit.RequestedOpenSettings()),

    ClosedSettings: ($) => $.emit(ProjectWorkspacePageEmit.RequestedCloseSettings()),

    RefreshedWorkspace: ($) =>
      $.evolve({ refreshNonce: $.model.refreshNonce + 1 }).emit(
        ProjectWorkspacePageEmit.ChangedProjects()
      ),

    DeletedProject: ($) => $.emit(ProjectWorkspacePageEmit.DeletedProject()),

    ToggledNewThreadForm: ($) =>
      $.evolve({
        newThreadOpen: !$.model.newThreadOpen,
        error: null
      }),

    UpdatedNewThreadTitle: ($, { value }) => $.evolve({ newThreadTitle: value }),

    UpdatedNewThreadPrompt: ($, { value }) => $.evolve({ newThreadPrompt: value }),

    SubmittedNewThread: ($) => {
      const title = $.model.newThreadTitle.trim()
      const prompt = $.model.newThreadPrompt.trim()
      if (title.length === 0 || prompt.length === 0) {
        return $.evolve({ error: "Enter both a thread title and initial prompt." })
      }
      return $.evolve({
        newThreadOpen: false,
        newThreadTitle: "",
        newThreadPrompt: "",
        error: null
      }).run(
        Command.map(
          SpawnProjectThreadCommand.make({
            projectId: $.props.projectId,
            title,
            prompt,
            executionTarget: $.model.executionTarget
          }),
          (result) => ProjectWorkspacePageMessage.SettledSpawnThread({ result })
        )
      )
    },

    SettledSpawnThread: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ error: result.message })
        : $.evolve({
            overviewTab: "threads" as const,
            selectedThreadId: result.thread.conversationId,
            refreshNonce: $.model.refreshNonce + 1,
            error: null
          }),

    OpenedArtifact: ($, { itemId }) => $.evolve({ selectedArtifactId: itemId }),

    ClosedArtifact: ($) => $.evolve({ selectedArtifactId: null }),

    ClickedFeedInteractionReply: ($, { interactionId }) =>
      $.evolve({ error: null }).run(
        Command.map(
          ResolveProjectInteractionCommand.make({
            projectId: $.props.projectId,
            interactionId,
            injectIntoSession: true
          }),
          (result) => ProjectWorkspacePageMessage.SettledInteractionMutation({ result })
        )
      ),

    ClickedResolveInteractionChoice: ($, { choiceId, interactionId }) =>
      $.evolve({ error: null }).run(
        Command.map(
          ResolveProjectInteractionCommand.make({
            projectId: $.props.projectId,
            interactionId,
            choiceId,
            injectIntoSession: true
          }),
          (result) => ProjectWorkspacePageMessage.SettledInteractionMutation({ result })
        )
      ),

    SettledInteractionMutation: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ error: result.message })
        : $.evolve({ error: null, refreshNonce: $.model.refreshNonce + 1 }),

    StartedEditMemory: ($, { initial }) =>
      $.evolve({ editingMemory: true, memoryDraft: initial, error: null }),

    CancelledEditMemory: ($) => $.evolve({ editingMemory: false, error: null }),

    UpdatedMemoryDraft: ($, { value }) => $.evolve({ memoryDraft: value }),

    SavedMemoryDraft: ($) =>
      $.evolve({ savingMemory: true, error: null }).run(
        Command.map(
          UpdateProjectMemoryCommand.make({
            projectId: $.props.projectId,
            mode: "replace",
            text: $.model.memoryDraft
          }),
          (result) => ProjectWorkspacePageMessage.SettledMemorySave({ result })
        )
      ),

    SettledMemorySave: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ savingMemory: false, error: result.message })
        : $.evolve({
            savingMemory: false,
            editingMemory: false,
            refreshNonce: $.model.refreshNonce + 1,
            error: null
          }),

    ToggledNewRoutineForm: ($) =>
      $.evolve({ newRoutineOpen: !$.model.newRoutineOpen, error: null }),

    UpdatedNewRoutineName: ($, { value }) => $.evolve({ newRoutineName: value }),

    UpdatedNewRoutineSchedule: ($, { value }) => $.evolve({ newRoutineSchedule: value }),

    UpdatedNewRoutinePrompt: ($, { value }) => $.evolve({ newRoutinePrompt: value }),

    SubmittedNewRoutine: ($) => {
      const name = $.model.newRoutineName.trim()
      const prompt = $.model.newRoutinePrompt.trim()
      if (name.length === 0 || prompt.length === 0) {
        return $.evolve({ error: "Enter a name and prompt for the scheduled task." })
      }
      return $.evolve({
        newRoutineOpen: false,
        newRoutineName: "",
        newRoutinePrompt: "",
        error: null
      }).run(
        Command.map(
          UpsertRoutineCommand.make({
            projectId: $.props.projectId,
            name,
            scheduleLabel: $.model.newRoutineSchedule.trim() || "Daily",
            prompt,
            enabled: true
          }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      )
    },

    ClickedToggleRoutine: ($, { routineId, enabled }) =>
      $.run(
        Command.map(
          ToggleRoutineCommand.make({
            projectId: $.props.projectId,
            routineId,
            enabled
          }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      ),

    ClickedRunRoutine: ($, { routineId }) =>
      $.run(
        Command.map(
          RunRoutineNowCommand.make({
            projectId: $.props.projectId,
            routineId
          }),
          (result) => ProjectWorkspacePageMessage.SettledSpawnThread({ result })
        )
      ),

    ClickedDeleteRoutine: ($, { routineId }) =>
      $.run(
        Command.map(
          DeleteRoutineCommand.make({
            projectId: $.props.projectId,
            routineId
          }),
          (result) => ProjectWorkspacePageMessage.SettledMutation({ result })
        )
      ),

    SettledMutation: ($, { result }) =>
      result._tag === "Failed"
        ? $.evolve({ error: result.message })
        : $.evolve({ refreshNonce: $.model.refreshNonce + 1, error: null }),

    DismissedError: ($) => $.evolve({ error: null }),
    DismissedStreamError: ($, { error }) => $.evolve({ dismissedStreamError: error }),
    DismissedWorkerError: ($, { error }) => $.evolve({ dismissedWorkerError: error }),
    ClickedDictation: ($) => $.emit(ProjectWorkspacePageEmit.RequestedToggleDictation()),
    ClickedLiveVoice: ($) => $.emit(ProjectWorkspacePageEmit.RequestedToggleLiveVoice()),
    ClickedStopVoice: ($) => $.emit(ProjectWorkspacePageEmit.RequestedStopVoice()),
    ClickedSpeakMessage: ($, { messageId, text }) =>
      $.emit(ProjectWorkspacePageEmit.RequestedToggleSpeakMessage({ messageId, text })),
    ClickedSignIn: ($) => $.emit(ProjectWorkspacePageEmit.RequestedSignIn()),
    ClickedRetryCloud: ($) =>
      $.evolve({ refreshNonce: $.model.refreshNonce + 1, error: null }).emit(
        ProjectWorkspacePageEmit.RequestedRetry()
      ),
    OutboxUpdated: ($, { online, syncing, items }) =>
      $.evolve({ outboxOnline: online, outboxSyncing: syncing, outboxItems: items }),
    ClickedSyncOutbox: ($) => $.run(ProjectFlushOutboxCommand.make()),
    ClickedRetryOutboxItem: ($, { id }) => $.run(ProjectRetryOutboxItemCommand.make({ id })),
    ClickedDiscardOutboxItem: ($, { id }) => $.run(ProjectDiscardOutboxItemCommand.make({ id }))
  },

  view: (h, model) => {
    const props = h.props
    const wsRes = h.queries.workspace
    const coordRes = h.queries.coordinatorSession
    const workspace = AsyncResult.isSuccess(wsRes) ? wsRes.value.workspace : null

    if (AsyncResult.isInitial(wsRes)) {
      return h.div
        .attrs({ "data-testid": "project-workspace-loading" })
        .class("flex flex-1 items-center justify-center")
        .children(LoadingIndicator(h, { size: 18, label: "Loading project" }))
    }

    if (AsyncResult.isFailure(wsRes) || workspace === null) {
      const failure = AsyncResult.isFailure(wsRes)
        ? classifyWorkspaceQueryFailure(wsRes.cause)
        : null
      const title =
        failure?.kind === "unauthenticated"
          ? "Log in to open this project"
          : failure?.kind === "offline"
            ? "Could not reach OpenAgents"
            : "Project not found"
      return h.div
        .attrs({ "data-testid": "project-workspace-error" })
        .class("flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center")
        .children(
          EmptyMessage(h, { title }),
          failure?.kind === "unauthenticated"
            ? Button(h, {
                color: "primary",
                variant: "solid",
                size: "sm",
                onClick: ProjectWorkspacePageMessage.ClickedSignIn(),
                children: "Log in"
              })
            : Button(h, {
                color: "secondary",
                variant: "outline",
                size: "sm",
                onClick: ProjectWorkspacePageMessage.ClickedRetryCloud(),
                children: "Retry"
              })
        )
    }

    const project = workspace.project
    const coordSessionId = workspace.coordinatorConversationId
    const coordSnapshot = AsyncResult.isSuccess(coordRes) ? coordRes.value : null
    const coordStreamError = AsyncResult.isFailure(coordRes) ? String(coordRes.cause) : null
    const coordBaseMessages = coordSnapshot?.messages ?? []
    const coordRunning =
      coordSnapshot?.status === "running" ||
      coordSnapshot?.status === "waiting_approval" ||
      model.sendingCoordinator

    const pendingPrompt =
      model.pendingCoordinatorPrompt !== null &&
      model.pendingCoordinatorPrompt.sessionId === coordSessionId &&
      coordBaseMessages.length < model.pendingCoordinatorPrompt.minCount
        ? model.pendingCoordinatorPrompt
        : null

    const effectiveThreads =
      model.outboxItems.length > 0
        ? applyOutboxTriageOverlay(
            workspace.threads,
            getDefaultOfflineOutbox().getSnapshot().entries
          )
        : workspace.threads

    const coordDisplayMessages: Array<ChatMessage> = coordBaseMessages.map((m) =>
      m.role === "assistant" && m.text.includes("Sent to thread")
        ? { ...m, text: linkifyLegacyThreadMentions(m.text, effectiveThreads) }
        : m
    )
    if (pendingPrompt !== null) {
      const nextTurn = (coordSnapshot?.activeTurn ?? 0) + 1
      coordDisplayMessages.push(
        {
          id: `pending-user-${coordSessionId}`,
          role: "user",
          turn: nextTurn,
          text: pendingPrompt.text,
          thinking: "",
          streaming: false,
          ending: null,
          tools: [],
          ...(pendingPrompt.attachments && pendingPrompt.attachments.length > 0
            ? { attachments: pendingPrompt.attachments }
            : {})
        },
        {
          id: `pending-assistant-${coordSessionId}`,
          role: "assistant",
          turn: nextTurn,
          text: "",
          thinking: "",
          streaming: true,
          ending: null,
          tools: []
        }
      )
    }

    const resolvedProviderAccounts =
      props.providerAccounts ??
      (AsyncResult.isSuccess(h.queries.providerAccounts) &&
      Array.isArray(h.queries.providerAccounts.value?.accounts)
        ? h.queries.providerAccounts.value.accounts
        : [])
    const resolvedDesktopHosts =
      props.desktopHosts ??
      (AsyncResult.isSuccess(h.queries.desktopHosts) &&
      Array.isArray(h.queries.desktopHosts.value?.hosts)
        ? h.queries.desktopHosts.value.hosts.map((dh) => ({
            id: dh.id,
            label: dh.label || dh.hostname || dh.id.slice(0, 12),
            ...(dh.platform !== undefined ? { platform: dh.platform } : {}),
            online: dh.online
          }))
        : [])

    const effectiveCoordProviderAccountId =
      model.coordinatorProviderAccountId ?? project.coordinatorProviderAccountId ?? null
    const effectiveCoordModel =
      model.coordinatorModel ?? project.coordinatorModel ?? project.defaultModel ?? props.defaultModel
    const effectiveCoordEffort = model.coordinatorEffort ?? project.coordinatorEffort ?? "low"
    const effectiveCoordProviderLabel = (() => {
      if (coordSnapshot?.providerLabel && coordSnapshot.providerLabel.trim().length > 0) {
        return coordSnapshot.providerLabel
      }
      if (
        effectiveCoordProviderAccountId &&
        effectiveCoordProviderAccountId !== MANAGED_PROVIDER_ACCOUNT_ID
      ) {
        const matched = resolvedProviderAccounts.find(
          (a) => a.providerAccountId === effectiveCoordProviderAccountId
        )
        if (matched) return matched.label || providerDisplayName(matched.provider)
      }
      return undefined
    })()
    const effectiveCoordRuntimeMode =
      model.coordinatorRuntimeMode ??
      toRuntimeMode(props.executionMode, Boolean(props.gated))
    const projectEnv = project.defaultEnvironmentId
      ? (props.environments.find((e) => e.id === project.defaultEnvironmentId) ?? null)
      : null
    const coordEnvLabel = projectEnv?.name ?? (project.repos.length > 0 ? project.name : "Cloud")
    const coordBranchLabel =
      project.repos.length === 1
        ? project.repos[0]!.ref || "main"
        : project.repos.length > 1
          ? `${project.repos.length} repos`
          : undefined

    const coordOutboxItems = model.outboxItems.filter(
      (item) => item.sessionId === coordSessionId
    )
    const projectInteractions = AsyncResult.isSuccess(h.queries.interactions)
      ? h.queries.interactions.value.interactions
      : []
    const activeAskCount = projectInteractions.filter(
      (ixn) =>
        ixn.state === "open" ||
        ixn.state === "viewed" ||
        ixn.state === "draft" ||
        ixn.hasPendingExternalReply
    ).length
    const waitingCount =
      effectiveThreads.filter(
        (t) => t.triageState === "waiting_on_user" || t.triageState === "ready_for_review"
      ).length + activeAskCount
    const selectedThread = model.selectedThreadId
      ? (effectiveThreads.find((t) => t.conversationId === model.selectedThreadId) ?? null)
      : null
    const selectedArtifact: ProjectLibraryItem | null = model.selectedArtifactId
      ? (workspace.libraryItems.find((i) => i.id === model.selectedArtifactId) ?? null)
      : null
    const hasRepos = project.repos.length > 0 || project.githubRepo.trim().length > 0
    const defaultRepoSlug = project.repos[0]?.slug ?? project.githubRepo ?? ""
    const suggestions = buildFirstRunSuggestions(workspace)
    const isMobile = props.isMobile === true
    const showChatPane = !props.overviewOpen || (!model.overviewExpanded && !isMobile)
    const contextDoc = (project.memoryDoc ?? "").trim() || (project.instructions ?? "").trim()

    return h.div
      .attrs({ "data-testid": "project-workspace-page" })
      .class("flex min-h-0 flex-1 overflow-hidden")
      .children(
        // New Thread Dialog (triggered from `+` in right pane top bar)
        Dialog(h, {
          key: `new-thread-dialog-${project.id}`,
          open: model.newThreadOpen,
          title: "New thread",
          size: "sm",
          testId: "new-thread-sheet",
          onClose: ProjectWorkspacePageMessage.ToggledNewThreadForm(),
          children: h.div.class("flex flex-col gap-3 p-4").children(
            Input(h, {
              value: model.newThreadTitle,
              placeholder: "Title",
              size: "sm",
              ariaLabel: "Thread title",
              testId: "new-thread-title-input",
              onInput: (value) => ProjectWorkspacePageMessage.UpdatedNewThreadTitle({ value })
            }),
            Textarea(h, {
              value: model.newThreadPrompt,
              placeholder: "What should this thread work on?",
              rows: 4,
              size: "sm",
              attrs: {
                "aria-label": "Thread prompt",
                "data-testid": "new-thread-prompt-input"
              },
              onInput: (value) => ProjectWorkspacePageMessage.UpdatedNewThreadPrompt({ value })
            }),
            h.div.class("flex justify-end gap-1.5").children(
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "sm",
                onClick: ProjectWorkspacePageMessage.ToggledNewThreadForm(),
                children: "Cancel"
              }),
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "sm",
                disabled:
                  model.newThreadTitle.trim().length === 0 ||
                  model.newThreadPrompt.trim().length === 0,
                attrs: { "data-testid": "new-thread-submit-btn" },
                onClick: ProjectWorkspacePageMessage.SubmittedNewThread(),
                children: "Start"
              })
            )
          )
        }),

        // Artifact / live MCP App decision surface dialog
        selectedArtifact !== null
          ? ProjectArtifactSurfaceModal(h, {
              key: `artifact-surface-modal-${selectedArtifact.id}`,
              props: {
                projectId: project.id,
                artifact: selectedArtifact,
                ...(workspace.coordinatorConversationId
                  ? { coordinatorConversationId: workspace.coordinatorConversationId }
                  : {})
              },
              onEmit: {
                Closed: () => ProjectWorkspacePageMessage.ClosedArtifact(),
                MutatedSurface: () => ProjectWorkspacePageMessage.RefreshedWorkspace()
              }
            })
          : null,

        // LEFT PANE: Persistent Project Chat
        showChatPane
          ? h.section
              .attrs({
                "data-testid": "project-coordinator-pane",
                "data-slot": "chat-main",
                "data-empty": String(coordDisplayMessages.length === 0)
              })
              .class("relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden")
              .children(
                project.paused === true
                  ? h.div
                      .class("relative z-20 mx-auto w-full max-w-3xl shrink-0 px-3.5 pt-3 sm:px-6")
                      .children(
                        Alert(h, {
                          color: "warning",
                          variant: "soft",
                          title: "Project paused",
                          description: "Scheduled tasks are paused. Resume in Project Settings."
                        })
                      )
                  : null,

                model.error !== null ||
                (coordStreamError !== null && coordStreamError !== model.dismissedStreamError) ||
                (coordSnapshot?.lastError && coordSnapshot.lastError !== model.dismissedWorkerError)
                  ? h.div
                      .class(
                        "relative z-20 mx-auto flex w-full max-w-3xl shrink-0 flex-col gap-2 px-3.5 pt-3 sm:px-6"
                      )
                      .children(
                        model.error !== null
                          ? ErrorBanner(h, {
                              key: `coord-err-${coordSessionId}-${model.error.slice(0, 32)}`,
                              props: {
                                rawError: model.error,
                                source: "composer",
                                sessionId: coordSessionId,
                                testId: "coordinator-error"
                              },
                              onEmit: {
                                Dismissed: () => ProjectWorkspacePageMessage.DismissedError()
                              }
                            })
                          : null,
                        coordStreamError !== null && coordStreamError !== model.dismissedStreamError
                          ? ErrorBanner(h, {
                              key: `coord-stream-err-${coordSessionId}-${coordStreamError.slice(0, 32)}`,
                              props: {
                                rawError: coordStreamError,
                                source: "stream",
                                sessionId: coordSessionId,
                                testId: "stream-error"
                              },
                              onEmit: {
                                Dismissed: () =>
                                  ProjectWorkspacePageMessage.DismissedStreamError({
                                    error: coordStreamError
                                  })
                              }
                            })
                          : null,
                        coordSnapshot?.lastError &&
                        coordSnapshot.lastError !== model.dismissedWorkerError
                          ? ErrorBanner(h, {
                              key: `coord-worker-err-${coordSessionId}-${coordSnapshot.lastError.slice(0, 32)}`,
                              props: {
                                rawError: coordSnapshot.lastError,
                                source: "worker",
                                sessionId: coordSessionId,
                                testId: "worker-error"
                              },
                              onEmit: {
                                Dismissed: () =>
                                  ProjectWorkspacePageMessage.DismissedWorkerError({
                                    error: coordSnapshot.lastError!
                                  })
                              }
                            })
                          : null
                      )
                  : null,

                coordDisplayMessages.length === 0
                  ? h.div
                      .class("flex flex-1 flex-col items-center justify-center overflow-y-auto px-6 pt-8 pb-36")
                      .children(
                        h.div
                          .class("flex w-full max-w-xl flex-col items-center gap-4 text-center")
                          .children(
                            h.div
                              .class(
                                "flex h-11 w-11 items-center justify-center rounded-2xl border border-default bg-surface-secondary"
                              )
                              .children(Icon(h, { name: safeProjectIcon(project.icon), size: 20 })),
                            h.div.class("flex flex-col gap-1").children(
                              h.h2.class("text-lg font-semibold text-primary").children(project.name),
                              project.instructions.trim().length > 0
                                ? h.p
                                    .class("max-w-lg line-clamp-2 text-xs text-secondary")
                                    .children(project.instructions.trim())
                                : null
                            ),
                            h.div.class("grid w-full grid-cols-1 gap-2 pt-2 sm:grid-cols-2").children(
                              ...suggestions.map((prompt, idx) =>
                                Button(h, {
                                  key: `coord-sug-${idx}`,
                                  color: "secondary",
                                  variant: "outline",
                                  size: "sm",
                                  className:
                                    "h-auto justify-start whitespace-normal py-2.5 text-left text-xs",
                                  attrs: { "data-testid": `coordinator-suggestion-${idx}` },
                                  onClick: ProjectWorkspacePageMessage.PickedSuggestion({
                                    prompt,
                                    messageCount: coordBaseMessages.length,
                                    coordinatorConversationId: coordSessionId
                                  }),
                                  children: prompt
                                })
                              )
                            )
                          )
                      )
                  : renderTranscript(h, coordDisplayMessages, {
                      sessionId: coordSessionId,
                      projectId: project.id,
                      multiplayer: Boolean(workspace.project.teamId),
                      running: coordRunning,
                      modelLabel: effectiveCoordModel,
                      ...(effectiveCoordProviderLabel !== undefined
                        ? { providerLabel: effectiveCoordProviderLabel }
                        : {}),
                      lastStats: coordSnapshot?.stats ?? null,
                      phase:
                        pendingPrompt !== null
                          ? "Starting"
                          : (coordSnapshot?.phase ?? undefined),
                      phaseDetail: coordSnapshot?.phaseDetail ?? undefined,
                      extraBottomClearance:
                        Boolean(coordSnapshot?.pendingPermit) ||
                        (coordSnapshot?.todos.length ?? 0) > 0 ||
                        (props.voiceState !== undefined && props.voiceState !== "off"),
                      speakingMessageId: props.speakingMessageId,
                      onSelectSubagent: (id) =>
                        ProjectWorkspacePageMessage.SelectedThread({ conversationId: id }),
                      onEditPrompt: (text) =>
                        ProjectWorkspacePageMessage.EditedCoordinatorPrompt({ text }),
                      onRetryPrompt: (prompt) =>
                        ProjectWorkspacePageMessage.PickedSuggestion({
                          prompt,
                          messageCount: coordBaseMessages.length,
                          coordinatorConversationId: coordSessionId
                        }),
                      onToggleSpeak: ({ messageId, text }) =>
                        ProjectWorkspacePageMessage.ClickedSpeakMessage({ messageId, text })
                    }),

                // Clean floating Chat Composer Dock (zero thread-pill clutter, zero plan cards)
                h.div
                  .attrs({
                    "data-slot": "composer-dock",
                    "data-testid": "project-coordinator-composer"
                  })
                  .children(
                    renderTodosPanel(h, coordSnapshot?.todos ?? []),

                    coordSnapshot?.pendingPermit
                      ? ApprovalCard(h, {
                          key: `coord-permit-${coordSnapshot.pendingPermit.ticket}`,
                          props: {
                            sessionId: coordSessionId,
                            permit: coordSnapshot.pendingPermit
                          }
                        })
                      : null,

                    h.div
                      .attrs({ "data-slot": "composer-form" })
                      .class("w-full px-3.5 pt-0 pb-1.5 sm:px-6 sm:pb-2")
                      .children(
                        !model.outboxOnline || coordOutboxItems.length > 0
                          ? h.div.class("mb-2 w-full").children(
                              OfflineOutboxIndicator(h, {
                                online: model.outboxOnline,
                                syncing: model.outboxSyncing,
                                items: coordOutboxItems,
                                testId: "coordinator-offline-outbox-indicator",
                                onSyncNow: ProjectWorkspacePageMessage.ClickedSyncOutbox(),
                                onRetryItem: (id) =>
                                  ProjectWorkspacePageMessage.ClickedRetryOutboxItem({ id }),
                                onDiscardItem: (id) =>
                                  ProjectWorkspacePageMessage.ClickedDiscardOutboxItem({ id })
                              })
                            )
                          : null,
                        OAComposer(h, {
                          key: `project-oa-composer-${project.id}`,
                          props: {
                            models: buildComposerModelOptions(resolvedProviderAccounts).map((m) =>
                              isCanonicalAgentQModelId(m.id)
                                ? { ...m, disabled: false }
                                : { ...m, disabled: true }
                            ),
                            providerAccounts: [...resolvedProviderAccounts],
                            providerAccountId: effectiveCoordProviderAccountId,
                            model: CANONICAL_AGENT_Q_MODEL_ID,
                            effort: effectiveCoordEffort,
                            runtimeMode: effectiveCoordRuntimeMode,
                            placeholder: "Ask anything",
                            controlSize: "sm",
                            showContextStrip: false,
                            running: coordRunning,
                            submitting: model.sendingCoordinator,
                            autoFocus: !isMobile,
                            ariaLabel: "Message project",
                            textareaTestId: "coordinator-composer-input",
                            sendAriaLabel: "Send",
                            stopAriaLabel: "Stop",
                            sendTestId: "coordinator-send-btn",
                            stopTestId: "coordinator-stop-btn",
                            envTestId: "coordinator-env-btn",
                            environmentLabel: coordEnvLabel,
                            ...(coordBranchLabel !== undefined ? { branchLabel: coordBranchLabel } : {}),
                            voiceState: props.voiceState,
                            voiceDuplexActive: props.voiceDuplexActive,
                            voiceLevel: props.voiceLevel,
                            voicePartial: props.voicePartial,
                            voiceError: props.voiceError,
                            allowMultiModel: false,
                            testId: "prompt-input-group"
                          },
                          onEmit: {
                            Submitted: ({
                              prompt,
                              attachments,
                              providerAccountId,
                              harness,
                              effort,
                              runtimeMode
                            }) =>
                              ProjectWorkspacePageMessage.SubmittedCoordinatorPrompt({
                                prompt,
                                attachments: [...attachments],
                                model: CANONICAL_AGENT_Q_MODEL_ID,
                                ...(providerAccountId !== undefined ? { providerAccountId } : {}),
                                ...(harness !== undefined ? { harness } : {}),
                                effort,
                                runtimeMode,
                                messageCount: coordBaseMessages.length,
                                coordinatorConversationId: coordSessionId,
                                activeTurn: coordSnapshot?.activeTurn ?? 0,
                                running: coordRunning
                              }),
                            SubmittedMultiModel: () => undefined,
                            RequestedTargetHandoff: () => undefined,
                            Stopped: () =>
                              ProjectWorkspacePageMessage.ClickedStopCoordinator({
                                coordinatorConversationId: coordSessionId
                              }),
                            ChangedDraft: () => undefined,
                            ChangedModel: ({ model: m, providerAccountId, harness }) =>
                              ProjectWorkspacePageMessage.PickedCoordinatorModel({
                                model: m,
                                ...(providerAccountId !== undefined ? { providerAccountId } : {}),
                                ...(harness !== undefined ? { harness } : {})
                              }),
                            ChangedEffort: ({ effort }) =>
                              ProjectWorkspacePageMessage.PickedCoordinatorEffort({ effort }),
                            ChangedRuntimeMode: ({ mode }) =>
                              ProjectWorkspacePageMessage.PickedCoordinatorRuntimeMode({ mode }),
                            ChangedDispatchMode: () => undefined,
                            RequestedSendQueuedNow: () => undefined,
                            RequestedRemoveQueued: () => undefined,
                            SavedQueuedEdit: () => undefined,
                            ExecutedSlashCommand: () => undefined,
                            UpdatedStashEntries: () => undefined,
                            RequestedOpenEnvironments: () =>
                              ProjectWorkspacePageMessage.RequestedOpenSettings(),
                            RequestedIngestUrl: () => undefined,
                            ToggledDictation: () => ProjectWorkspacePageMessage.ClickedDictation(),
                            ToggledLiveVoice: () => ProjectWorkspacePageMessage.ClickedLiveVoice(),
                            StoppedVoice: () => ProjectWorkspacePageMessage.ClickedStopVoice()
                          }
                        })
                      )
                  )
              )
          : null,

        // RIGHT PANE: Darklit 3-Tab Panel (`Threads [N]` | `Context` | `Scheduled`)
        props.overviewOpen
          ? h.aside
              .attrs({ "data-testid": "project-overview-pane" })
              .class(
                model.overviewExpanded || isMobile
                  ? "oa-proj-pane min-w-0 flex-1 overflow-x-hidden"
                  : "oa-proj-pane min-w-0 w-full max-w-[28rem] shrink-0 overflow-x-hidden lg:w-[26rem]"
              )
              .children(
                ProjectPaneHeader(h, {
                  activeTab: model.overviewTab,
                  waitingCount,
                  searchOpen: model.threadSearchOpen,
                  expanded: model.overviewExpanded,
                  isMobile,
                  onSelectTab: (tab) => ProjectWorkspacePageMessage.SelectedOverviewTab({ tab }),
                  onNewThread: ProjectWorkspacePageMessage.ToggledNewThreadForm(),
                  onToggleSearch: ProjectWorkspacePageMessage.ToggledThreadSearch(),
                  onToggleExpand: ProjectWorkspacePageMessage.ToggledOverviewExpanded(),
                  onClose: ProjectWorkspacePageMessage.ClickedCloseOverview()
                }),

                selectedThread !== null && model.overviewTab === "threads"
                  ? ProjectThreadDetail(h, {
                      key: `thread-detail-${selectedThread.conversationId}`,
                      props: {
                        projectId: project.id,
                        defaultRepoSlug,
                        hasRepos,
                        thread: selectedThread,
                        model: project.threadModel ?? project.defaultModel ?? props.defaultModel,
                        effort: project.threadEffort ?? props.defaultEffort,
                        providerAccounts: [...resolvedProviderAccounts],
                        desktopHosts: [...resolvedDesktopHosts]
                      },
                      onEmit: {
                        RequestedBack: () => ProjectWorkspacePageMessage.ClearedSelectedThread(),
                        RequestedOpenSession: ({ conversationId }) =>
                          ProjectWorkspacePageMessage.RequestedOpenSession({ conversationId }),
                        ChangedWorkspace: () => ProjectWorkspacePageMessage.RefreshedWorkspace()
                      }
                    })
                  : model.overviewTab === "threads"
                    ? h.div.class("oa-proj-pane-body").children(
                        model.threadSearchOpen
                          ? Input(h, {
                              value: model.threadSearchQuery,
                              placeholder: "Search threads…",
                              size: "xs",
                              variant: "outline",
                              clearable: true,
                              startAdornment: Icon(h, { name: "search", size: 14 }),
                              ariaLabel: "Search threads",
                              testId: "project-threads-search-input",
                              onInput: (value) =>
                                ProjectWorkspacePageMessage.UpdatedThreadSearch({ value }),
                              onClear: ProjectWorkspacePageMessage.UpdatedThreadSearch({
                                value: ""
                              })
                            })
                          : null,

                        ProjectThreadsPanel(h, {
                          key: `project-threads-${project.id}`,
                          props: {
                            threads: [...effectiveThreads],
                            interactions: [...projectInteractions],
                            libraryItems: [...workspace.libraryItems],
                            selectedThreadId: model.selectedThreadId,
                            searchQuery: model.threadSearchQuery
                          },
                          onEmit: {
                            SelectedThread: ({ conversationId }) =>
                              ProjectWorkspacePageMessage.SelectedThread({ conversationId }),
                            SelectedArtifact: ({ itemId }) =>
                              ProjectWorkspacePageMessage.OpenedArtifact({ itemId }),
                            RequestedFeedInteractionReply: ({ interactionId }) =>
                              ProjectWorkspacePageMessage.ClickedFeedInteractionReply({
                                interactionId
                              }),
                            RequestedResolveInteractionChoice: ({ choiceId, interactionId }) =>
                              ProjectWorkspacePageMessage.ClickedResolveInteractionChoice({
                                interactionId,
                                choiceId
                              })
                          }
                        })
                      )
                    : model.overviewTab === "context"
                      ? h.div
                          .attrs({ "data-testid": "project-context-tab" })
                          .class("oa-proj-pane-body px-3.5")
                          .children(
                            // Semantic search across Personal + Project + Team/Org context (#14492)
                            ProjectKnowledgeSearchHost(h, {
                              key: `project-knowledge-search-${project.id}`,
                              props: { projectId: project.id }
                            }),

                            // Instructions & Memory
                            h.div.class("flex flex-col gap-2").children(
                              h.div.class("flex items-center justify-between gap-2").children(
                                h.span
                                  .class("text-xs font-medium text-secondary")
                                  .children("Instructions & Memory"),
                                !model.editingMemory
                                  ? Button(h, {
                                      color: "secondary",
                                      variant: "ghost",
                                      size: "2xs",
                                      attrs: { "data-testid": "context-edit-memory-btn" },
                                      onClick: ProjectWorkspacePageMessage.StartedEditMemory({
                                        initial: contextDoc
                                      }),
                                      children: "Edit"
                                    })
                                  : null
                              ),
                              model.editingMemory
                                ? h.div.class("flex flex-col gap-2").children(
                                    Textarea(h, {
                                      value: model.memoryDraft,
                                      placeholder: "Add shared project instructions or notes…",
                                      rows: 6,
                                      size: "sm",
                                      attrs: {
                                        "aria-label": "Project context",
                                        "data-testid": "context-memory-textarea"
                                      },
                                      onInput: (value) =>
                                        ProjectWorkspacePageMessage.UpdatedMemoryDraft({ value })
                                    }),
                                    h.div.class("flex justify-end gap-1.5").children(
                                      Button(h, {
                                        color: "secondary",
                                        variant: "ghost",
                                        size: "2xs",
                                        onClick: ProjectWorkspacePageMessage.CancelledEditMemory(),
                                        children: "Cancel"
                                      }),
                                      Button(h, {
                                        color: "primary",
                                        variant: "solid",
                                        size: "2xs",
                                        loading: model.savingMemory,
                                        attrs: { "data-testid": "context-save-memory-btn" },
                                        onClick: ProjectWorkspacePageMessage.SavedMemoryDraft(),
                                        children: "Save"
                                      })
                                    )
                                  )
                                : contextDoc.length > 0
                                  ? h.div
                                      .class("rounded-lg border border-subtle bg-surface-tertiary p-3 text-xs")
                                      .children(MarkdownView(h, { content: contextDoc }))
                                  : h.p
                                      .class("text-xs text-tertiary")
                                      .children("No project instructions yet.")
                            ),

                            // Scoped Connectors (Google Drive, etc.)
                            ScopedConnectorsHost(h, {
                              key: `project-scoped-connectors-${project.id}`,
                              props: {
                                scope: "project",
                                scopeId: project.id,
                                scopeLabel: project.name,
                                returnTo: `/projects/${encodeURIComponent(project.id)}`
                              }
                            }),

                            // Repositories (when linked)
                            hasRepos
                              ? h.div.class("flex flex-col gap-1.5").children(
                                  h.span
                                    .class("text-xs font-medium text-secondary")
                                    .children("Repositories"),
                                  ...project.repos.map((r) =>
                                    h.div
                                      .key(r.slug)
                                      .class("flex items-center gap-2 text-xs text-primary")
                                      .children(
                                        Icon(h, { name: "git-branch", size: 14 }),
                                        h.span(r.slug)
                                      )
                                  )
                                )
                              : null,

                            // Project Docs / Artifacts (if any)
                            workspace.libraryItems.length > 0
                              ? h.div.class("flex flex-col gap-1.5").children(
                                  h.span
                                    .class("text-xs font-medium text-secondary")
                                    .children(`Files (${workspace.libraryItems.length})`),
                                  ...workspace.libraryItems.map((item) =>
                                    Button(h, {
                                      key: item.id,
                                      color: "secondary",
                                      variant: "ghost",
                                      size: "xs",
                                      className: "w-full justify-start",
                                      attrs: { "data-testid": `open-artifact-btn-${item.id}` },
                                      onClick: ProjectWorkspacePageMessage.OpenedArtifact({
                                        itemId: item.id
                                      }),
                                      children: [
                                        Icon(h, { name: "file-text", size: 14 }),
                                        h.span.class("truncate").children(item.title)
                                      ]
                                    })
                                  )
                                )
                              : null
                          )
                      : // Scheduled tab
                        h.div
                          .attrs({ "data-testid": "project-scheduled-tab" })
                          .class("oa-proj-pane-body px-3.5")
                          .children(
                            h.div.class("flex items-center justify-between gap-2").children(
                              h.span
                                .class("text-xs font-medium text-secondary")
                                .children("Scheduled tasks"),
                              Button(h, {
                                color: "secondary",
                                variant: "outline",
                                size: "2xs",
                                attrs: { "data-testid": "scheduled-new-btn" },
                                onClick: ProjectWorkspacePageMessage.ToggledNewRoutineForm(),
                                children: model.newRoutineOpen ? "Close" : "+ New"
                              })
                            ),

                            model.newRoutineOpen
                              ? h.div
                                  .class("flex flex-col gap-2 rounded-lg border border-subtle bg-surface-tertiary p-3")
                                  .children(
                                    Input(h, {
                                      value: model.newRoutineName,
                                      placeholder: "Task name",
                                      size: "xs",
                                      ariaLabel: "Scheduled task name",
                                      onInput: (value) =>
                                        ProjectWorkspacePageMessage.UpdatedNewRoutineName({ value })
                                    }),
                                    Input(h, {
                                      value: model.newRoutineSchedule,
                                      placeholder: "Every weekday at 9am",
                                      size: "xs",
                                      ariaLabel: "Schedule",
                                      onInput: (value) =>
                                        ProjectWorkspacePageMessage.UpdatedNewRoutineSchedule({
                                          value
                                        })
                                    }),
                                    Textarea(h, {
                                      value: model.newRoutinePrompt,
                                      placeholder: "What should run on this schedule?",
                                      rows: 3,
                                      size: "sm",
                                      attrs: { "aria-label": "Scheduled prompt" },
                                      onInput: (value) =>
                                        ProjectWorkspacePageMessage.UpdatedNewRoutinePrompt({
                                          value
                                        })
                                    }),
                                    h.div.class("flex justify-end").children(
                                      Button(h, {
                                        color: "primary",
                                        variant: "solid",
                                        size: "2xs",
                                        onClick: ProjectWorkspacePageMessage.SubmittedNewRoutine(),
                                        children: "Create"
                                      })
                                    )
                                  )
                              : null,

                            workspace.routines.length === 0
                              ? h.p
                                  .class("py-6 text-center text-xs text-tertiary")
                                  .children("No scheduled tasks yet.")
                              : h.div.class("flex flex-col gap-2").children(
                                  ...workspace.routines.map((r) =>
                                    h.div
                                      .key(r.id)
                                      .attrs({ "data-testid": `routine-card-${r.id}` })
                                      .class("flex flex-col gap-2 rounded-lg border border-subtle bg-surface-tertiary p-3")
                                      .children(
                                        h.div.class("flex items-center justify-between gap-2").children(
                                          h.div.class("min-w-0 flex-1").children(
                                            h.div
                                              .class("truncate text-xs font-medium text-primary")
                                              .children(r.name),
                                            h.div
                                              .class("text-xs text-tertiary")
                                              .children(r.scheduleLabel)
                                          ),
                                          Switch(h, {
                                            checked: r.enabled,
                                            label: r.enabled ? "On" : "Off",
                                            onCheckedChange: (enabled) =>
                                              ProjectWorkspacePageMessage.ClickedToggleRoutine({
                                                routineId: r.id,
                                                enabled
                                              })
                                          })
                                        ),
                                        h.div.class("flex items-center gap-1.5").children(
                                          Button(h, {
                                            color: "secondary",
                                            variant: "outline",
                                            size: "2xs",
                                            attrs: { "data-testid": `routine-run-btn-${r.id}` },
                                            onClick: ProjectWorkspacePageMessage.ClickedRunRoutine({
                                              routineId: r.id
                                            }),
                                            children: "Run now"
                                          }),
                                          Button(h, {
                                            color: "danger",
                                            variant: "ghost",
                                            size: "2xs",
                                            onClick: ProjectWorkspacePageMessage.ClickedDeleteRoutine({
                                              routineId: r.id
                                            }),
                                            children: "Delete"
                                          })
                                        )
                                      )
                                  )
                                )
                          )
              )
          : null,

        // Slim Project Settings Modal
        ProjectSettingsModal(h, {
          key: `project-settings-${project.id}`,
          props: {
            open: props.settingsOpen,
            workspace,
            environments: [...props.environments],
            ...(props.teams !== undefined ? { teams: [...props.teams] } : {}),
            providerAccounts: [...resolvedProviderAccounts],
            cachedRepos: [...props.cachedRepos]
          },
          onEmit: {
            Closed: () => ProjectWorkspacePageMessage.ClosedSettings(),
            SavedWorkspace: () => ProjectWorkspacePageMessage.RefreshedWorkspace(),
            DeletedProject: () => ProjectWorkspacePageMessage.DeletedProject()
          }
        })
      )
  }
})
