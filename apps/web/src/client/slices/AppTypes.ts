import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { AgentRuntimeKind } from "@openagentsinc/shared/agent-runtimes.ts"
import { AppUpdateState } from "@openagentsinc/shared/app-update.ts"
import {
  ComposerDispatchMode,
  ComposerSlashCommandName,
  PromptStashEntry
} from "@openagentsinc/shared/composer.ts"
import {
  builtInEnvironments,
  EnvironmentRepo,
  type SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import { IntrospectSessionRecord } from "@openagentsinc/shared/introspect.ts"
import { PreviewSessionSnapshotSchema } from "@openagentsinc/shared/preview-schema.ts"
import { ProviderHarnessSchema } from "@openagentsinc/shared/provider-adapter.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import {
  ActivityLogDisplayMode,
  AUTO_SETTLE_DEFAULT_INACTIVE_DAYS,
  ScreenReaderAnnouncerLevel,
  ThreadUndoToastState
} from "@openagentsinc/shared/thread-hygiene.ts"
import {
  type ChatMessage,
  ContextChipRecord,
  FileAttachmentRef,
  ImageAttachment
} from "@openagentsinc/shared/wire.ts"
import { McpElicitationResolvedState } from "@openagentsinc/ui/ai"
import { OAVoiceState } from "@openagentsinc/ui/composer"
import { UiThemeMode } from "@openagentsinc/ui/contracts"
import { KeybindingOverrideEntry } from "@openagentsinc/ui/workbench"
import {
  CommandAck,
  CreateConversationAck,
  MultiModelLaunchedSessionSchema
} from "../commands/SessionCommands.ts"
import { PaletteActionId } from "../components/CommandPalette.ts"
import { SettingsSection } from "../pages/SettingsPage.ts"
import {
  DesktopCommandAck,
  DesktopHostStateQuery,
  PickFolderAck
} from "../queries/DesktopQueries.ts"
import { ProviderAccountsQuery } from "../queries/ProviderAccountQueries.ts"
import { RuntimesQuery } from "../queries/RuntimeQueries.ts"
import { extractLatestDocFromAssistantMessage } from "@openagentsinc/shared/team-doc-schema.ts"
import { SessionStream } from "../queries/SessionStream.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  ConversationsStreamQuery,
  DesktopHostsQuery,
  EnvironmentsQuery,
  IntrospectQuery,
  ProjectsQuery,
  ProjectWorkspaceQuery,
  TeamsQuery,
  UsageSummaryQuery
} from "../queries/WorkspaceQueries.ts"
import { WorkspaceTreeQuery } from "../queries/WorkspaceFileQueries.ts"
import { OutboxEntrySummary } from "../services/OfflineOutbox.ts"
import { PlatformCapabilitiesQuery } from "../services/PlatformCapabilities.ts"

export interface DesktopHostSelectSummary {
  readonly id: string
  readonly label: string
  readonly platform?: string | undefined
  readonly online: boolean
}

export const findLastAssistantMessage = (
  messages: ReadonlyArray<ChatMessage>
): ChatMessage | undefined => {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]!.role === "assistant") return messages[i]
  }
  return undefined
}

export const ExecutionMode = Schema.Literals(["ask", "plan", "auto"])
export type ExecutionMode = typeof ExecutionMode.Type

export const PendingUserPrompt = Schema.Struct({
  sessionId: Schema.String,
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(ImageAttachment)),
  fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
  contextChips: Schema.optional(Schema.Array(ContextChipRecord)),
  minCount: Schema.Number
})
export type PendingUserPrompt = typeof PendingUserPrompt.Type

export const InvalidationDomain = Schema.Literals([
  "environments",
  "teams",
  "projects",
  "auth",
  "balance",
  "introspect",
  "sidebar",
  "desktop"
])
export type InvalidationDomain = typeof InvalidationDomain.Type

export const QueryInvalidations = Schema.Struct({
  hydrated: Schema.Boolean,
  environments: Schema.Number,
  teams: Schema.Number,
  projects: Schema.Number,
  auth: Schema.Number,
  balance: Schema.Number,
  introspect: Schema.Number,
  sidebar: Schema.Number,
  desktop: Schema.Number
})
export type QueryInvalidations = typeof QueryInvalidations.Type

export const INITIAL_QUERY_INVALIDATIONS: QueryInvalidations = {
  hydrated: false,
  environments: 0,
  teams: 0,
  projects: 0,
  auth: 0,
  balance: 0,
  introspect: 0,
  sidebar: 0,
  desktop: 0
}

export const hydrateQueryInvalidations = (
  current: QueryInvalidations
): QueryInvalidations => ({
  hydrated: true,
  environments: Math.max(1, current.environments),
  teams: Math.max(1, current.teams),
  projects: Math.max(1, current.projects),
  auth: Math.max(1, current.auth),
  balance: Math.max(1, current.balance),
  introspect: Math.max(1, current.introspect),
  sidebar: Math.max(1, current.sidebar),
  desktop: Math.max(1, current.desktop)
})

export const invalidateQueryDomains = (
  current: QueryInvalidations,
  domains: ReadonlyArray<InvalidationDomain>
): QueryInvalidations => {
  if (domains.length === 0) return current
  const next = { ...current }
  for (const domain of domains) {
    next[domain] = current[domain] + 1
  }
  return next
}

export const ALL_CLOUD_INVALIDATION_DOMAINS: ReadonlyArray<InvalidationDomain> = [
  "auth",
  "projects",
  "teams",
  "environments",
  "balance",
  "desktop",
  "sidebar"
]

