import { Subscription, UiSchema } from "effect/ui"
import { Effect, Queue, Schema, Stream } from "effect"
import { SandboxEnvironment } from "@openagentsinc/shared/environments.ts"
import { ProviderAccountPublic } from "@openagentsinc/shared/provider-accounts.ts"
import { ProviderHarnessSchema } from "@openagentsinc/shared/provider-adapter.ts"
import {
  type ProjectWorkspaceBundle,
  TeamSummary,
  ThreadExecutionTarget
} from "@openagentsinc/shared/teams-projects.ts"
import { ImageAttachment } from "@openagentsinc/shared/wire.ts"
import { OAEffortLevel, OARuntimeMode, OAVoiceState } from "@openagentsinc/ui/composer"
import type { IconName } from "@openagentsinc/ui/icons"
import { PlanDesktopHostOption, type ProjectRightTab } from "@openagentsinc/ui/workbench"
import {
  CommandAck,
  CoordinatorMessageAck,
  SaveProjectAck,
  SpawnProjectThreadAck
} from "../commands/SessionCommands.ts"
import { CloudConnectionStatus } from "../queries/WorkspaceQueries.ts"
import {
  getDefaultOfflineOutbox,
  OutboxEntrySummary
} from "../services/OfflineOutbox.ts"

export const OverviewTab = Schema.Literals(["threads", "context", "scheduled"])
export type OverviewTab = typeof OverviewTab.Type

export const toOverviewTab = (raw: string): ProjectRightTab => {
  switch (raw) {
    case "context":
    case "connectors":
    case "library":
      return "context"
    case "scheduled":
    case "routines":
      return "scheduled"
    default:
      return "threads"
  }
}

export const PendingCoordinatorPromptSchema = Schema.Struct({
  sessionId: Schema.String,
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(ImageAttachment)),
  minCount: Schema.Number
})

export const PendingCoordinatorSteerSchema = Schema.Struct({
  sessionId: Schema.String,
  text: Schema.String,
  minCount: Schema.Number
})

export const toRuntimeMode = (mode: string | undefined, gated: boolean): OARuntimeMode => {
  if (mode === "plan") return "plan"
  if (mode === "ask" || gated) return "approval-required"
  return "full-access"
}

export const fromRuntimeMode = (mode: OARuntimeMode): "auto" | "ask" | "plan" => {
  if (mode === "plan") return "plan"
  if (mode === "approval-required") return "ask"
  return "auto"
}

export const ProjectWorkspacePageProps = Schema.Struct({
  projectId: Schema.String,
  environments: Schema.Array(SandboxEnvironment),
  teams: Schema.optional(Schema.Array(TeamSummary)),
  providerAccounts: Schema.optional(Schema.Array(ProviderAccountPublic)),
  desktopHosts: Schema.optional(Schema.Array(PlanDesktopHostOption)),
  cachedRepos: Schema.Array(Schema.String),
  defaultModel: Schema.String,
  defaultEffort: Schema.String,
  gated: Schema.optional(Schema.Boolean),
  executionMode: Schema.optional(Schema.String),
  voiceState: Schema.optional(OAVoiceState),
  voiceDuplexActive: Schema.optional(Schema.Boolean),
  voiceLevel: Schema.optional(Schema.Number),
  voicePartial: Schema.optional(Schema.String),
  voiceError: Schema.optional(Schema.NullOr(Schema.String)),
  speakingMessageId: Schema.optional(Schema.NullOr(Schema.String)),
  overviewOpen: Schema.Boolean,
  settingsOpen: Schema.Boolean,
  isMobile: Schema.optional(Schema.Boolean),
  initialSelectedThreadId: Schema.optional(Schema.NullOr(Schema.String)),
  initialArtifactId: Schema.optional(Schema.NullOr(Schema.String)),
  signedIn: Schema.optional(Schema.Boolean),
  authChecked: Schema.optional(Schema.Boolean),
  isDesktop: Schema.optional(Schema.Boolean),
  cloudStatus: Schema.optional(CloudConnectionStatus)
})
export type ProjectWorkspacePageProps = typeof ProjectWorkspacePageProps.Type