export const DESKTOP_HOST_INVALIDATION_DOMAINS: ReadonlyArray<InvalidationDomain> = [
  "desktop",
  "sidebar",
  "introspect"
]

export const invalidateAllCloudQueries = (
  current: QueryInvalidations
): QueryInvalidations => invalidateQueryDomains(current, ALL_CLOUD_INVALIDATION_DOMAINS)

export const invalidateDesktopHostQueries = (
  current: QueryInvalidations
): QueryInvalidations => invalidateQueryDomains(current, DESKTOP_HOST_INVALIDATION_DOMAINS)

export const isBrowserHydrated = (inv: QueryInvalidations): boolean => inv.hydrated

export const invalidationToken = (
  inv: QueryInvalidations,
  domain: InvalidationDomain
): number => inv[domain]

/** The views of one thread. The view dock switches between them. */
export const ThreadViewName = Schema.Literals([
  "thread",
  "structure",
  "changes",
  "files",
  "terminal",
  "preview",
  "doc"
])
export type ThreadViewName = typeof ThreadViewName.Type

export const AppModel = Schema.Struct({
  route: AppRoute,
  theme: UiThemeMode,
  sessionId: Schema.String,
  model: Schema.String,
  providerAccountId: Schema.NullOr(Schema.String),
  selectedRuntimeId: Schema.NullOr(Schema.String),
  harness: Schema.NullOr(ProviderHarnessSchema),
  effort: Schema.String,
  gated: Schema.Boolean,
  executionMode: ExecutionMode,
  dispatchMode: ComposerDispatchMode,
  stashEntries: Schema.Array(PromptStashEntry),
  isMobile: Schema.Boolean,
  isUltrawide: Schema.Boolean,
  sidebarOpen: Schema.Boolean,
  isWide: Schema.Boolean,
  threadView: ThreadViewName,
  threadViewSplit: Schema.Boolean,
  /** Doc open inside the docked thread Doc side panel, or null for the team list. */
  threadDocId: Schema.NullOr(Schema.String),
  lastAutoOpenedDocKey: Schema.NullOr(Schema.String),
  terminalDrawerOpen: Schema.Boolean,
  terminalDrawerHeight: Schema.Number,
  previewMiniPlayerOpen: Schema.Boolean,
  previewSession: Schema.NullOr(PreviewSessionSnapshotSchema),
  paletteOpen: Schema.Boolean,
  projectOverviewOpen: Schema.Boolean,
  projectSettingsOpen: Schema.Boolean,
  activeEnvId: Schema.NullOr(Schema.String),
  unsavedDraftSessionId: Schema.NullOr(Schema.String),
  activeTeamId: Schema.NullOr(Schema.String),
  activeProjectId: Schema.NullOr(Schema.String),
  invalidations: QueryInvalidations,
  nowMs: Schema.Number,
  pendingPrompt: Schema.NullOr(PendingUserPrompt),
  pendingSteers: Schema.Array(PendingUserPrompt),
  dismissedWorkerError: Schema.NullOr(Schema.String),
  dismissedStreamError: Schema.NullOr(Schema.String),
  dismissedSuggestionIds: Schema.Array(Schema.String),
  composerHasError: Schema.Boolean,
  voiceState: OAVoiceState,
  voiceDuplexActive: Schema.Boolean,
  voiceLevel: Schema.Number,
  voicePartial: Schema.String,
  voiceError: Schema.NullOr(Schema.String),
  speakingMessageId: Schema.NullOr(Schema.String),
  voiceAutoSpeak: Schema.Boolean,
  voiceSpeechRate: Schema.Number,
  voiceVadSilenceMs: Schema.Number,
  voiceMicrophoneDeviceId: Schema.String,
  voiceSilenceFiltering: Schema.Boolean,
  voiceRemoveFillerWords: Schema.Boolean,
  voiceCustomDictionary: Schema.Array(Schema.String),
  activeExternalSession: Schema.NullOr(IntrospectSessionRecord),
  resolvedMcpElicitations: Schema.Record(Schema.String, McpElicitationResolvedState),
  submittingMcpElicitationKey: Schema.NullOr(Schema.String),
  mcpElicitationErrors: Schema.Record(Schema.String, Schema.String),
  pendingDeepLinkThreadId: Schema.NullOr(Schema.String),
  outboxOnline: Schema.Boolean,
  outboxSyncing: Schema.Boolean,
  outboxItems: Schema.Array(OutboxEntrySummary),
  activeConversationArchived: Schema.Boolean,
  undoToast: Schema.NullOr(ThreadUndoToastState),
  undoBusy: Schema.Boolean,
  webUpdate: Schema.NullOr(AppUpdateState),
  activityLogMode: ActivityLogDisplayMode,
  preZenSidebarOpen: Schema.Boolean,
  /** The navigation tree the mark opens on phone and in focus mode. */
  navTreeOpen: Schema.Boolean,
  /** The open team doc, as its page last reported it: the header shows these. */
  teamDocTitle: Schema.String,
  teamDocSync: Schema.Literals(["idle", "saving", "offline", "rejected"]),
  teamDocShareOpen: Schema.Boolean,
  minimapEnabled: Schema.Boolean,
  advancedProjectView: Schema.Boolean,
  autoSettleInactiveDays: Schema.Number,
  announcerLevel: ScreenReaderAnnouncerLevel,
  findOpen: Schema.Boolean,
  findQuery: Schema.String,
  findCaseSensitive: Schema.Boolean,
  findActiveIndex: Schema.Number,
  scrollToMessageIndex: Schema.NullOr(Schema.Number),
  activeMinimapMessageId: Schema.NullOr(Schema.String),
  announcerPolite: Schema.String,
  announcerAssertive: Schema.String,
  keybindingOverrides: Schema.Array(KeybindingOverrideEntry),
  focusedLandmark: Schema.NullOr(Schema.String),
  mruThreadIds: Schema.Array(Schema.String),
  mruSwitcherOpen: Schema.Boolean,
  mruSwitcherIndex: Schema.Number,
  splitThreadId: Schema.NullOr(Schema.String),
  btwOpen: Schema.Boolean,
  btwQuestion: Schema.String,
  btwAnswer: Schema.String,
  btwError: Schema.String,
  btwLoading: Schema.Boolean
})
export type AppModel = typeof AppModel.Type

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  HydratedBrowser: {
    isMobile: Schema.Boolean,
    isUltrawide: Schema.optional(Schema.Boolean),
    isWide: Schema.optional(Schema.Boolean)
  },
  ChangedViewport: {
    isMobile: Schema.Boolean,
    isUltrawide: Schema.optional(Schema.Boolean),
    isWide: Schema.optional(Schema.Boolean)
  },
  SelectedModel: {
    model: Schema.String,
    providerAccountId: Schema.optional(Schema.String),
    harness: Schema.optional(ProviderHarnessSchema),
    runtimeId: Schema.optional(Schema.String),
    runtimeKind: Schema.optional(AgentRuntimeKind),
    runtimeLabel: Schema.optional(Schema.String),
    hasMessages: Schema.optional(Schema.Boolean)
  },
  SettledProviderSwitch: { result: CommandAck },
  LaunchedMultiModelSessions: {
    sessions: Schema.Array(MultiModelLaunchedSessionSchema)
  },
  HandedOffSessionTarget: {
    target: Schema.Literals(["cloud", "desktop"]),
    desktopHostId: Schema.optional(Schema.String)
  },
  SelectedEffort: { effort: Schema.String },
  SelectedMode: { mode: Schema.String },
  ToggledGated: {},
  ToggledSidebar: {},
  ClosedSidebar: {},
  ToggledNavTree: {},
  ClosedNavTree: {},
  PickedNavTree: { id: Schema.String },
  RequestedCopyChat: { text: Schema.String },
  /** Opens a same-origin page in this tab, such as the site home or the GitHub connect flow. */
  RequestedOpenPath: { url: Schema.String },
  SelectedThreadView: { view: ThreadViewName },
  ToggledThreadViewSplit: {},
  OpenedThreadDoc: { docId: Schema.NullOr(Schema.String) },
  OpenedStructurePoint: { messageId: Schema.String, messageIndex: Schema.Number },
  ToggledTerminalDrawer: {},
  ResizedTerminalDrawer: { height: Schema.Number },
  SentDrawerTerminalSelection: {
    terminalId: Schema.String,
    terminalLabel: Schema.String,
    text: Schema.String,
    lineStart: Schema.Number,
    lineEnd: Schema.Number
  },
  ToggledFloatingPreview: {
    floating: Schema.Boolean,
    session: Schema.NullOr(PreviewSessionSnapshotSchema)
  },
  UpdatedPreviewSession: { session: Schema.NullOr(PreviewSessionSnapshotSchema) },
  ClosedMiniPlayer: {},
  ToggledMiniPlayerControl: {},
  OpenedPalette: {},
  ClosedPalette: {},
  ToggledPalette: {},
  OpenedChat: {},
  OpenedChatWithPrompt: { prompt: Schema.String },
  OpenedEnvironments: {},
  OpenedTeams: {},
  /** Opens a team's docs: the list, or one doc. */
  OpenedTeamDocs: { teamId: Schema.String, docId: Schema.NullOr(Schema.String) },
  ChangedTeamDocHeader: {
    title: Schema.String,
    sync: Schema.Literals(["idle", "saving", "offline", "rejected"])
  },
  SetTeamDocShare: { open: Schema.Boolean },
  RequestedCopyTeamDocLink: { teamId: Schema.String, docId: Schema.String },
  RequestedArchiveTeamDoc: { teamId: Schema.String, docId: Schema.String },
  OpenedProjects: {},
  RequestedPickFolder: {},
  SettledPickFolder: { result: PickFolderAck },
  RequestedDesktopSignIn: {},
  SettledDesktopLogin: {},
  SettledDesktopAction: { result: DesktopCommandAck },
  RefreshedDesktopHost: {},
  ReceivedDesktopMenuAction: { action: Schema.String },
  OpenedProjectWorkspace: { projectId: Schema.String },
  ToggledProjectOverview: {},
  OpenedProjectOverview: {},
  ClosedProjectOverview: {},
  OpenedProjectSettings: {},
  ClosedProjectSettings: {},
  OpenedSettings: { section: SettingsSection },
  RefreshedBalance: {},
  SyncedBalanceClock: {},
  RefreshedIntrospect: {},
  RequestedSignOut: {},
  SettledSignOut: { result: CommandAck },
  SelectedEnvironment: { id: Schema.String },
  RefreshedEnvironments: { selectId: Schema.optional(Schema.String) },
  SelectedTeam: { teamId: Schema.NullOr(Schema.String) },
  RefreshedTeams: { selectTeamId: Schema.optional(Schema.NullOr(Schema.String)) },
  SelectedProject: {
    projectId: Schema.NullOr(Schema.String),
    defaultEnvironmentId: Schema.optional(Schema.NullOr(Schema.String)),
    defaultModel: Schema.optional(Schema.NullOr(Schema.String))
  },
  RefreshedProjects: { selectProjectId: Schema.optional(Schema.NullOr(Schema.String)) },
  RefreshedAuth: {},
  ChangedDesktopAccount: {},
  RetriedCloudSync: {},
  CompletedResetCloudSync: {},
  SelectedConversation: { id: Schema.String, archived: Schema.optional(Schema.Boolean) },
  ExecutedPaletteAction: { action: PaletteActionId },
  SelectedPaletteSetting: { section: Schema.String },
  ForkedFromMessage: { messageId: Schema.optional(Schema.String), turnId: Schema.optional(Schema.String) },
  SettledForkConversation: { ok: Schema.Boolean, conversationId: Schema.NullOr(Schema.String), message: Schema.String },
  ShownUndoToast: { toast: ThreadUndoToastState },
  ExpiredUndoToast: { toastId: Schema.String },
  DismissedUndoToast: { toastId: Schema.String },
  TriggeredUndoToast: { toastId: Schema.optional(Schema.String) },
  CompletedUndoToast: { ok: Schema.Boolean, message: Schema.String },
  WebUpdateChanged: { state: AppUpdateState },
  ReloadedForWebUpdate: {},
  RestoredActiveArchivedThread: {},
  CompletedThreadHygieneRequest: { ok: Schema.Boolean, message: Schema.String },
  OpenedFindInThread: {},
  ClosedFindInThread: {},
  ChangedFindQuery: { query: Schema.String },
  ToggledFindCaseSensitive: {},
  MovedFindMatch: { delta: Schema.Number, totalMatches: Schema.Number, targetMessageIndex: Schema.optional(Schema.Number) },
  JumpedMinimapMessage: { messageId: Schema.String, messageIndex: Schema.Number },
  ChangedActivityLogMode: { mode: ActivityLogDisplayMode },
  ToggledZenMode: {},
  DismissedEmptySuggestion: { id: Schema.String },
  CycledActivityLogMode: {},
  ChangedMinimapEnabled: { enabled: Schema.Boolean },
  ChangedAdvancedProjectView: { enabled: Schema.Boolean },
  ChangedAutoSettleDays: { days: Schema.Number },
  RequestedRunAutoSettle: {},
  ChangedAnnouncerLevel: { level: ScreenReaderAnnouncerLevel },
  UpdatedKeybindingOverride: { command: Schema.String, key: Schema.String },
  ResetKeybindingCommand: { command: Schema.String },
  ResetAllKeybindings: {},
  CycledFocusLandmark: { direction: Schema.Literals(["next", "prev"]) },
  DispatchedKeybindingCommand: { command: Schema.String },
  AnnouncedPolite: { text: Schema.String },
  AnnouncedAssertive: { text: Schema.String },
  SettledNewConversation: { result: CreateConversationAck },
  SubmittedComposerTask: {
    task: Schema.String,
    attachments: Schema.optional(Schema.Array(ImageAttachment)),
    fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
    contextChips: Schema.optional(Schema.Array(ContextChipRecord)),
    messageCount: Schema.Number
  },
  SubmittedComposerSteer: { steer: Schema.String, messageCount: Schema.Number },
  ChangedDispatchMode: { mode: ComposerDispatchMode },
  UpdatedStashEntries: { entries: Schema.Array(PromptStashEntry) },
  ExecutedSlashCommand: {
    command: ComposerSlashCommandName,
    args: Schema.String,
    messageCount: Schema.Number
  },
  EditedPrompt: { text: Schema.String },
  DismissedWorkerError: { error: Schema.String },
  DismissedStreamError: { error: Schema.String },
  ChangedComposerError: { hasError: Schema.Boolean },
  ToggledDictation: {},
  ToggledLiveVoice: {},
  StoppedVoice: {},
  ToggledSpeakMessage: { messageId: Schema.String, text: Schema.String },
  UpdatedVoiceSettings: {
    autoSpeak: Schema.optional(Schema.Boolean),
    speechRate: Schema.optional(Schema.Number),
    vadSilenceCommitMs: Schema.optional(Schema.Number),
    microphoneDeviceId: Schema.optional(Schema.String),
    silenceFiltering: Schema.optional(Schema.Boolean),
    removeFillerWords: Schema.optional(Schema.Boolean),
    customDictionary: Schema.optional(Schema.Array(Schema.String))
  },
  ReceivedVoiceSnapshot: {
    state: OAVoiceState,
    duplexActive: Schema.Boolean,
    level: Schema.Number,
    partial: Schema.String,
    error: Schema.NullOr(Schema.String),
    speakingMessageId: Schema.NullOr(Schema.String),
    autoSpeak: Schema.Boolean,
    speechRate: Schema.Number,
    vadSilenceCommitMs: Schema.Number,
    microphoneDeviceId: Schema.String,
    silenceFiltering: Schema.Boolean,
    removeFillerWords: Schema.Boolean,
    customDictionary: Schema.Array(Schema.String)
  },
  ReceivedVoiceFinalTranscript: { text: Schema.String },
  ReceivedVoiceAutoSubmit: { text: Schema.String },
  UpdatedSessionAssistantVoice: {
    sessionId: Schema.String,
    messageId: Schema.String,
    text: Schema.String,
    complete: Schema.Boolean,
    hasExistingThread: Schema.optional(Schema.Boolean),
    sessionTeamId: Schema.optional(Schema.NullOr(Schema.String)),
    sessionProjectId: Schema.optional(Schema.NullOr(Schema.String)),
    detectedDocId: Schema.optional(Schema.String),
    detectedDocTeamId: Schema.optional(Schema.NullOr(Schema.String)),
    detectedDocFromWriteTool: Schema.optional(Schema.Boolean)
  },
  OpenedExternalSession: { session: IntrospectSessionRecord },
  ClosedExternalSession: {},
  PickedSuggestion: {
    prompt: Schema.String,
    environmentId: Schema.String,
    repos: Schema.Array(EnvironmentRepo),
    setupCommand: Schema.String,
    messageCount: Schema.Number
  },
  DecidedMcpElicitation: {
    messageId: Schema.String,
    requestKey: Schema.String,
    mode: Schema.Literals(["form", "url", "oauth"]),
    action: Schema.Literals(["accept", "decline", "cancel"]),
    contentJson: Schema.optional(Schema.String),
    connectorId: Schema.optional(Schema.String),
    toolName: Schema.optional(Schema.String),
    requestState: Schema.optional(Schema.String),
    toolArgumentsJson: Schema.optional(Schema.String),
    projectId: Schema.optional(Schema.String),
    running: Schema.Boolean,
    activeTurn: Schema.Number
  },
  SettledMcpElicitation: {
    stateKey: Schema.String,
    mode: Schema.Literals(["form", "url", "oauth"]),
    action: Schema.Literals(["accept", "decline", "cancel"]),
    result: CommandAck
  },
  RequestedMcpAppToolCall: {
    connectorId: Schema.optional(Schema.String),
    toolName: Schema.String,
    argumentsJson: Schema.String,
    projectId: Schema.optional(Schema.String),
    running: Schema.Boolean,
    activeTurn: Schema.Number
  },
  SentMcpAppMessage: {
    text: Schema.String,
    environmentId: Schema.String,
    repos: Schema.Array(EnvironmentRepo),
    setupCommand: Schema.String,
    projectId: Schema.optional(Schema.String),
    running: Schema.Boolean,
    activeTurn: Schema.Number,
    messageCount: Schema.Number
  },
  RequestedMcpAppOpenLink: {
    url: Schema.String
  },
  OpenedDeepLink: { url: Schema.String },
  ReceivedOutboxSnapshot: {
    online: Schema.Boolean,
    syncing: Schema.Boolean,
    items: Schema.Array(OutboxEntrySummary)
  },
  ClickedSyncOutbox: {},
  ClickedRetryOutboxItem: { id: Schema.String },
  ClickedDiscardOutboxItem: { id: Schema.String },
  CycledMruSwitcher: { delta: Schema.Literals([1, -1]) },
  HighlightedMruIndex: { index: Schema.Number },
  CommittedMruSwitcher: { id: Schema.optional(Schema.String) },
  CancelledMruSwitcher: {},
  ToggledSplitThreadCompare: {},
  SelectedSplitThread: { threadId: Schema.String },
  SwappedSplitThreads: {},
  ClosedSplitThread: {},
  OpenedBtw: {},
  ClosedBtw: {},
  ChangedBtwQuestion: { value: Schema.String },
  RequestedSubmitBtw: {},
  SettledBtw: { ok: Schema.Boolean, answer: Schema.String, error: Schema.String },
  InsertedBtwAnswer: {},
  SettledSessionUtility: { ok: Schema.Boolean, message: Schema.String }
})
export type AppMessage = typeof AppMessage.Type

export const FALLBACK_ENVIRONMENTS: ReadonlyArray<SandboxEnvironment> = builtInEnvironments(0)

export const isChatRoute = (route: AppRoute): boolean =>
  route._tag === "ChatIndex" ||
  route._tag === "Conversation" ||
  route._tag === "LegacyConversation"

export const isChatWorkspaceRoute = (route: AppRoute): boolean =>
  isChatRoute(route) ||
  route._tag === "Projects" ||
  route._tag === "ProjectWorkspace" ||
  route._tag === "Teams" ||
  route._tag === "TeamDocs" ||
  route._tag === "TeamDoc" ||
  route._tag === "Environments" ||
  route._tag === "Settings" ||
  route._tag === "SettingsKeybindings" ||
  route._tag === "SettingsAccounts" ||
  route._tag === "SettingsNotifications" ||
  route._tag === "SettingsVoice" ||
  route._tag === "SettingsUsage" ||
  route._tag === "SettingsDiagnostics"

export const settingsSectionFromRoute = (route: AppRoute): SettingsSection | null =>
  route._tag === "Settings"
    ? "general"
    : route._tag === "SettingsKeybindings"
      ? "keybindings"
      : route._tag === "SettingsAccounts"
        ? "accounts"
        : route._tag === "SettingsNotifications"
          ? "notifications"
          : route._tag === "SettingsVoice"
            ? "voice"
            : route._tag === "SettingsUsage"
              ? "usage"
              : route._tag === "SettingsDiagnostics"
                ? "diagnostics"
                : null