export const ProjectWorkspacePageModel = Schema.Struct({
  refreshNonce: Schema.Number,
  overviewTab: OverviewTab,
  overviewExpanded: Schema.Boolean,
  selectedThreadId: Schema.NullOr(Schema.String),
  selectedArtifactId: Schema.NullOr(Schema.String),
  scopeTrackerOpen: Schema.Boolean,
  threadSearchOpen: Schema.Boolean,
  threadSearchQuery: Schema.String,
  executionTarget: ThreadExecutionTarget,
  coordinatorModel: Schema.NullOr(Schema.String),
  coordinatorProviderAccountId: Schema.NullOr(Schema.String),
  coordinatorHarness: Schema.NullOr(ProviderHarnessSchema),
  coordinatorEffort: Schema.NullOr(OAEffortLevel),
  coordinatorRuntimeMode: Schema.NullOr(OARuntimeMode),
  pendingCoordinatorPrompt: Schema.NullOr(PendingCoordinatorPromptSchema),
  pendingCoordinatorSteers: Schema.Array(PendingCoordinatorSteerSchema),
  sendingCoordinator: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  dismissedStreamError: Schema.NullOr(Schema.String),
  dismissedWorkerError: Schema.NullOr(Schema.String),
  newThreadOpen: Schema.Boolean,
  newThreadTitle: Schema.String,
  newThreadPrompt: Schema.String,
  newRoutineOpen: Schema.Boolean,
  newRoutineName: Schema.String,
  newRoutineSchedule: Schema.String,
  newRoutinePrompt: Schema.String,
  editingMemory: Schema.Boolean,
  memoryDraft: Schema.String,
  savingMemory: Schema.Boolean,
  outboxOnline: Schema.Boolean,
  outboxSyncing: Schema.Boolean,
  outboxItems: Schema.Array(OutboxEntrySummary)
})
export type ProjectWorkspacePageModel = typeof ProjectWorkspacePageModel.Type

export const ProjectWorkspacePageMessage = UiSchema.TaggedEnum({
  SubmittedCoordinatorPrompt: {
    prompt: Schema.String,
    attachments: Schema.optional(Schema.Array(ImageAttachment)),
    model: Schema.String,
    providerAccountId: Schema.optional(Schema.String),
    harness: Schema.optional(ProviderHarnessSchema),
    effort: OAEffortLevel,
    runtimeMode: OARuntimeMode,
    messageCount: Schema.Number,
    coordinatorConversationId: Schema.String,
    activeTurn: Schema.Number,
    running: Schema.Boolean
  },
  PickedSuggestion: {
    prompt: Schema.String,
    messageCount: Schema.Number,
    coordinatorConversationId: Schema.String
  },
  EditedCoordinatorPrompt: { text: Schema.String },
  PickedCoordinatorModel: {
    model: Schema.String,
    providerAccountId: Schema.optional(Schema.String),
    harness: Schema.optional(ProviderHarnessSchema)
  },
  PickedCoordinatorEffort: { effort: OAEffortLevel },
  PickedCoordinatorRuntimeMode: { mode: OARuntimeMode },
  ClickedStopCoordinator: { coordinatorConversationId: Schema.String },
  SettledCoordinatorMessage: { result: CoordinatorMessageAck },
  SelectedOverviewTab: { tab: OverviewTab },
  ToggledOverviewExpanded: {},
  ClickedCloseOverview: {},
  ToggledThreadSearch: {},
  UpdatedThreadSearch: { value: Schema.String },
  SelectedThread: { conversationId: Schema.String },
  ClearedSelectedThread: {},
  RequestedOpenSession: { conversationId: Schema.String },
  RequestedOpenSettings: {},
  ClosedSettings: {},
  RefreshedWorkspace: {},
  DeletedProject: {},
  ToggledNewThreadForm: {},
  UpdatedNewThreadTitle: { value: Schema.String },
  UpdatedNewThreadPrompt: { value: Schema.String },
  SubmittedNewThread: {},
  SettledSpawnThread: { result: SpawnProjectThreadAck },
  OpenedArtifact: { itemId: Schema.String },
  ClosedArtifact: {},
  ToggledScopeTracker: { open: Schema.Boolean },
  ClickedFeedInteractionReply: { interactionId: Schema.String },
  ClickedResolveInteractionChoice: { interactionId: Schema.String, choiceId: Schema.String },
  SettledInteractionMutation: {
    result: Schema.Union([
      Schema.TaggedStruct("Ok", { message: Schema.String }),
      Schema.TaggedStruct("Failed", { message: Schema.String })
    ])
  },
  StartedEditMemory: { initial: Schema.String },
  CancelledEditMemory: {},
  UpdatedMemoryDraft: { value: Schema.String },
  SavedMemoryDraft: {},
  SettledMemorySave: { result: SaveProjectAck },
  ToggledNewRoutineForm: {},
  UpdatedNewRoutineName: { value: Schema.String },
  UpdatedNewRoutineSchedule: { value: Schema.String },
  UpdatedNewRoutinePrompt: { value: Schema.String },
  SubmittedNewRoutine: {},
  ClickedToggleRoutine: { routineId: Schema.String, enabled: Schema.Boolean },
  ClickedRunRoutine: { routineId: Schema.String },
  ClickedDeleteRoutine: { routineId: Schema.String },
  SettledMutation: { result: CommandAck },
  DismissedError: {},
  DismissedStreamError: { error: Schema.String },
  DismissedWorkerError: { error: Schema.String },
  ClickedDictation: {},
  ClickedLiveVoice: {},
  ClickedStopVoice: {},
  ClickedSpeakMessage: { messageId: Schema.String, text: Schema.String },
  ClickedSignIn: {},
  ClickedRetryCloud: {},
  OutboxUpdated: {
    online: Schema.Boolean,
    syncing: Schema.Boolean,
    items: Schema.Array(OutboxEntrySummary)
  },
  ClickedSyncOutbox: {},
  ClickedRetryOutboxItem: { id: Schema.String },
  ClickedDiscardOutboxItem: { id: Schema.String }
})
export type ProjectWorkspacePageMessage = typeof ProjectWorkspacePageMessage.Type