export const routeForSettingsSection = (section: SettingsSection): AppRoute =>
  section === "keybindings"
    ? AppRoute.SettingsKeybindings()
    : section === "accounts"
      ? AppRoute.SettingsAccounts()
      : section === "notifications"
        ? AppRoute.SettingsNotifications()
        : section === "voice"
          ? AppRoute.SettingsVoice()
          : section === "usage"
            ? AppRoute.SettingsUsage()
            : section === "diagnostics"
              ? AppRoute.SettingsDiagnostics()
              : AppRoute.Settings()

export const isUiShowcaseRoute = (route: AppRoute): boolean =>
  route._tag === "Ui" ||
  route._tag === "UiSidebar" ||
  route._tag === "UiComposer" ||
  route._tag === "UiDesktopKit" ||
  route._tag === "UiMultiplayer" ||
  isLibraryRoute(route)

/** `/library` and its deep links, `/library/:group/:component/:story`. */
export const isLibraryRoute = (route: AppRoute): boolean =>
  route._tag === "Library" ||
  route._tag === "LibraryGroup" ||
  route._tag === "LibraryComponent" ||
  route._tag === "LibraryStory"

/** The parts of a library deep link. `null` means "the first one". */
export const libraryPropsFromRoute = (
  route: AppRoute
): { readonly group: string | null; readonly component: string | null; readonly story: string | null } => {
  switch (route._tag) {
    case "LibraryGroup":
      return { group: route.params.group, component: null, story: null }
    case "LibraryComponent":
      return { group: route.params.group, component: route.params.component, story: null }
    case "LibraryStory":
      return { group: route.params.group, component: route.params.component, story: route.params.story }
    default:
      return { group: null, component: null, story: null }
  }
}

export const sessionIdFromRoute = (route: AppRoute, fallback: string): string =>
  (route._tag === "Conversation" || route._tag === "LegacyConversation") && route.params.id.length > 0
    ? route.params.id
    : fallback

export const authRedirectPathForRoute = (route: AppRoute): string =>
  route._tag === "Conversation"
    ? `/chat/${encodeURIComponent(route.params.id)}`
    : route._tag === "LegacyConversation"
      ? `/c/${encodeURIComponent(route.params.id)}`
      : route._tag === "Projects"
        ? "/projects"
        : route._tag === "ProjectWorkspace"
          ? `/projects/${encodeURIComponent(route.params.id)}`
          : route._tag === "Teams"
            ? "/teams"
            : route._tag === "TeamDocs"
            ? `/teams/${encodeURIComponent(route.params.teamId)}/docs`
            : route._tag === "TeamDoc"
            ? `/teams/${encodeURIComponent(route.params.teamId)}/docs/${encodeURIComponent(route.params.docId)}`
            : route._tag === "Environments"
              ? "/environments"
              : route._tag === "Settings"
                ? "/settings"
                : route._tag === "SettingsKeybindings"
                  ? "/settings/keybindings"
                  : route._tag === "SettingsAccounts"
                    ? "/settings/accounts"
                    : route._tag === "SettingsNotifications"
                      ? "/settings/notifications"
                      : route._tag === "SettingsVoice"
                        ? "/settings/voice"
                        : route._tag === "SettingsUsage"
                          ? "/settings/usage"
                          : route._tag === "SettingsDiagnostics"
                            ? "/settings/diagnostics"
                            : "/chat"