export const ProjectWorkspacePageEmit = UiSchema.TaggedEnum({
  RequestedOpenSession: { conversationId: Schema.String },
  RequestedOpenOverview: {},
  RequestedCloseOverview: {},
  RequestedOpenSettings: {},
  RequestedCloseSettings: {},
  ChangedProjects: {},
  DeletedProject: {},
  RequestedToggleDictation: {},
  RequestedToggleLiveVoice: {},
  RequestedStopVoice: {},
  RequestedToggleSpeakMessage: { messageId: Schema.String, text: Schema.String },
  RequestedSignIn: {},
  RequestedRetry: {}
})
export type ProjectWorkspacePageEmit = typeof ProjectWorkspacePageEmit.Type

export const projectOutboxSubscription = Subscription.make(
  "project-offline-outbox",
  Stream.callback<ProjectWorkspacePageMessage>((queue) =>
    Effect.gen(function*() {
      const outbox = getDefaultOfflineOutbox()
      const emit = () => {
        const snap = outbox.getSnapshot()
        Queue.offerUnsafe(
          queue,
          ProjectWorkspacePageMessage.OutboxUpdated({
            online: snap.online,
            syncing: snap.syncing,
            items: [...snap.summaries]
          })
        )
      }
      emit()
      const unsubscribe = outbox.subscribe(() => emit())
      yield* Effect.addFinalizer(() => Effect.sync(unsubscribe))
    })
  )
)

const PROJECT_ICON_ALLOWLIST: ReadonlySet<IconName> = new Set([
  "folder",
  "layers",
  "cpu",
  "globe",
  "code",
  "terminal",
  "shield",
  "sparkles",
  "file-text",
  "database",
  "zap",
  "git-branch",
  "users",
  "message-square"
])

export const safeProjectIcon = (raw: string | undefined): IconName => {
  const candidate = (raw ?? "folder").trim() as IconName
  return PROJECT_ICON_ALLOWLIST.has(candidate) ? candidate : "folder"
}

export const buildFirstRunSuggestions = (
  workspace: ProjectWorkspaceBundle
): ReadonlyArray<string> => {
  const hasRepos = workspace.project.repos.length > 0
  if (hasRepos) {
    return [
      "Summarize the current state of this project and open threads",
      "Check open pull requests and recent repository changes",
      "Draft a plan for the next milestone",
      "Find any blockers or open questions across threads"
    ]
  }
  return [
    "Summarize the current state of this project and open threads",
    "Check connected files and docs for open questions",
    "Put together a concise briefing doc of recent progress",
    "List what is waiting on me right now"
  ]
}