export const mintFreshSessionId = (): string => {
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID()
  }
  const bytes = new Uint8Array(16)
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

export const AppProps = Schema.Struct({ route: AppRoute })
export type AppProps = typeof AppProps.Type

export const makeInitialAppModel = (route: AppRoute): AppModel => {
  const initialSessionId = sessionIdFromRoute(route, "demo")
  return {
    route,
    theme: "dark" as const,
    sessionId: initialSessionId,
    model: "agent-q/agent-q",
    providerAccountId: null,
    selectedRuntimeId: null,
    harness: null,
    effort: "low",
    gated: false,
    executionMode: "auto" as const,
    dispatchMode: "queue" as const,
    stashEntries: [],
    isMobile: false,
    isUltrawide: false,
    sidebarOpen: true,
    isWide: false,
    threadView: "thread" as const,
    threadViewSplit: false,
    threadDocId: null,
    lastAutoOpenedDocKey: null,
    terminalDrawerOpen: false,
    terminalDrawerHeight: 260,
    previewMiniPlayerOpen: false,
    previewSession: null,
    paletteOpen: false,
    projectOverviewOpen: true,
    projectSettingsOpen: false,
    activeEnvId: null,
    unsavedDraftSessionId: null,
    activeTeamId: null,
    activeProjectId: route._tag === "ProjectWorkspace" ? route.params.id : null,
    invalidations: INITIAL_QUERY_INVALIDATIONS,
    nowMs: 0,
    pendingPrompt: null,
    pendingSteers: [],
    dismissedWorkerError: null,
    dismissedStreamError: null,
    dismissedSuggestionIds: [],
    composerHasError: false,
    voiceState: "off" as const,
    voiceDuplexActive: false,
    voiceLevel: 0,
    voicePartial: "",
    voiceError: null,
    speakingMessageId: null,
    voiceAutoSpeak: false,
    voiceSpeechRate: 1,
    voiceVadSilenceMs: 1200,
    voiceMicrophoneDeviceId: "default",
    voiceSilenceFiltering: true,
    voiceRemoveFillerWords: false,
    voiceCustomDictionary: [],
    activeExternalSession: null,
    resolvedMcpElicitations: {},
    submittingMcpElicitationKey: null,
    mcpElicitationErrors: {},
    pendingDeepLinkThreadId: null,
    outboxOnline: true,
    outboxSyncing: false,
    outboxItems: [],
    activeConversationArchived: false,
    undoToast: null,
    undoBusy: false,
    webUpdate: null,
    activityLogMode: "show_all" as const,
    preZenSidebarOpen: true,
    navTreeOpen: false,
    teamDocTitle: "",
    teamDocSync: "idle" as const,
    teamDocShareOpen: false,
    minimapEnabled: true,
    advancedProjectView: false,
    autoSettleInactiveDays: AUTO_SETTLE_DEFAULT_INACTIVE_DAYS,
    announcerLevel: "status" as const,
    findOpen: false,
    findQuery: "",
    findCaseSensitive: false,
    findActiveIndex: 0,
    scrollToMessageIndex: null,
    activeMinimapMessageId: null,
    announcerPolite: "",
    announcerAssertive: "",
    keybindingOverrides: [],
    focusedLandmark: null,
    mruThreadIds: initialSessionId && initialSessionId !== "demo" ? [initialSessionId] : [],
    mruSwitcherOpen: false,
    mruSwitcherIndex: 0,
    splitThreadId: null,
    btwOpen: false,
    btwQuestion: "",
    btwAnswer: "",
    btwError: "",
    btwLoading: false
  }
}

export const AppSpec = Html.component({
  name: "App",
  props: AppProps,
  model: AppModel,
  message: AppMessage,
  queries: {
    session: {
      query: SessionStream,
      dropPrevious: true,
      args: ({ model }) =>
        isChatRoute(model.route) ? { sessionId: model.sessionId } : undefined,
      onChange: (result) => {
        if (!AsyncResult.isSuccess(result)) return undefined
        const snap = result.value
        const hasExistingThread =
          snap.messages.length > 0 || Boolean(snap.teamId?.trim()) || Boolean(snap.projectId?.trim())
        const sessionTeamId = snap.teamId?.trim() || null
        const sessionProjectId = snap.projectId?.trim() || null
        const last = findLastAssistantMessage(snap.messages)
        const detectedDoc = last ? extractLatestDocFromAssistantMessage(last) : null
        return hasExistingThread || (last !== undefined && last.text.length > 0) || detectedDoc !== null
          ? AppMessage.UpdatedSessionAssistantVoice({
              sessionId: snap.sessionId,
              messageId: last?.id ?? "",
              text: last?.text ?? "",
              complete: last ? !last.streaming : true,
              hasExistingThread,
              sessionTeamId,
              sessionProjectId,
              ...(detectedDoc !== null
                ? {
                    detectedDocId: detectedDoc.docId,
                    detectedDocTeamId: detectedDoc.teamId,
                    detectedDocFromWriteTool: detectedDoc.fromWriteTool
                  }
                : {})
            })
          : undefined
      }
    },
    splitSession: {
      query: SessionStream,
      dropPrevious: true,
      args: ({ model }) =>
        isChatRoute(model.route) && model.splitThreadId !== null
          ? { sessionId: model.splitThreadId }
          : undefined
    },
    environments: {
      query: EnvironmentsQuery,
      args: ({ model }) =>
        isChatWorkspaceRoute(model.route)
          ? { refresh: invalidationToken(model.invalidations, "environments") }
          : undefined
    },
    teams: {
      query: TeamsQuery,
      args: ({ model }) =>
        isChatWorkspaceRoute(model.route)
          ? { refresh: invalidationToken(model.invalidations, "teams") }
          : undefined
    },
    projects: {
      query: ProjectsQuery,
      args: ({ model }) =>
        isChatWorkspaceRoute(model.route)
          ? {
              refresh: invalidationToken(model.invalidations, "projects"),
              teamId: model.activeTeamId
            }
          : undefined
    },
    auth: {
      query: AuthStatusQuery,
      args: ({ model }) =>
        isChatWorkspaceRoute(model.route) || isUiShowcaseRoute(model.route)
          ? { refresh: invalidationToken(model.invalidations, "auth") }
          : undefined
    },
    balance: {
      query: AccountBalancesQuery,
      args: ({ model }) =>
        isChatWorkspaceRoute(model.route)
          ? {
              refresh: invalidationToken(model.invalidations, "balance"),
              teamId: routeTeamIdOf(model.route) ?? model.activeTeamId
            }
          : undefined,
      onChange: (result) =>
        AsyncResult.isSuccess(result) ? AppMessage.SyncedBalanceClock() : undefined
    },
    usage: {
      query: UsageSummaryQuery,
      args: ({ model }) =>
        isChatWorkspaceRoute(model.route)
          ? {
              refresh: invalidationToken(model.invalidations, "balance"),
              teamId: routeTeamIdOf(model.route) ?? model.activeTeamId
            }
          : undefined
    },
    introspect: {
      query: IntrospectQuery,
      args: ({ model }) =>
        isChatWorkspaceRoute(model.route)
          ? { refresh: invalidationToken(model.invalidations, "introspect") }
          : undefined
    },
    mentionWorkspaceTree: {
      query: WorkspaceTreeQuery,
      args: ({ model }) =>
        isChatRoute(model.route) &&
        isBrowserHydrated(model.invalidations) &&
        model.sessionId.length > 0 &&
        model.sessionId !== "demo" &&
        model.sessionId !== model.unsavedDraftSessionId
          ? { sessionId: model.sessionId, dir: "", refresh: 0 }
          : undefined
    },
    mentionConversations: {
      query: ConversationsStreamQuery,
      args: ({ model }) =>
        isChatRoute(model.route) && isBrowserHydrated(model.invalidations)
          ? {
              ...(model.activeTeamId ? { teamId: model.activeTeamId } : {}),
              ...(model.activeProjectId ? { projectId: model.activeProjectId } : {}),
              refresh: invalidationToken(model.invalidations, "sidebar")
            }
          : undefined
    },
    mentionProjectWorkspace: {
      query: ProjectWorkspaceQuery,
      args: ({ model }) =>
        isChatRoute(model.route) &&
        isBrowserHydrated(model.invalidations) &&
        model.activeProjectId !== null
          ? {
              projectId: model.activeProjectId,
              refresh: invalidationToken(model.invalidations, "projects")
            }
          : undefined
    },
    desktopHost: {
      query: DesktopHostStateQuery,
      args: ({ model }) => ({
        refresh: invalidationToken(model.invalidations, "desktop")
      })
    },
    providerAccounts: {
      query: ProviderAccountsQuery,
      args: ({ model }) =>
        isChatWorkspaceRoute(model.route)
          ? { refresh: invalidationToken(model.invalidations, "auth") }
          : undefined
    },
    runtimes: {
      query: RuntimesQuery,
      args: ({ model }) =>
        isChatWorkspaceRoute(model.route)
          ? {
              refresh: invalidationToken(model.invalidations, "auth"),
              teamId: model.activeTeamId
            }
          : undefined
    },
    desktopHosts: {
      query: DesktopHostsQuery,
      args: ({ model }) =>
        isChatWorkspaceRoute(model.route)
          ? { refresh: invalidationToken(model.invalidations, "desktop") }
          : undefined
    },
    platform: {
      query: PlatformCapabilitiesQuery,
      args: () => ({})
    }
  }
})

type AppMakeConfig = Parameters<typeof AppSpec.make>[0]
export type AppUpdateRecord = Extract<AppMakeConfig["update"], { readonly ChangedRoute: unknown }>
export type AppViewFn = AppMakeConfig["view"]
export type AppViewH = Parameters<AppViewFn>[0]

export type AppUpdateCtx<T extends AppMessage["_tag"]> = Parameters<AppUpdateRecord[T]>[0]
export type AppUpdateArg<T extends AppMessage["_tag"]> = Parameters<AppUpdateRecord[T]>[1]

export const routeTeamIdOf = (route: AppRoute): string | undefined =>
  route._tag === "TeamDocs" || route._tag === "TeamDoc" ? route.params.teamId : undefined

export const isTeamContextResolved = (
  model: Pick<AppModel, "route" | "invalidations" | "sessionId" | "unsavedDraftSessionId">,
  teamsResult: AsyncResult.AsyncResult<unknown, unknown>,
  sessionResult: AsyncResult.AsyncResult<{ readonly sessionId: string }, unknown>
): boolean => {
  if (!isBrowserHydrated(model.invalidations)) return false
  const teamsSettled = AsyncResult.isSuccess(teamsResult) || AsyncResult.isFailure(teamsResult)
  if (!teamsSettled) return false
  const awaitingExistingChat =
    model.route._tag === "Conversation" &&
    model.sessionId.length > 0 &&
    model.sessionId !== "demo" &&
    model.unsavedDraftSessionId !== model.sessionId
  if (!awaitingExistingChat) return true
  if (AsyncResult.isFailure(sessionResult)) return true
  return AsyncResult.isSuccess(sessionResult) && sessionResult.value.sessionId === model.sessionId
}

export const resolveDesiredTeamId = (
  model: Pick<AppModel, "route" | "activeTeamId" | "sessionId" | "unsavedDraftSessionId">,
  snapshot: {
    readonly sessionId: string
    readonly messages: ReadonlyArray<unknown>
    readonly teamId?: string | null | undefined
  } | null
): string | null => {
  const fromRoute = routeTeamIdOf(model.route)
  if (fromRoute !== undefined) return fromRoute
  const isExistingLoadedChat =
    isChatRoute(model.route) &&
    snapshot !== null &&
    snapshot.sessionId === model.sessionId &&
    model.unsavedDraftSessionId !== model.sessionId &&
    (snapshot.messages.length > 0 || Boolean(snapshot.teamId?.trim()))
  if (isExistingLoadedChat) {
    return snapshot!.teamId?.trim() || null
  }
  return model.activeTeamId
}

export const computeTeamSwitchReset = (
  model: Pick<AppModel, "activeTeamId" | "sessionId" | "route">,
  nextTeamId: string | null
): {
  readonly patch: Partial<AppModel>
  readonly nextRoute: AppRoute | null
} => {
  if (nextTeamId === model.activeTeamId) {
    return { patch: {}, nextRoute: null }
  }
  const nextSessionId = mintFreshSessionId()
  const nextRoute: AppRoute | null = isChatRoute(model.route)
    ? AppRoute.Conversation({ params: { id: nextSessionId } })
    : model.route._tag === "ProjectWorkspace"
      ? AppRoute.Projects()
      : model.route._tag === "TeamDocs" || model.route._tag === "TeamDoc"
        ? nextTeamId !== null
          ? AppRoute.TeamDocs({ params: { teamId: nextTeamId } })
          : AppRoute.Conversation({ params: { id: nextSessionId } })
        : null
  return {
    patch: {
      sessionId: nextSessionId,
      unsavedDraftSessionId: nextSessionId,
      pendingPrompt: null,
      activeConversationArchived: false,
      activeExternalSession: null
    },
    nextRoute
  }
}

export const defineAppUpdateHandlers = <
  const H extends {
    readonly [K in keyof H]: K extends AppMessage["_tag"]
      ? ($: AppUpdateCtx<K>, msg: AppUpdateArg<K>) => ReturnType<AppUpdateRecord[K]>
      : never
  }
>(
  handlers: H
): H => handlers
