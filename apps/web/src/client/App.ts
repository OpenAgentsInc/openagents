import { Command, Component, Mount, Router, Subscription, UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { isAdminEmail } from "@openagentsinc/shared/admin.ts"
import { generateFallbackPromptSuggestions } from "../acp/normalizer.ts"
import { inferWorkspaceMode } from "@openagentsinc/shared/briefings.ts"
import {
  PinnedReferenceTab,
  pinReferenceTab,
  readLocalPinnedReferenceTabs,
  RightPanelTabKind,
  unpinReferenceTab,
  writeLocalPinnedReferenceTabs
} from "@openagentsinc/shared/right-panel.ts"
import {
  buildPromptHistoryEntries,
  ComposerDispatchMode,
  ComposerSlashCommandName,
  PromptStashEntry,
  readLocalDispatchMode,
  readLocalPromptStash,
  type ComposerMentionFile,
  type ComposerMentionPr,
  type ComposerMentionThread
} from "@openagentsinc/shared/composer.ts"
import {
  builtInEnvironments,
  DEFAULT_PREBAKED_REPOS,
  ensureBuiltInEnvironments,
  EnvironmentRepo,
  filterEnvironmentsForContext,
  isBuiltInEnvironmentId,
  resolveActiveEnvironment,
  type SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { AppUpdateState, formatAppVersionLabel } from "@openagentsinc/shared/app-update.ts"
import { startWebUpdateWatcher } from "./services/WebUpdateWatcher.ts"
import {
  askWebBtwInference,
  compactWebConversation,
  copyTextToClipboard,
  downloadJsonFile,
  formatWebTranscriptMarkdown,
  type WebTranscriptMessage
} from "./services/WebIdeBridge.ts"
import { parseOpenAgentsDeepLink } from "@openagentsinc/shared/mobile-notifications.ts"
import { IntrospectSessionRecord } from "@openagentsinc/shared/introspect.ts"
import {
  detectDomFocusContext,
  focusWorkspaceLandmarkInDom,
  matchKeybindingCommand,
  nextWorkspaceLandmark,
  readLocalKeybindingOverrides,
  recordMruThread,
  resolveKeybindings,
  stepMruIndex,
  threadJumpIndexFromCommand,
  writeLocalKeybindingOverrides,
  type KeybindingContext,
  type WorkspaceLandmark
} from "@openagentsinc/shared/keybindings.ts"
import {
  MANAGED_PROVIDER_ACCOUNT_ID,
  providerDisplayName
} from "@openagentsinc/shared/provider-accounts.ts"
import { ProviderHarnessSchema } from "@openagentsinc/shared/provider-adapter.ts"
import { PreviewSessionSnapshotSchema } from "@openagentsinc/shared/preview-schema.ts"
import {
  ActivityLogDisplayMode,
  AUTO_SETTLE_DEFAULT_INACTIVE_DAYS,
  findMatchesInMessages,
  nextActivityLogMode,
  readLocalActivityLogMode,
  readLocalAnnouncerLevel,
  readLocalAutoSettleDays,
  readLocalMinimapEnabled,
  ScreenReaderAnnouncerLevel,
  ThreadUndoToastState,
  UNDO_TOAST_DURATION_MS,
  writeLocalActivityLogMode,
  writeLocalAnnouncerLevel,
  writeLocalAutoSettleDays,
  writeLocalMinimapEnabled
} from "@openagentsinc/shared/thread-hygiene.ts"
import { estimateSessionContextPct, formatUsdSpend } from "@openagentsinc/shared/usage.ts"
import {
  ContextChipRecord,
  FileAttachmentRef,
  ImageAttachment,
  type ChatMessage
} from "@openagentsinc/shared/wire.ts"
import { McpElicitationResolvedState, OfflineOutboxIndicator, ThreadActivityAnnouncer, ThreadDetailsCard, ThreadFindBar } from "@openagentsinc/ui/ai"
import { OAVoiceState, agentRuntimeToComposerOption } from "@openagentsinc/ui/composer"
import { dispatchComposerContextChip, dispatchComposerPrefill } from "@openagentsinc/ui/composer/prosemirror"
import { UiThemeMode } from "@openagentsinc/ui/contracts"
import { Icon } from "@openagentsinc/ui/icons"
import { Alert, Badge, Button, ButtonLink, CopyButton, Dialog, EmptyMessage, Input, LoadingIndicator, Select, StatusDot, UndoToast } from "@openagentsinc/ui/primitives"
import { LazyTerminalWorkspace } from "@openagentsinc/ui/terminal"
import { ApplyThemeCommand, readStoredThemeMode, resolveTheme, ThemeProvider, ThemeToggle } from "@openagentsinc/ui/tokens"
import { KeybindingOverrideEntry, PreviewMiniPlayer, ServiceRail, ServiceRailButton, SidebarBackdrop } from "@openagentsinc/ui/workbench"
import { AgentRuntimeKind } from "@openagentsinc/shared/agent-runtimes.ts"
import {
  CallMcpAppToolCommand,
  CommandAck,
  CreateConversationAck,
  CreateConversationCommand,
  FocusComposerCommand,
  HandoffTargetCommand,
  LogoutCommand,
  MultiModelLaunchedSessionSchema,
  NavigateLocationCommand,
  OpenExternalLinkCommand,
  PersistWorkspaceContextCommand,
  PrefillComposerCommand,
  ResetCloudSyncCommand,
  RespondMcpElicitationCommand,
  StartTurnCommand,
  SteerCommand,
  SwitchProviderCommand,
  SwitchRuntimeCommand
} from "./commands/SessionCommands.ts"
import { ApprovalCard } from "./components/ApprovalCard.ts"
import { CommandPalette, PaletteActionId } from "./components/CommandPalette.ts"
import { Composer } from "./components/Composer.ts"
import { ErrorBanner } from "@openagentsinc/ui/ai"
import { ExternalSessionView } from "./components/ExternalSessionView.ts"
import {
  MruThreadSwitcher,
  type MruThreadSwitcherItem
} from "@openagentsinc/ui/workbench"
import {
  InspectorPane,
  InspectorTab,
  RightPanelOpenRequest
} from "./components/InspectorPane.ts"
import { Sidebar } from "./components/Sidebar.ts"
import { renderTodosPanel } from "@openagentsinc/ui/ai"
import { renderEmptyHero, renderTranscript } from "@openagentsinc/ui/ai"
import { ClaimCreditsPage } from "./pages/ClaimCreditsPage.ts"
import { EnvironmentsPage } from "./pages/EnvironmentsPage.ts"
import { HOME_RELEASE_VERSION, HomePage } from "./pages/HomePage.ts"
import { IssuesInboxPage } from "./pages/IssuesInboxPage.ts"
import { LoginPage } from "./pages/LoginPage.ts"
import { ProjectsPage } from "./pages/ProjectsPage.ts"
import { ProjectWorkspacePage } from "./pages/ProjectWorkspacePage.ts"
import {
  PublicProjectDetailPage,
  PublicProjectsDirectoryPage,
  PublicTeamPage
} from "./pages/PublicProjectsPage.ts"
import { PullRequestsInboxPage } from "./pages/PullRequestsInboxPage.ts"
import {
  formatUsdMicros,
  SettingsPage,
  SettingsSection
} from "./pages/SettingsPage.ts"
import { TeamsPage } from "./pages/TeamsPage.ts"
import {
  ENABLE_TEAMS_AND_PROJECTS_UI,
  ENABLE_WEB_EXTENDED_WORKSPACE_UI
} from "@openagentsinc/shared/workspace-flags.ts"
import { UiComposerPage, UiDesktopKitPage, UiShowcase, UiSidebarShowcase } from "@openagentsinc/ui/showcase"
import {
  DesktopCommandAck,
  DesktopHostStateQuery,
  PickFolderAck,
  PickLocalFolderCommand
} from "./queries/DesktopQueries.ts"
import { ProviderAccountsQuery } from "./queries/ProviderAccountQueries.ts"
import { RuntimesQuery } from "./queries/RuntimeQueries.ts"
import { SessionStream } from "./queries/SessionStream.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  classifyWorkspaceQueryFailure,
  type ClassifiedWorkspaceFailure,
  type CloudAccessState,
  ConversationsStreamQuery,
  DesktopHostsQuery,
  EnvironmentsQuery,
  IntrospectQuery,
  ProjectsQuery,
  ProjectWorkspaceQuery,
  TeamsQuery,
  UsageSummaryQuery,
  WorkspaceTreeQuery
} from "./queries/WorkspaceQueries.ts"
import { isDesktopHost, subscribeDesktopEvents } from "./services/DesktopBridge.ts"
import {
  readSessionEnvHint,
  readWorkspaceContextHint
} from "./services/LocalCache.ts"
import {
  isMobileHost,
  subscribeMobileEvents,
  triggerMobileHaptic
} from "./services/MobileBridge.ts"
import {
  getDefaultOfflineOutbox,
  OutboxEntrySummary
} from "./services/OfflineOutbox.ts"
import {
  mergeDesktopHostCapabilities,
  PlatformCapabilities,
  PlatformCapabilitiesQuery
} from "./services/PlatformCapabilities.ts"
import { voiceService } from "./services/VoiceService.ts"

const findLastAssistantMessage = (
  messages: ReadonlyArray<ChatMessage>
): ChatMessage | undefined => {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]!.role === "assistant") return messages[i]
  }
  return undefined
}

export const ExecutionMode = Schema.Literals(["ask", "plan", "auto"])
export type ExecutionMode = typeof ExecutionMode.Type

const PendingUserPrompt = Schema.Struct({
  sessionId: Schema.String,
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(ImageAttachment)),
  fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
  contextChips: Schema.optional(Schema.Array(ContextChipRecord)),
  minCount: Schema.Number
})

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
  inspectorOpen: Schema.Boolean,
  threadDetailsOpen: Schema.Boolean,
  inspectorTab: InspectorTab,
  inspectorFileTarget: Schema.NullOr(Schema.String),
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
  envRefresh: Schema.Number,
  teamsRefresh: Schema.Number,
  projectsRefresh: Schema.Number,
  authRefresh: Schema.Number,
  balanceRefresh: Schema.Number,
  nowMs: Schema.Number,
  introspectRefresh: Schema.Number,
  sidebarRefresh: Schema.Number,
  desktopRefresh: Schema.Number,
  pendingPrompt: Schema.NullOr(PendingUserPrompt),
  pendingSteers: Schema.Array(PendingUserPrompt),
  dismissedWorkerError: Schema.NullOr(Schema.String),
  dismissedStreamError: Schema.NullOr(Schema.String),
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
  // Thread Hygiene, Multi-Tab Right Panel, Timeline Navigation & Keybindings
  activeConversationArchived: Schema.Boolean,
  undoToast: Schema.NullOr(ThreadUndoToastState),
  undoBusy: Schema.Boolean,
  webUpdate: Schema.NullOr(AppUpdateState),
  rightPanelOpenRequest: Schema.NullOr(RightPanelOpenRequest),
  rightPanelRequestSeq: Schema.Number,
  rightPanelReopenNonce: Schema.Number,
  activityLogMode: ActivityLogDisplayMode,
  preZenSidebarOpen: Schema.Boolean,
  preZenInspectorOpen: Schema.Boolean,
  minimapEnabled: Schema.Boolean,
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
  // Browser-grade tab ergonomics (#56 / ADE-8)
  mruThreadIds: Schema.Array(Schema.String),
  mruSwitcherOpen: Schema.Boolean,
  mruSwitcherIndex: Schema.Number,
  pinnedReferenceTabs: Schema.Array(PinnedReferenceTab),
  activePinnedRefId: Schema.NullOr(Schema.String),
  splitThreadId: Schema.NullOr(Schema.String),
  // Quick Side Question (/btw) modal parity with Desktop & Mobile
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
    isUltrawide: Schema.optional(Schema.Boolean)
  },
  ChangedViewport: {
    isMobile: Schema.Boolean,
    isUltrawide: Schema.optional(Schema.Boolean)
  },
  ToggledTheme: {},
  SelectedTheme: { theme: UiThemeMode },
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
  ToggledInspector: {},
  ToggledThreadDetails: {},
  RequestedDetailsHandoff: {
    target: Schema.Literals(["cloud", "desktop"]),
    desktopHostId: Schema.optional(Schema.String)
  },
  SettledDetailsHandoff: { result: CommandAck },
  SelectedInspectorTab: { tab: InspectorTab },
  ToggledTerminalDrawer: {},
  ResizedTerminalDrawer: { height: Schema.Number },
  SentDrawerTerminalSelection: {
    terminalId: Schema.String,
    terminalLabel: Schema.String,
    text: Schema.String,
    lineStart: Schema.Number,
    lineEnd: Schema.Number
  },
  OpenedDrawerFileLink: { path: Schema.String },
  DockedTerminalToInspector: {},
  ToggledFloatingPreview: {
    floating: Schema.Boolean,
    session: Schema.NullOr(PreviewSessionSnapshotSchema)
  },
  UpdatedPreviewSession: { session: Schema.NullOr(PreviewSessionSnapshotSchema) },
  ExpandedMiniPlayer: {},
  ClosedMiniPlayer: {},
  ToggledMiniPlayerControl: {},
  OpenedPalette: {},
  ClosedPalette: {},
  ToggledPalette: {},
  OpenedChat: {},
  OpenedClaimCredits: {},
  OpenedChatWithPrompt: { prompt: Schema.String },
  OpenedEnvironments: {},
  OpenedTeams: {},
  OpenedProjects: {},
  OpenedPullRequests: {},
  OpenedIssues: {},
  RequestedPickFolder: {},
  SettledPickFolder: { result: PickFolderAck },
  RequestedDesktopSignIn: {},
  SettledDesktopLogin: {},
  SettledDesktopAction: { result: DesktopCommandAck },
  RefreshedDesktopHost: {},
  ReceivedDesktopMenuAction: { action: Schema.String },
  OpenedProjectWorkspace: { projectId: Schema.String },
  ToggledProjectOverview: {},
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
  OpenedRightPanelTabRequest: {
    kind: RightPanelTabKind,
    prompt: Schema.optional(Schema.String),
    title: Schema.optional(Schema.String),
    filePath: Schema.optional(Schema.String)
  },
  RequestedReopenClosedRightPanelTab: {},
  PromotedSideChatConversation: { conversationId: Schema.String },
  OpenedFindInThread: {},
  ClosedFindInThread: {},
  ChangedFindQuery: { query: Schema.String },
  ToggledFindCaseSensitive: {},
  MovedFindMatch: { delta: Schema.Number, totalMatches: Schema.Number, targetMessageIndex: Schema.optional(Schema.Number) },
  JumpedMinimapMessage: { messageId: Schema.String, messageIndex: Schema.Number },
  ChangedActivityLogMode: { mode: ActivityLogDisplayMode },
  ToggledZenMode: {},
  CycledActivityLogMode: {},
  ChangedMinimapEnabled: { enabled: Schema.Boolean },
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
  UpdatedSessionAssistantVoice: { sessionId: Schema.String, messageId: Schema.String, text: Schema.String, complete: Schema.Boolean },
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
  // Browser-grade tab ergonomics (#56 / ADE-8)
  CycledMruSwitcher: { delta: Schema.Literals([1, -1]) },
  HighlightedMruIndex: { index: Schema.Number },
  CommittedMruSwitcher: { id: Schema.optional(Schema.String) },
  CancelledMruSwitcher: {},
  PinnedInspectorReferenceTab: { entry: PinnedReferenceTab },
  UnpinnedInspectorReferenceTab: { pinId: Schema.String },
  SelectedPinnedReferenceTab: { pinId: Schema.NullOr(Schema.String) },
  ToggledSplitThreadCompare: {},
  SelectedSplitThread: { threadId: Schema.String },
  SwappedSplitThreads: {},
  ClosedSplitThread: {},
  // Quick Side Question (/btw) & Desktop-parity session utilities
  OpenedBtw: {},
  ClosedBtw: {},
  ChangedBtwQuestion: { value: Schema.String },
  RequestedSubmitBtw: {},
  SettledBtw: { ok: Schema.Boolean, answer: Schema.String, error: Schema.String },
  InsertedBtwAnswer: {},
  SettledSessionUtility: { ok: Schema.Boolean, message: Schema.String }
})
export type AppMessage = typeof AppMessage.Type

const ExpireUndoToastCmd = Command.make(
  "openagents/ExpireUndoToast",
  { args: { toastId: Schema.String }, mode: "switch" },
  ({ toastId }) =>
    Effect.sleep(`${UNDO_TOAST_DURATION_MS} millis`).pipe(
      Effect.as(AppMessage.ExpiredUndoToast({ toastId }))
    )
)

const UndoThreadActionCmd = Command.make(
  "openagents/UndoThreadAction",
  { args: { toast: ThreadUndoToastState }, mode: "queue" },
  ({ toast }) =>
    Effect.promise(async () => {
      try {
        const id = encodeURIComponent(toast.conversationId)
        let url = `/api/v1/conversations/${id}/meta`
        let method: "PATCH" | "POST" = "PATCH"
        let payload: Record<string, unknown> = {}
        switch (toast.action) {
          case "settle":
            url = `/api/sessions/${id}/settle`
            method = "POST"
            payload = { settled: false }
            break
          case "unsettle":
            url = `/api/sessions/${id}/settle`
            method = "POST"
            payload = { settled: true }
            break
          case "snooze":
            url = `/api/sessions/${id}/snooze`
            method = "POST"
            payload =
              toast.previousSnoozedUntilMs !== undefined && toast.previousSnoozedUntilMs !== null
                ? { untilMs: toast.previousSnoozedUntilMs }
                : { wake: true }
            break
          case "wake":
            url = `/api/sessions/${id}/snooze`
            method = "POST"
            payload =
              toast.previousSnoozedUntilMs !== undefined && toast.previousSnoozedUntilMs !== null
                ? { untilMs: toast.previousSnoozedUntilMs }
                : { preset: "1h" }
            break
          case "archive":
            url = `/api/sessions/${id}/archive`
            method = "POST"
            payload = { archived: false }
            break
          case "unarchive":
            url = `/api/sessions/${id}/archive`
            method = "POST"
            payload = { archived: true }
            break
          case "pin":
            payload = { pinned: false }
            break
          case "unpin":
            payload = { pinned: true }
            break
          case "delete":
            url = `/api/sessions/${id}/archive`
            method = "POST"
            payload = { archived: false }
            break
        }
        const res = await fetch(url, {
          method,
          headers: { "content-type": "application/json", accept: "application/json" },
          credentials: "same-origin",
          body: JSON.stringify(payload)
        })
        if (!res.ok) {
          return AppMessage.CompletedUndoToast({
            ok: false,
            message: `Undo failed (${res.status})`
          })
        }
        return AppMessage.CompletedUndoToast({
          ok: true,
          message: `Undid action on "${toast.title}".`
        })
      } catch (err) {
        return AppMessage.CompletedUndoToast({
          ok: false,
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

const ForkConversationCmd = Command.make(
  "openagents/ForkConversation",
  {
    args: {
      sessionId: Schema.String,
      messageId: Schema.optional(Schema.String),
      turnId: Schema.optional(Schema.String)
    },
    mode: "queue"
  },
  ({ sessionId, messageId, turnId }) =>
    Effect.promise(async () => {
      try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/fork`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            ...(messageId ? { messageId } : {}),
            ...(turnId ? { turnId } : {})
          })
        })
        const body = (await res.json().catch(() => ({}))) as {
          readonly conversation?: { readonly id?: string; readonly title?: string }
          readonly error?: string
        }
        if (!res.ok || !body.conversation?.id) {
          return AppMessage.SettledForkConversation({
            ok: false,
            conversationId: null,
            message: body.error || `Fork failed (${res.status})`
          })
        }
        return AppMessage.SettledForkConversation({
          ok: true,
          conversationId: body.conversation.id,
          message: `Forked conversation "${body.conversation.title ?? body.conversation.id}".`
        })
      } catch (err) {
        return AppMessage.SettledForkConversation({
          ok: false,
          conversationId: null,
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

const PostThreadHygieneCmd = Command.make(
  "openagents/PostThreadHygiene",
  {
    args: {
      url: Schema.String,
      bodyJson: Schema.String,
      successMessage: Schema.String
    },
    mode: "queue"
  },
  ({ url, bodyJson, successMessage }) =>
    Effect.promise(async () => {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          credentials: "same-origin",
          body: bodyJson
        })
        if (!res.ok) {
          return AppMessage.CompletedThreadHygieneRequest({
            ok: false,
            message: `Action failed (${res.status})`
          })
        }
        return AppMessage.CompletedThreadHygieneRequest({
          ok: true,
          message: successMessage
        })
      } catch (err) {
        return AppMessage.CompletedThreadHygieneRequest({
          ok: false,
          message: err instanceof Error ? err.message : String(err)
        })
      }
    })
)

const FocusLandmarkCmd = Command.make(
  "openagents/FocusLandmark",
  { args: { landmark: Schema.String }, mode: "switch" },
  ({ landmark }) =>
    Effect.sync(() => {
      focusWorkspaceLandmarkInDom(landmark as WorkspaceLandmark)
      return Component.noop
    })
)

const FocusFindInputCmd = Command.make(
  "openagents/FocusFindInput",
  { mode: "switch" },
  () =>
    Effect.sync(() => {
      if (typeof document !== "undefined") {
        const apply = () => {
          const el = document.querySelector<HTMLInputElement>("[data-testid=\"thread-find-input\"]")
          el?.focus()
          el?.select()
        }
        apply()
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(apply)
      }
      return Component.noop
    })
)

const overridesArrayToRecord = (
  entries: ReadonlyArray<KeybindingOverrideEntry>
): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const e of entries) out[e.command] = e.key
  return out
}

const overridesRecordToArray = (
  record: Readonly<Record<string, string>>
): Array<KeybindingOverrideEntry> =>
  Object.entries(record).map(([command, key]) => ({ command, key }))

const isChatRoute = (route: AppRoute): boolean =>
  route._tag === "ChatIndex" ||
  route._tag === "Conversation" ||
  route._tag === "LegacyConversation"

const isChatWorkspaceRoute = (route: AppRoute): boolean =>
  isChatRoute(route) ||
  route._tag === "Projects" ||
  route._tag === "ProjectWorkspace" ||
  route._tag === "PullRequests" ||
  route._tag === "Issues" ||
  route._tag === "Teams" ||
  route._tag === "Environments" ||
  route._tag === "Settings" ||
  route._tag === "SettingsKeybindings" ||
  route._tag === "SettingsAccounts" ||
  route._tag === "SettingsNotifications" ||
  route._tag === "SettingsVoice" ||
  route._tag === "SettingsUsage" ||
  route._tag === "SettingsDiagnostics"

const settingsSectionFromRoute = (route: AppRoute): SettingsSection | null =>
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

const routeForSettingsSection = (section: SettingsSection): AppRoute =>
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

const isUiShowcaseRoute = (route: AppRoute): boolean =>
  route._tag === "Ui" ||
  route._tag === "UiSidebar" ||
  route._tag === "UiComposer" ||
  route._tag === "UiDesktopKit"

const sessionIdFromRoute = (route: AppRoute, fallback: string): string =>
  (route._tag === "Conversation" || route._tag === "LegacyConversation") && route.params.id.length > 0
    ? route.params.id
    : fallback

const mintFreshSessionId = (): string => {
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

const FALLBACK_ENVIRONMENTS: ReadonlyArray<SandboxEnvironment> = builtInEnvironments(0)

const getAccountInitials = (who: string): string => {
  const cleaned = who.trim()
  if (cleaned.length === 0) return "OA"
  const parts = cleaned.split(/[\s@._-]+/).filter((p) => p.length > 0)
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase()
  }
  return cleaned.slice(0, 2).toUpperCase()
}

const hydrateBrowserQueriesSubscription = Subscription.make(
  "openagents/AppHydrateBrowserQueries",
  Stream.callback<AppMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof window === "undefined") return undefined
        const isMobileNow = () => window.innerWidth < 768
        const isUltrawideNow = () => window.innerWidth >= 1600
        Queue.offerUnsafe(
          queue,
          AppMessage.HydratedBrowser({
            isMobile: isMobileNow(),
            isUltrawide: isUltrawideNow()
          })
        )
        const onResize = () => {
          Queue.offerUnsafe(
            queue,
            AppMessage.ChangedViewport({
              isMobile: isMobileNow(),
              isUltrawide: isUltrawideNow()
            })
          )
        }
        window.addEventListener("resize", onResize)
        if (typeof window.matchMedia !== "function") {
          return () => {
            window.removeEventListener("resize", onResize)
          }
        }
        const mql = window.matchMedia("(max-width: 767px)")
        const onChange = (e: MediaQueryListEvent) => {
          Queue.offerUnsafe(
            queue,
            AppMessage.ChangedViewport({
              isMobile: e.matches,
              isUltrawide: isUltrawideNow()
            })
          )
        }
        mql.addEventListener("change", onChange)
        const ultrawideMql = window.matchMedia("(min-width: 1600px)")
        const onUltrawideChange = (e: MediaQueryListEvent) => {
          Queue.offerUnsafe(
            queue,
            AppMessage.ChangedViewport({
              isMobile: isMobileNow(),
              isUltrawide: e.matches
            })
          )
        }
        ultrawideMql.addEventListener("change", onUltrawideChange)
        const schemeMql = window.matchMedia("(prefers-color-scheme: light)")
        const onSchemeChange = () => {
          if (
            typeof document !== "undefined" &&
            document.documentElement.getAttribute("data-theme-mode") === "system"
          ) {
            const nextResolved = schemeMql.matches ? "light" : "dark"
            document.documentElement.setAttribute("data-theme", nextResolved)
            document.documentElement.style.colorScheme = nextResolved
          }
        }
        schemeMql.addEventListener("change", onSchemeChange)
        return () => {
          window.removeEventListener("resize", onResize)
          mql.removeEventListener("change", onChange)
          ultrawideMql.removeEventListener("change", onUltrawideChange)
          schemeMql.removeEventListener("change", onSchemeChange)
        }
      }),
      (cleanup) =>
        Effect.sync(() => {
          cleanup?.()
        })
    )
  )
)

const desktopBridgeEventsSubscription = Subscription.make(
  "openagents/DesktopBridgeEvents",
  Stream.callback<AppMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (!isDesktopHost()) return undefined
        return subscribeDesktopEvents((ev) => {
          if (ev.topic === "window.fullscreenChanged" && typeof document !== "undefined") {
            const payload =
              typeof ev.payload === "object" && ev.payload !== null
                ? (ev.payload as Record<string, unknown>)
                : null
            if (payload?.["fullscreen"] === true) {
              document.documentElement.setAttribute("data-desktop-fullscreen", "true")
            } else {
              document.documentElement.removeAttribute("data-desktop-fullscreen")
            }
            Queue.offerUnsafe(queue, AppMessage.RefreshedDesktopHost())
            return
          }
          if (
            ev.topic === "psionic.updated" ||
            ev.topic === "runs.listChanged" ||
            ev.topic === "workspace.folderChanged" ||
            ev.topic === "sessions.updated" ||
            ev.topic === "introspect.updated"
          ) {
            Queue.offerUnsafe(queue, AppMessage.RefreshedDesktopHost())
            return
          }
          if (ev.topic === "account.changed") {
            Queue.offerUnsafe(queue, AppMessage.ChangedDesktopAccount())
            return
          }
          if (ev.topic === "usage.updated") {
            Queue.offerUnsafe(queue, AppMessage.RefreshedAuth())
            Queue.offerUnsafe(queue, AppMessage.RefreshedBalance())
            Queue.offerUnsafe(queue, AppMessage.RefreshedDesktopHost())
            return
          }
          if (ev.topic === "menu.action") {
            const payload =
              typeof ev.payload === "object" && ev.payload !== null
                ? (ev.payload as Record<string, unknown>)
                : null
            const action = typeof payload?.["action"] === "string" ? payload["action"] : ""
            if (action.length > 0) {
              Queue.offerUnsafe(queue, AppMessage.ReceivedDesktopMenuAction({ action }))
            }
          }
        })
      }),
      (cleanup) =>
        Effect.sync(() => {
          cleanup?.()
        })
    )
  )
)

const mobileBridgeEventsSubscription = Subscription.make(
  "openagents/MobileBridgeEvents",
  Stream.callback<AppMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (!isMobileHost()) return undefined
        return subscribeMobileEvents((ev) => {
          const payload =
            typeof ev.payload === "object" && ev.payload !== null
              ? (ev.payload as Record<string, unknown>)
              : null
          if (ev.topic === "mobile.openConversation") {
            const id = typeof payload?.["id"] === "string" ? payload["id"].trim() : ""
            if (id.length > 0) {
              Queue.offerUnsafe(queue, AppMessage.SelectedConversation({ id }))
            }
            return
          }
          if (ev.topic === "mobile.newChat") {
            Queue.offerUnsafe(queue, AppMessage.ExecutedPaletteAction({ action: "new-chat" }))
            return
          }
          if (ev.topic === "mobile.prefillPrompt") {
            const text = typeof payload?.["text"] === "string" ? payload["text"] : ""
            if (text.length > 0) {
              Queue.offerUnsafe(queue, AppMessage.EditedPrompt({ text }))
            }
            return
          }
          if (ev.topic === "mobile.accountChanged") {
            Queue.offerUnsafe(queue, AppMessage.RefreshedAuth())
            Queue.offerUnsafe(queue, AppMessage.RefreshedBalance())
            return
          }
          if (ev.topic === "mobile.openEnvironments") {
            Queue.offerUnsafe(queue, AppMessage.OpenedEnvironments())
            return
          }
          if (ev.topic === "mobile.openUsage") {
            Queue.offerUnsafe(queue, AppMessage.OpenedSettings({ section: "usage" }))
            return
          }
          if (ev.topic === "mobile.openNotifications") {
            Queue.offerUnsafe(queue, AppMessage.OpenedSettings({ section: "notifications" }))
            return
          }
          if (ev.topic === "mobile.openDeepLink") {
            const url = typeof payload?.["url"] === "string" ? payload["url"].trim() : ""
            if (url.length > 0) {
              Queue.offerUnsafe(queue, AppMessage.OpenedDeepLink({ url }))
            }
            return
          }
          if (ev.topic === "mobile.openSettings") {
            Queue.offerUnsafe(queue, AppMessage.OpenedSettings({ section: "general" }))
          }
        })
      }),
      (cleanup) =>
        Effect.sync(() => {
          cleanup?.()
        })
    )
  )
)

const offlineOutboxSubscription = Subscription.make(
  "openagents/AppOfflineOutbox",
  Stream.callback<AppMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof window === "undefined") return undefined
        const outbox = getDefaultOfflineOutbox()
        const emitSnap = () => {
          const snap = outbox.getSnapshot()
          Queue.offerUnsafe(
            queue,
            AppMessage.ReceivedOutboxSnapshot({
              online: snap.online,
              syncing: snap.syncing,
              items: [...snap.summaries]
            })
          )
        }
        emitSnap()
        return outbox.subscribe((snap) => {
          Queue.offerUnsafe(
            queue,
            AppMessage.ReceivedOutboxSnapshot({
              online: snap.online,
              syncing: snap.syncing,
              items: [...snap.summaries]
            })
          )
        })
      }),
      (cleanup) =>
        Effect.sync(() => {
          cleanup?.()
        })
    )
  )
)

const FlushOfflineOutboxCommand = Command.make(
  "openagents/AppFlushOutbox",
  { mode: "switch" },
  () =>
    Effect.promise(async () => {
      await getDefaultOfflineOutbox().flush({ forceRetry: true })
      return Component.noop
    })
)

const RetryOfflineOutboxItemCommand = Command.make(
  "openagents/AppRetryOutboxItem",
  { args: { id: Schema.String }, mode: "queue" },
  ({ id }) =>
    Effect.promise(async () => {
      await getDefaultOfflineOutbox().retryEntry(id)
      return Component.noop
    })
)

const DiscardOfflineOutboxItemCommand = Command.make(
  "openagents/AppDiscardOutboxItem",
  { args: { id: Schema.String }, mode: "queue" },
  ({ id }) =>
    Effect.promise(async () => {
      await getDefaultOfflineOutbox().discardEntry(id)
      return Component.noop
    })
)

const voiceEventsSubscription = Subscription.make(
  "openagents/VoiceEvents",
  Stream.callback<AppMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof window === "undefined") return undefined
        const pushSnap = () => {
          const snap = voiceService.getSnapshot()
          Queue.offerUnsafe(
            queue,
            AppMessage.ReceivedVoiceSnapshot({
              state: snap.state,
              duplexActive: snap.duplexActive,
              level: snap.level,
              partial: snap.partial,
              error: snap.error,
              speakingMessageId: snap.speakingMessageId,
              autoSpeak: snap.settings.autoSpeak,
              speechRate: snap.settings.speechRate,
              vadSilenceCommitMs: snap.settings.vadSilenceCommitMs,
              microphoneDeviceId: snap.settings.microphoneDeviceId,
              silenceFiltering: snap.settings.silenceFiltering,
              removeFillerWords: snap.settings.removeFillerWords,
              customDictionary: [...snap.settings.customDictionary]
            })
          )
        }
        pushSnap()
        void voiceService.syncFromHost()
        return voiceService.subscribe((ev) => {
          if (ev.kind === "snapshot") {
            Queue.offerUnsafe(
              queue,
              AppMessage.ReceivedVoiceSnapshot({
                state: ev.snapshot.state,
                duplexActive: ev.snapshot.duplexActive,
                level: ev.snapshot.level,
                partial: ev.snapshot.partial,
                error: ev.snapshot.error,
                speakingMessageId: ev.snapshot.speakingMessageId,
                autoSpeak: ev.snapshot.settings.autoSpeak,
                speechRate: ev.snapshot.settings.speechRate,
                vadSilenceCommitMs: ev.snapshot.settings.vadSilenceCommitMs,
                microphoneDeviceId: ev.snapshot.settings.microphoneDeviceId,
                silenceFiltering: ev.snapshot.settings.silenceFiltering,
                removeFillerWords: ev.snapshot.settings.removeFillerWords,
                customDictionary: [...ev.snapshot.settings.customDictionary]
              })
            )
            return
          }
          if (ev.kind === "final") {
            Queue.offerUnsafe(queue, AppMessage.ReceivedVoiceFinalTranscript({ text: ev.text }))
            return
          }
          if (ev.kind === "autoSubmit") {
            Queue.offerUnsafe(queue, AppMessage.ReceivedVoiceAutoSubmit({ text: ev.text }))
          }
        })
      }),
      (cleanup) =>
        Effect.sync(() => {
          cleanup?.()
        })
    )
  )
)

const ToggleDictationCommand = Command.make(
  "openagents/VoiceToggleDictation",
  { mode: "switch" },
  () =>
    Effect.promise(async () => {
      await voiceService.toggleDictation()
      return Component.noop
    })
)

const ToggleLiveVoiceCommand = Command.make(
  "openagents/VoiceToggleLive",
  { mode: "switch" },
  () =>
    Effect.promise(async () => {
      await voiceService.toggleDuplex()
      return Component.noop
    })
)

const StopVoiceCommand = Command.make(
  "openagents/VoiceStopAll",
  { mode: "switch" },
  () =>
    Effect.promise(async () => {
      await voiceService.stopAll()
      return Component.noop
    })
)

const SpeakMessageCommand = Command.make(
  "openagents/VoiceSpeakMessage",
  { args: { messageId: Schema.String, text: Schema.String }, mode: "switch" },
  ({ messageId, text }) =>
    Effect.promise(async () => {
      await voiceService.speakText(text, messageId)
      return Component.noop
    })
)

const FeedVoiceAssistantStreamCommand = Command.make(
  "openagents/VoiceFeedAssistantStream",
  { args: { itemId: Schema.String, fullText: Schema.String, complete: Schema.Boolean }, mode: "queue" },
  ({ itemId, fullText, complete }) =>
    Effect.sync(() => {
      if (typeof window !== "undefined") voiceService.feedAssistantStream(itemId, fullText, complete)
      return Component.noop
    })
)

const SaveVoiceSettingsCommand = Command.make(
  "openagents/VoiceSaveSettings",
  {
    args: {
      autoSpeak: Schema.optional(Schema.Boolean),
      speechRate: Schema.optional(Schema.Number),
      vadSilenceCommitMs: Schema.optional(Schema.Number),
      microphoneDeviceId: Schema.optional(Schema.String),
      silenceFiltering: Schema.optional(Schema.Boolean),
      removeFillerWords: Schema.optional(Schema.Boolean),
      customDictionary: Schema.optional(Schema.Array(Schema.String)),
      feedItemId: Schema.optional(Schema.String),
      feedFullText: Schema.optional(Schema.String),
      feedComplete: Schema.optional(Schema.Boolean)
    },
    mode: "switch"
  },
  (s) =>
    Effect.promise(async () => {
      await voiceService.saveSettings({
        ...(s.autoSpeak !== undefined ? { autoSpeak: s.autoSpeak } : {}),
        ...(s.speechRate !== undefined ? { speechRate: s.speechRate } : {}),
        ...(s.vadSilenceCommitMs !== undefined ? { vadSilenceCommitMs: s.vadSilenceCommitMs } : {}),
        ...(s.microphoneDeviceId !== undefined ? { microphoneDeviceId: s.microphoneDeviceId } : {}),
        ...(s.silenceFiltering !== undefined ? { silenceFiltering: s.silenceFiltering } : {}),
        ...(s.removeFillerWords !== undefined ? { removeFillerWords: s.removeFillerWords } : {}),
        ...(s.customDictionary !== undefined ? { customDictionary: s.customDictionary } : {})
      })
      if (s.feedItemId && s.feedFullText && typeof window !== "undefined") {
        voiceService.feedAssistantStream(s.feedItemId, s.feedFullText, Boolean(s.feedComplete))
      }
      return Component.noop
    })
)

const SendDrawerSelectionCommand = Command.make(
  "openagents/SendDrawerSelectionToComposer",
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

const ToggleMiniPlayerControlCommand = Command.make(
  "openagents/ToggleMiniPlayerControl",
  {
    args: {
      sessionId: Schema.String,
      previewId: Schema.String,
      takeControl: Schema.Boolean
    },
    mode: "switch"
  },
  ({ sessionId, previewId, takeControl }) =>
    Effect.promise(async () => {
      try {
        const res = await fetch(
          `/api/preview/sessions/${encodeURIComponent(previewId)}/action`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              sessionId,
              action: takeControl
                ? { type: "take_control", controllerId: "ui" }
                : { type: "release_control", controllerId: "ui" }
            })
          }
        )
        const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
        if (res.ok && json["session"] && typeof json["session"] === "object") {
          return AppMessage.UpdatedPreviewSession({
            session: json["session"] as typeof PreviewSessionSnapshotSchema.Type
          })
        }
      } catch {
        // best-effort live sync
      }
      return Component.noop
    })
)

const AskWebBtwCmd = Command.make(
  "openagents/AskWebBtw",
  { args: { question: Schema.String, model: Schema.String }, mode: "switch" },
  ({ question, model }) =>
    Effect.promise(async () => {
      const res = await askWebBtwInference(question, model)
      return res.ok
        ? AppMessage.SettledBtw({ ok: true, answer: res.answer, error: "" })
        : AppMessage.SettledBtw({ ok: false, answer: "", error: res.error })
    })
)

const WebTranscriptMsgArg = Schema.Struct({
  id: Schema.String,
  role: Schema.String,
  text: Schema.String
})

const CompactWebSessionCmd = Command.make(
  "openagents/CompactWebSession",
  {
    args: {
      model: Schema.String,
      messages: Schema.Array(WebTranscriptMsgArg)
    },
    mode: "switch"
  },
  ({ model, messages }) =>
    Effect.promise(async () => {
      const res = await compactWebConversation(messages as ReadonlyArray<WebTranscriptMessage>, model)
      if (!res.ok) {
        return AppMessage.SettledSessionUtility({ ok: false, message: res.error })
      }
      const copied = await copyTextToClipboard(res.summary)
      return AppMessage.SettledSessionUtility({
        ok: true,
        message: copied
          ? "Compacted session context — handoff summary copied to clipboard."
          : "Compacted session context."
      })
    })
)

const ExportWebTranscriptCmd = Command.make(
  "openagents/ExportWebTranscript",
  {
    args: {
      sessionId: Schema.String,
      model: Schema.String,
      messages: Schema.Array(WebTranscriptMsgArg)
    },
    mode: "switch"
  },
  ({ sessionId, model, messages }) =>
    Effect.promise(async () => {
      if (messages.length === 0) {
        return AppMessage.SettledSessionUtility({
          ok: false,
          message: "No messages in this conversation to copy yet."
        })
      }
      const md = formatWebTranscriptMarkdown(
        sessionId,
        model,
        messages as ReadonlyArray<WebTranscriptMessage>
      )
      const copied = await copyTextToClipboard(md)
      return AppMessage.SettledSessionUtility({
        ok: copied,
        message: copied
          ? "Copied conversation transcript Markdown to clipboard."
          : "Clipboard permission unavailable."
      })
    })
)

const ExportWebDiagnosticsCmd = Command.make(
  "openagents/ExportWebDiagnostics",
  {
    args: {
      sessionId: Schema.String,
      model: Schema.String,
      executionMode: Schema.String,
      messageCount: Schema.Number
    },
    mode: "switch"
  },
  ({ sessionId, model, executionMode, messageCount }) =>
    Effect.promise(async () => {
      const payload = JSON.stringify(
        {
          app: "OpenAgents Web",
          origin: typeof window !== "undefined" ? window.location.origin : "",
          sessionId,
          model,
          executionMode,
          messageCount,
          exportedAt: new Date().toISOString()
        },
        null,
        2
      )
      if (downloadJsonFile("openagents-web-diagnostics.json", payload)) {
        return AppMessage.SettledSessionUtility({
          ok: true,
          message: "Downloaded openagents-web-diagnostics.json."
        })
      }
      const copied = await copyTextToClipboard(payload)
      return AppMessage.SettledSessionUtility({
        ok: copied,
        message: copied ? "Copied diagnostics JSON to clipboard." : "Could not export diagnostics."
      })
    })
)

const AttachTerminalDrawerResize = Mount.makeStream(
  "AttachTerminalDrawerResize",
  { args: { currentHeight: Schema.Number } },
  (node: HTMLElement, initialArgs) =>
    Stream.callback<number>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let activePointer: number | null = null
          let startY = 0
          let startHeight = initialArgs.currentHeight

          const onPointerDown = (ev: PointerEvent) => {
            if (ev.button !== 0) return
            ev.preventDefault()
            activePointer = ev.pointerId
            startY = ev.clientY
            const drawer = node.parentElement
            startHeight = drawer ? drawer.getBoundingClientRect().height : startHeight
            node.setPointerCapture(ev.pointerId)
          }

          const onPointerMove = (ev: PointerEvent) => {
            if (activePointer !== ev.pointerId) return
            const deltaY = startY - ev.clientY
            const nextHeight = Math.max(160, Math.min(640, Math.round(startHeight + deltaY)))
            Queue.offerUnsafe(queue, nextHeight)
          }

          const onPointerUp = (ev: PointerEvent) => {
            if (activePointer !== ev.pointerId) return
            activePointer = null
            if (node.hasPointerCapture(ev.pointerId)) {
              node.releasePointerCapture(ev.pointerId)
            }
          }

          node.addEventListener("pointerdown", onPointerDown)
          node.addEventListener("pointermove", onPointerMove)
          node.addEventListener("pointerup", onPointerUp)
          node.addEventListener("pointercancel", onPointerUp)
          return () => {
            node.removeEventListener("pointerdown", onPointerDown)
            node.removeEventListener("pointermove", onPointerMove)
            node.removeEventListener("pointerup", onPointerUp)
            node.removeEventListener("pointercancel", onPointerUp)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

const RedirectToLogin = Html.component({
  name: "RedirectToLogin",
  props: Schema.Struct({ nextPath: Schema.String }),
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  subscriptions: ({ props }) => [
    Subscription.make(
      `openagents/RedirectToLogin:${props.nextPath}`,
      Stream.callback<never>(() =>
        Effect.sync(() => {
          if (typeof window !== "undefined") {
            const target = `/login?next=${encodeURIComponent(props.nextPath || "/chat")}`
            window.location.replace(target)
          }
        })
      )
    )
  ],
  update: ($) => $.model,
  view: (h) =>
    h.main
      .class("lw-page")
      .attrs({ "data-testid": "auth-redirect-screen" })
      .children(
        h.p.class("lw-sub").children("Redirecting to log in…")
      )
})

interface ThreadJumpCandidate {
  readonly id: string
  readonly title: string
  readonly pinned?: boolean | undefined
  readonly archived?: boolean | undefined
  readonly parentConversationId?: string | null | undefined
  readonly workspace?: string | undefined
}

const orderThreadsForDirectJump = (
  conversations: ReadonlyArray<ThreadJumpCandidate>
): Array<ThreadJumpCandidate> => {
  const visible = conversations.filter(
    (c) => !c.archived && !c.parentConversationId
  )
  const pinned = visible.filter((c) => Boolean(c.pinned))
  const unpinned = visible.filter((c) => !c.pinned)
  return [...pinned, ...unpinned]
}

const buildMruSwitcherItems = (
  mruThreadIds: ReadonlyArray<string>,
  currentSessionId: string,
  conversations: ReadonlyArray<ThreadJumpCandidate>
): Array<MruThreadSwitcherItem> => {
  const ordered = orderThreadsForDirectJump(conversations)
  const byId = new Map<string, ThreadJumpCandidate>()
  const slotById = new Map<string, number>()
  ordered.forEach((conv, idx) => {
    byId.set(conv.id, conv)
    if (idx < 9) slotById.set(conv.id, idx + 1)
  })
  for (const conv of conversations) {
    if (!byId.has(conv.id)) byId.set(conv.id, conv)
  }

  const normalizedMru =
    currentSessionId.trim().length > 0 && currentSessionId !== "demo"
      ? recordMruThread(mruThreadIds, currentSessionId)
      : [...mruThreadIds]

  const seen = new Set<string>()
  const items: Array<MruThreadSwitcherItem> = []
  const pushId = (id: string) => {
    if (id.length === 0 || id === "demo" || seen.has(id)) return
    seen.add(id)
    const conv = byId.get(id)
    const slot = slotById.get(id)
    items.push({
      id,
      title:
        conv?.title && conv.title.trim().length > 0
          ? conv.title.trim()
          : `Thread ${id.slice(0, 8)}`,
      ...(conv?.workspace ? { detail: conv.workspace } : {}),
      ...(id === currentSessionId ? { active: true } : {}),
      ...(conv?.pinned ? { pinned: true } : {}),
      ...(slot !== undefined ? { shortcutSlot: slot } : {})
    })
  }

  for (const id of normalizedMru) pushId(id)
  for (const conv of ordered) pushId(conv.id)
  return items
}

const pickDefaultSplitThreadId = (
  currentSessionId: string,
  mruThreadIds: ReadonlyArray<string>,
  conversations: ReadonlyArray<ThreadJumpCandidate>
): string | null => {
  for (const id of mruThreadIds) {
    if (id.length > 0 && id !== "demo" && id !== currentSessionId) return id
  }
  const ordered = orderThreadsForDirectJump(conversations)
  for (const conv of ordered) {
    if (conv.id !== currentSessionId) return conv.id
  }
  return null
}

const mruControlReleaseSubscription = Subscription.make(
  "openagents/MruControlRelease",
  Stream.callback<AppMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (typeof document === "undefined") return undefined
        const onKeyUp = (ev: KeyboardEvent) => {
          if (ev.key === "Control") {
            Queue.offerUnsafe(queue, AppMessage.CommittedMruSwitcher({}))
          }
        }
        document.addEventListener("keyup", onKeyUp)
        return () => {
          document.removeEventListener("keyup", onKeyUp)
        }
      }),
      (cleanup) =>
        Effect.sync(() => {
          cleanup?.()
        })
    )
  )
)

const webUpdateWatcherSubscription = Subscription.make(
  "openagents/WebUpdateWatcher",
  Stream.callback<AppMessage>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const handle = startWebUpdateWatcher((state) => {
          Queue.offerUnsafe(queue, AppMessage.WebUpdateChanged({ state }))
        })
        return () => handle.stop()
      }),
      (cleanup) => Effect.sync(cleanup)
    )
  )
)

export const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: AppModel,
  message: AppMessage,
  queries: {
    session: {
      query: SessionStream,
      dropPrevious: true,
      args: ({ model }) => (isChatRoute(model.route) ? { sessionId: model.sessionId } : undefined),
      onChange: (result) => {
        if (!AsyncResult.isSuccess(result)) return undefined
        const last = findLastAssistantMessage(result.value.messages)
        return last && last.text.length > 0
          ? AppMessage.UpdatedSessionAssistantVoice({ sessionId: result.value.sessionId, messageId: last.id, text: last.text, complete: !last.streaming })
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
        isChatWorkspaceRoute(model.route) ? { refresh: model.envRefresh } : undefined
    },
    teams: {
      query: TeamsQuery,
      args: ({ model }) =>
        isChatWorkspaceRoute(model.route) ? { refresh: model.teamsRefresh } : undefined
    },
    projects: {
      query: ProjectsQuery,
      args: ({ model }) =>
        isChatWorkspaceRoute(model.route)
          ? { refresh: model.projectsRefresh, teamId: model.activeTeamId }
          : undefined
    },
    auth: {
      query: AuthStatusQuery,
      args: ({ model }) =>
        isChatWorkspaceRoute(model.route) || isUiShowcaseRoute(model.route)
          ? { refresh: model.authRefresh }
          : undefined
    },
    balance: {
      query: AccountBalancesQuery,
      args: ({ model }) =>
        isChatWorkspaceRoute(model.route) ? { refresh: model.balanceRefresh } : undefined,
      onChange: (result) =>
        AsyncResult.isSuccess(result) ? AppMessage.SyncedBalanceClock() : undefined
    },
    usage: {
      query: UsageSummaryQuery,
      args: ({ model }) =>
        isChatWorkspaceRoute(model.route) ? { refresh: model.balanceRefresh } : undefined
    },
    introspect: {
      query: IntrospectQuery,
      args: ({ model }) =>
        isChatWorkspaceRoute(model.route) ? { refresh: model.introspectRefresh } : undefined
    },
    mentionWorkspaceTree: {
      query: WorkspaceTreeQuery,
      args: ({ model }) =>
        isChatRoute(model.route) &&
        model.authRefresh > 0 &&
        model.sessionId.length > 0 &&
        model.sessionId !== "demo" &&
        model.sessionId !== model.unsavedDraftSessionId
          ? { sessionId: model.sessionId, dir: "", refresh: 0 }
          : undefined
    },
    mentionConversations: {
      query: ConversationsStreamQuery,
      args: ({ model }) =>
        isChatRoute(model.route) && model.authRefresh > 0
          ? {
              ...(model.activeTeamId ? { teamId: model.activeTeamId } : {}),
              ...(model.activeProjectId ? { projectId: model.activeProjectId } : {}),
              refresh: model.sidebarRefresh
            }
          : undefined
    },
    mentionProjectWorkspace: {
      query: ProjectWorkspaceQuery,
      args: ({ model }) =>
        isChatRoute(model.route) && model.authRefresh > 0 && model.activeProjectId !== null
          ? { projectId: model.activeProjectId, refresh: model.projectsRefresh }
          : undefined
    },
    desktopHost: {
      query: DesktopHostStateQuery,
      args: ({ model }) => ({ refresh: model.desktopRefresh })
    },
    providerAccounts: {
      query: ProviderAccountsQuery,
      args: ({ model }) =>
        isChatWorkspaceRoute(model.route) ? { refresh: model.authRefresh } : undefined
    },
    runtimes: {
      query: RuntimesQuery,
      args: ({ model }) =>
        isChatWorkspaceRoute(model.route)
          ? { refresh: model.authRefresh, teamId: model.activeTeamId }
          : undefined
    },
    desktopHosts: {
      query: DesktopHostsQuery,
      args: ({ model }) =>
        isChatWorkspaceRoute(model.route) ? { refresh: model.desktopRefresh } : undefined
    },
    platform: {
      query: PlatformCapabilitiesQuery,
      args: () => ({})
    }
  }
}).make({
  init: ($) => ({
    route: $.props.route,
    theme: "dark" as const,
    sessionId: sessionIdFromRoute($.props.route, "demo"),
    model: "google/gemini-4-neon",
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
    inspectorOpen: false,
    threadDetailsOpen: true,
    inspectorTab: "diffs" as const,
    inspectorFileTarget: null,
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
    activeProjectId:
      $.props.route._tag === "ProjectWorkspace" ? $.props.route.params.id : null,
    envRefresh: 0,
    teamsRefresh: 0,
    projectsRefresh: 0,
    authRefresh: 0,
    balanceRefresh: 0,
    nowMs: 0,
    introspectRefresh: 0,
    sidebarRefresh: 0,
    desktopRefresh: 0,
    pendingPrompt: null,
    pendingSteers: [],
    dismissedWorkerError: null,
    dismissedStreamError: null,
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
    rightPanelOpenRequest: null,
    rightPanelRequestSeq: 0,
    rightPanelReopenNonce: 0,
    activityLogMode: "show_all" as const,
    preZenSidebarOpen: true,
    preZenInspectorOpen: false,
    minimapEnabled: true,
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
    mruThreadIds: (() => {
      const initialId = sessionIdFromRoute($.props.route, "demo")
      return initialId && initialId !== "demo" ? [initialId] : []
    })(),
    mruSwitcherOpen: false,
    mruSwitcherIndex: 0,
    pinnedReferenceTabs: [],
    activePinnedRefId: null,
    splitThreadId: null,
    btwOpen: false,
    btwQuestion: "",
    btwAnswer: "",
    btwError: "",
    btwLoading: false
  }),
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route })),
    hydrateBrowserQueriesSubscription,
    desktopBridgeEventsSubscription,
    mobileBridgeEventsSubscription,
    offlineOutboxSubscription,
    voiceEventsSubscription,
    webUpdateWatcherSubscription,
    ...(model.mruSwitcherOpen ? [mruControlReleaseSubscription] : []),
    HtmlSubscription.onDocument(
      "keydown",
      ({ key, meta, ctrl, alt, shift, composing }) => {
        if (composing) return undefined
        if ((meta || ctrl) && shift && !alt && key.toLowerCase() === "k") {
          return AppMessage.OpenedBtw()
        }
        if (model.btwOpen) {
          if (key === "Escape") {
            return AppMessage.ClosedBtw()
          }
          return undefined
        }
        if (model.mruSwitcherOpen) {
          if (key === "Escape") {
            return AppMessage.CancelledMruSwitcher()
          }
          if (key === "Enter") {
            return AppMessage.CommittedMruSwitcher({})
          }
          if (key === "ArrowDown" || (ctrl && key.toLowerCase() === "tab" && !shift)) {
            return AppMessage.CycledMruSwitcher({ delta: 1 })
          }
          if (key === "ArrowUp" || (ctrl && key.toLowerCase() === "tab" && shift)) {
            return AppMessage.CycledMruSwitcher({ delta: -1 })
          }
          return undefined
        }
        const resolvedBindings = resolveKeybindings(
          overridesArrayToRecord(model.keybindingOverrides)
        )
        const domCtx = detectDomFocusContext()
        const ctx: KeybindingContext = {
          ...domCtx,
          threadOpen: isChatWorkspaceRoute(model.route),
          rightPanelOpen: model.inspectorOpen,
          paletteOpen: model.paletteOpen,
          modalOpen: model.paletteOpen || model.mruSwitcherOpen || model.btwOpen,
          findBarOpen: model.findOpen,
          zenMode: model.activityLogMode === "zen",
          undoAvailable: model.undoToast !== null
        }
        const matched = matchKeybindingCommand(
          { key, metaKey: meta, ctrlKey: ctrl, altKey: alt, shiftKey: shift },
          resolvedBindings,
          ctx
        )
        if (matched !== null) {
          return AppMessage.DispatchedKeybindingCommand({ command: matched })
        }
        return undefined
      },
      { preventDefault: true }
    )
  ],
  update: {
    ChangedRoute: ($, { route }) => {
      const nextSessionId = sessionIdFromRoute(route, $.model.sessionId)
      const nextProjectId =
        route._tag === "ProjectWorkspace"
          ? route.params.id
          : $.model.activeProjectId
      const projectChanged = nextProjectId !== $.model.activeProjectId
      const nextMru =
        isChatRoute(route) && nextSessionId.length > 0 && nextSessionId !== "demo"
          ? recordMruThread($.model.mruThreadIds, nextSessionId)
          : $.model.mruThreadIds
      return $.evolve({
        route,
        sessionId: nextSessionId,
        mruThreadIds: nextMru,
        ...(nextSessionId === $.model.splitThreadId ? { splitThreadId: null } : {}),
        activeProjectId: nextProjectId,
        ...(projectChanged ? { activeEnvId: null } : {}),
        projectSettingsOpen:
          route._tag === "ProjectWorkspace" ? $.model.projectSettingsOpen : false,
        pendingPrompt:
          nextSessionId === $.model.sessionId ? $.model.pendingPrompt : null,
        pendingSteers:
          nextSessionId === $.model.sessionId ? $.model.pendingSteers : [],
        dismissedWorkerError:
          nextSessionId === $.model.sessionId ? $.model.dismissedWorkerError : null,
        dismissedStreamError:
          nextSessionId === $.model.sessionId ? $.model.dismissedStreamError : null,
        composerHasError:
          nextSessionId === $.model.sessionId ? $.model.composerHasError : false,
        inspectorFileTarget:
          nextSessionId === $.model.sessionId ? $.model.inspectorFileTarget : null,
        resolvedMcpElicitations:
          nextSessionId === $.model.sessionId ? $.model.resolvedMcpElicitations : {},
        submittingMcpElicitationKey:
          nextSessionId === $.model.sessionId ? $.model.submittingMcpElicitationKey : null,
        mcpElicitationErrors:
          nextSessionId === $.model.sessionId ? $.model.mcpElicitationErrors : {}
      })
    },
    HydratedBrowser: ($, { isMobile, isUltrawide }) => {
      const ultrawide = Boolean(isUltrawide)
      const nowMs = Date.now()
      if ($.model.authRefresh !== 0) return $.evolve({ isMobile, isUltrawide: ultrawide, nowMs })
      const savedCtx = readWorkspaceContextHint()
      const routeProjectId =
        $.model.route._tag === "ProjectWorkspace" ? $.model.route.params.id : null
      const needsFreshChatId =
        $.model.route._tag === "ChatIndex" &&
        (!$.model.sessionId || $.model.sessionId === "demo")
      const nextSessionId = needsFreshChatId ? mintFreshSessionId() : $.model.sessionId
      const savedTheme = readStoredThemeMode()
      const hydratedMru =
        nextSessionId.length > 0 && nextSessionId !== "demo"
          ? recordMruThread($.model.mruThreadIds, nextSessionId)
          : $.model.mruThreadIds
      const evolved = $.evolve({
        ...(needsFreshChatId ? { sessionId: nextSessionId, unsavedDraftSessionId: nextSessionId } : {}),
        ...(savedTheme !== null ? { theme: savedTheme } : {}),
        mruThreadIds: hydratedMru,
        pinnedReferenceTabs: readLocalPinnedReferenceTabs(),
        authRefresh: 1,
        balanceRefresh: 1,
        nowMs,
        envRefresh: 1,
        teamsRefresh: 1,
        projectsRefresh: 1,
        introspectRefresh: 1,
        sidebarRefresh: 1,
        desktopRefresh: 1,
        dispatchMode: readLocalDispatchMode(),
        stashEntries: [...readLocalPromptStash()],
        activityLogMode: readLocalActivityLogMode(),
        minimapEnabled: readLocalMinimapEnabled(),
        autoSettleInactiveDays: readLocalAutoSettleDays(),
        announcerLevel: readLocalAnnouncerLevel(),
        keybindingOverrides: overridesRecordToArray(readLocalKeybindingOverrides()),
        activeTeamId: savedCtx.activeTeamId,
        activeProjectId: routeProjectId ?? savedCtx.activeProjectId,
        activeEnvId:
          readSessionEnvHint(nextSessionId) ??
          (routeProjectId === null ? (savedCtx.activeEnvId ?? null) : null),
        isMobile,
        isUltrawide: ultrawide,
        sidebarOpen: isMobile ? false : $.model.sidebarOpen,
        projectOverviewOpen: isMobile ? false : $.model.projectOverviewOpen
      })
      const withTheme = savedTheme !== null
        ? evolved.run(ApplyThemeCommand.make({ theme: savedTheme }))
        : evolved
      return needsFreshChatId
        ? withTheme.run(
          Command.map(
            Router.push(AppRoute, AppRoute.Conversation({ params: { id: nextSessionId } })),
            () => Component.noop
          )
        )
        : withTheme
    },
    ChangedViewport: ($, { isMobile, isUltrawide }) =>
      $.evolve({
        isMobile,
        ...(isUltrawide !== undefined ? { isUltrawide } : {}),
        ...(isMobile && !$.model.isMobile ? { sidebarOpen: false } : {})
      }),
    ToggledTheme: ($) => {
      const next = resolveTheme($.model.theme) === "dark" ? ("light" as const) : ("dark" as const)
      return $.evolve({ theme: next }).run(ApplyThemeCommand.make({ theme: next }))
    },
    SelectedTheme: ($, { theme }) =>
      $.evolve({ theme }).run(ApplyThemeCommand.make({ theme })),
    SelectedModel: ($, { model, providerAccountId, harness, runtimeId, hasMessages }) => {
      const nextModel = model === "local" ? "" : model
      const nextRuntimeId = runtimeId ?? null
      const runtimeChanged = nextRuntimeId !== $.model.selectedRuntimeId
      const changed =
        nextModel !== $.model.model ||
        runtimeChanged ||
        (providerAccountId !== undefined && providerAccountId !== $.model.providerAccountId)
      const evolved = $.evolve({
        model: nextModel,
        selectedRuntimeId: nextRuntimeId,
        ...(providerAccountId !== undefined ? { providerAccountId } : {}),
        ...(harness !== undefined ? { harness } : {})
      })
      if (
        hasMessages === true &&
        runtimeChanged &&
        nextRuntimeId !== null &&
        nextRuntimeId.length > 0 &&
        $.model.sessionId.length > 0
      ) {
        return evolved.run(
          Command.map(
            SwitchRuntimeCommand.make({
              sessionId: $.model.sessionId,
              targetRuntimeId: nextRuntimeId,
              ...(nextModel.length > 0 ? { targetModel: nextModel } : {}),
              targetEffort: $.model.effort
            }),
            (result) => AppMessage.SettledProviderSwitch({ result })
          )
        )
      }
      if (hasMessages === true && changed && nextModel.length > 0 && $.model.sessionId.length > 0) {
        return evolved.run(
          Command.map(
            SwitchProviderCommand.make({
              sessionId: $.model.sessionId,
              model: nextModel,
              ...(providerAccountId !== undefined ? { providerAccountId } : {}),
              ...(harness !== undefined ? { harness } : {}),
              effort: $.model.effort
            }),
            (result) => AppMessage.SettledProviderSwitch({ result })
          )
        )
      }
      return evolved
    },
    SettledProviderSwitch: ($, { result }) =>
      result._tag === "Ok"
        ? $.evolve({ sidebarRefresh: $.model.sidebarRefresh + 1 })
        : $.model,
    LaunchedMultiModelSessions: ($, { sessions }) => {
      const first = sessions[0]
      if (!first) {
        return $.evolve({ sidebarRefresh: $.model.sidebarRefresh + 1 })
      }
      const second = sessions[1]
      const nextRoute = AppRoute.Conversation({ params: { id: first.sessionId } })
      let nextMru = $.model.mruThreadIds
      for (let i = sessions.length - 1; i >= 0; i -= 1) {
        nextMru = recordMruThread(nextMru, sessions[i]!.sessionId)
      }
      return $.evolve({
        route: nextRoute,
        sessionId: first.sessionId,
        mruThreadIds: nextMru,
        ...(second && $.model.isUltrawide ? { splitThreadId: second.sessionId } : {}),
        sidebarRefresh: $.model.sidebarRefresh + 1,
        pendingPrompt: null,
        pendingSteers: []
      }).run(Command.map(Router.push(AppRoute, nextRoute), () => Component.noop))
    },
    HandedOffSessionTarget: ($) =>
      $.evolve({ sidebarRefresh: $.model.sidebarRefresh + 1 }),
    SelectedEffort: ($, { effort }) => $.evolve({ effort }),
    SelectedMode: ($, { mode }) => {
      if (mode === "ask" || mode === "plan" || mode === "auto") {
        const fullAuto = mode === "auto"
        return $.evolve({
          executionMode: mode,
          gated: !fullAuto
        })
      }
      return $.model
    },
    ToggledGated: ($) => {
      const nextGated = !$.model.gated
      return $.evolve({
        gated: nextGated,
        executionMode: nextGated ? "ask" : "auto"
      })
    },
    ToggledSidebar: ($) => {
      const nextOpen = !$.model.sidebarOpen
      return $.evolve({
        sidebarOpen: nextOpen,
        ...(nextOpen && $.model.isMobile ? { inspectorOpen: false } : {})
      })
    },
    ClosedSidebar: ($) => $.evolve({ sidebarOpen: false }),
    ToggledInspector: ($) => {
      const nextOpen = !$.model.inspectorOpen
      return $.evolve({
        inspectorOpen: nextOpen,
        ...(nextOpen && $.model.isMobile ? { sidebarOpen: false } : {})
      })
    },
    ToggledThreadDetails: ($) =>
      $.evolve({
        threadDetailsOpen: !$.model.threadDetailsOpen
      }),
    RequestedDetailsHandoff: ($, { target, desktopHostId }) =>
      $.run(
        Command.map(
          HandoffTargetCommand.make({
            sessionId: $.model.sessionId,
            target,
            ...(desktopHostId !== undefined ? { desktopHostId } : {})
          }),
          (result) => AppMessage.SettledDetailsHandoff({ result })
        )
      ),
    SettledDetailsHandoff: ($, { result }) =>
      result._tag === "Ok"
        ? $.evolve({
            sidebarRefresh: $.model.sidebarRefresh + 1,
            announcerPolite: "Updated thread execution target."
          })
        : $.evolve({
            announcerAssertive: result.message
          }),
    SelectedInspectorTab: ($, { tab }) =>
      $.evolve({
        inspectorOpen: true,
        inspectorTab: tab,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }),
    ToggledTerminalDrawer: ($) =>
      $.evolve({
        terminalDrawerOpen: !$.model.terminalDrawerOpen
      }),
    ResizedTerminalDrawer: ($, { height }) =>
      $.evolve({
        terminalDrawerHeight: Math.max(160, Math.min(640, Math.round(height)))
      }),
    SentDrawerTerminalSelection: ($, payload) =>
      $.run(SendDrawerSelectionCommand.make(payload)),
    OpenedDrawerFileLink: ($, { path }) =>
      $.evolve({
        inspectorOpen: true,
        inspectorTab: "files",
        inspectorFileTarget: path
      }),
    DockedTerminalToInspector: ($) =>
      $.evolve({
        terminalDrawerOpen: false,
        inspectorOpen: true,
        inspectorTab: "terminal"
      }),
    ToggledFloatingPreview: ($, { floating, session }) =>
      $.evolve({
        previewMiniPlayerOpen: floating && session !== null,
        previewSession: session,
        ...(floating && session !== null ? { inspectorOpen: false } : {})
      }),
    UpdatedPreviewSession: ($, { session }) =>
      $.evolve({
        previewSession: session,
        ...(session === null ? { previewMiniPlayerOpen: false } : {})
      }),
    ExpandedMiniPlayer: ($) =>
      $.evolve({
        previewMiniPlayerOpen: false,
        inspectorOpen: true,
        inspectorTab: "preview"
      }),
    ClosedMiniPlayer: ($) => $.evolve({ previewMiniPlayerOpen: false }),
    ToggledMiniPlayerControl: ($) => {
      const current = $.model.previewSession
      if (!current) return $.model
      const takeControl = current.controlOwner !== "human"
      const optimistic: typeof PreviewSessionSnapshotSchema.Type = {
        ...current,
        controlOwner: takeControl ? "human" : "agent",
        controllerId: takeControl ? "ui" : null,
        controlGeneration: current.controlGeneration + 1,
        updatedAtMs: Date.now()
      }
      return $.evolve({ previewSession: optimistic }).run(
        ToggleMiniPlayerControlCommand.make({
          sessionId: $.model.sessionId,
          previewId: current.id,
          takeControl
        })
      )
    },
    OpenedPalette: ($) =>
      $.evolve({
        paletteOpen: true,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }),
    ClosedPalette: ($) => $.evolve({ paletteOpen: false }),
    ToggledPalette: ($) =>
      $.evolve({
        paletteOpen: !$.model.paletteOpen,
        ...(!$.model.paletteOpen && $.model.isMobile ? { sidebarOpen: false } : {})
      }),
    OpenedClaimCredits: ($) =>
      $.evolve({
        paletteOpen: false,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(Command.map(Router.push(AppRoute, AppRoute.Claim()), () => Component.noop)),
    OpenedChat: ($) => {
      const minted = !($.model.sessionId && $.model.sessionId !== "demo")
      const nextSessionId = minted ? mintFreshSessionId() : $.model.sessionId
      const target = AppRoute.Conversation({ params: { id: nextSessionId } })
      return $.evolve({
        sessionId: nextSessionId,
        ...(minted ? { unsavedDraftSessionId: nextSessionId } : {}),
        mruThreadIds: recordMruThread($.model.mruThreadIds, nextSessionId),
        activeExternalSession: null,
        paletteOpen: false,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(
        Command.map(Router.push(AppRoute, target), () => Component.noop)
      )
    },
    OpenedChatWithPrompt: ($, { prompt }) => {
      const target = AppRoute.ChatIndex()
      return $.evolve({
        activeExternalSession: null,
        paletteOpen: false,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(
        Command.map(Router.push(AppRoute, target), () => Component.noop),
        PrefillComposerCommand.make({ text: prompt })
      )
    },
    OpenedEnvironments: ($) =>
      $.evolve({
        paletteOpen: false,
        envRefresh: $.model.envRefresh + 1,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(
        Command.map(Router.push(AppRoute, AppRoute.Environments()), () => Component.noop)
      ),
    OpenedTeams: ($) =>
      $.evolve({
        paletteOpen: false,
        teamsRefresh: $.model.teamsRefresh + 1,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(
        Command.map(Router.push(AppRoute, AppRoute.Teams()), () => Component.noop)
      ),
    OpenedProjects: ($) =>
      $.evolve({
        paletteOpen: false,
        projectSettingsOpen: false,
        projectsRefresh: $.model.projectsRefresh + 1,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(
        Command.map(Router.push(AppRoute, AppRoute.Projects()), () => Component.noop)
      ),
    OpenedPullRequests: ($) =>
      $.evolve({
        paletteOpen: false,
        projectSettingsOpen: false,
        projectsRefresh: $.model.projectsRefresh + 1,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(
        Command.map(Router.push(AppRoute, AppRoute.PullRequests()), () => Component.noop)
      ),
    OpenedIssues: ($) =>
      $.evolve({
        paletteOpen: false,
        projectSettingsOpen: false,
        projectsRefresh: $.model.projectsRefresh + 1,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(
        Command.map(Router.push(AppRoute, AppRoute.Issues()), () => Component.noop)
      ),
    RequestedPickFolder: ($) =>
      $.evolve({ paletteOpen: false }).run(
        Command.map(PickLocalFolderCommand.make({}), (result) =>
          AppMessage.SettledPickFolder({ result })
        )
      ),
    SettledPickFolder: ($, { result }) =>
      result._tag === "Picked"
        ? $.evolve({
          desktopRefresh: $.model.desktopRefresh + 1,
          envRefresh: $.model.envRefresh + 1,
          sidebarRefresh: $.model.sidebarRefresh + 1
        })
        : $.model,
    RequestedDesktopSignIn: ($) =>
      $.evolve({
        paletteOpen: false,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(
        Command.map(Router.push(AppRoute, AppRoute.Login()), () => Component.noop)
      ),
    SettledDesktopLogin: ($) => {
      const minted = !($.model.sessionId && $.model.sessionId !== "demo")
      const nextSessionId = minted ? mintFreshSessionId() : $.model.sessionId
      const target = AppRoute.Conversation({ params: { id: nextSessionId } })
      return $.evolve({
        sessionId: nextSessionId,
        ...(minted ? { unsavedDraftSessionId: nextSessionId } : {}),
        authRefresh: $.model.authRefresh + 1,
        projectsRefresh: $.model.projectsRefresh + 1,
        teamsRefresh: $.model.teamsRefresh + 1,
        envRefresh: $.model.envRefresh + 1,
        balanceRefresh: $.model.balanceRefresh + 1,
        desktopRefresh: $.model.desktopRefresh + 1,
        sidebarRefresh: $.model.sidebarRefresh + 1
      }).run(
        Command.map(Router.push(AppRoute, target), () => Component.noop)
      )
    },
    SettledDesktopAction: ($) =>
      $.evolve({
        authRefresh: $.model.authRefresh + 1,
        projectsRefresh: $.model.projectsRefresh + 1,
        teamsRefresh: $.model.teamsRefresh + 1,
        envRefresh: $.model.envRefresh + 1,
        balanceRefresh: $.model.balanceRefresh + 1,
        desktopRefresh: $.model.desktopRefresh + 1,
        sidebarRefresh: $.model.sidebarRefresh + 1
      }),
    ChangedDesktopAccount: ($) =>
      $.run(
        Command.map(ResetCloudSyncCommand.make({}), () => AppMessage.CompletedResetCloudSync())
      ),
    RetriedCloudSync: ($) =>
      $.run(
        Command.map(ResetCloudSyncCommand.make({}), () => AppMessage.CompletedResetCloudSync())
      ),
    CompletedResetCloudSync: ($) =>
      $.evolve({
        authRefresh: $.model.authRefresh + 1,
        projectsRefresh: $.model.projectsRefresh + 1,
        teamsRefresh: $.model.teamsRefresh + 1,
        envRefresh: $.model.envRefresh + 1,
        balanceRefresh: $.model.balanceRefresh + 1,
        desktopRefresh: $.model.desktopRefresh + 1,
        sidebarRefresh: $.model.sidebarRefresh + 1
      }),
    RefreshedDesktopHost: ($) =>
      $.evolve({
        desktopRefresh: $.model.desktopRefresh + 1,
        sidebarRefresh: $.model.sidebarRefresh + 1,
        introspectRefresh: $.model.introspectRefresh + 1
      }),
    ReceivedDesktopMenuAction: ($, { action }) => {
      switch (action) {
        case "new-chat":
          return $.evolve({ paletteOpen: false }).run(
            Command.map(
              CreateConversationCommand.make({
                ...($.model.activeTeamId ? { teamId: $.model.activeTeamId } : {}),
                ...($.model.activeProjectId ? { projectId: $.model.activeProjectId } : {})
              }),
              (result) => AppMessage.SettledNewConversation({ result })
            )
          )
        case "toggle-sidebar":
          return $.evolve({ sidebarOpen: !$.model.sidebarOpen })
        case "toggle-palette":
          return $.evolve({ paletteOpen: !$.model.paletteOpen })
        case "toggle-inspector":
          return $.evolve({ inspectorOpen: !$.model.inspectorOpen })
        case "open-login":
          return $.evolve({
            paletteOpen: false
          }).run(
            Command.map(Router.push(AppRoute, AppRoute.Login()), () => Component.noop)
          )
        case "open-settings":
          return $.evolve({
            paletteOpen: false,
            balanceRefresh: $.model.balanceRefresh + 1
          }).run(
            Command.map(Router.push(AppRoute, AppRoute.Settings()), () => Component.noop)
          )
        case "pick-folder":
          return $.run(
            Command.map(PickLocalFolderCommand.make({}), (result) =>
              AppMessage.SettledPickFolder({ result })
            )
          )
        case "back-to-chat": {
          const minted = !$.model.sessionId || $.model.sessionId === "demo"
          const nextSessionId = minted ? mintFreshSessionId() : $.model.sessionId
          const target = AppRoute.Conversation({ params: { id: nextSessionId } })
          return $.evolve({
            sessionId: nextSessionId,
            ...(minted ? { unsavedDraftSessionId: nextSessionId } : {}),
            paletteOpen: false
          }).run(
            Command.map(Router.push(AppRoute, target), () => Component.noop)
          )
        }
        default:
          return $.model
      }
    },
    OpenedProjectWorkspace: ($, { projectId }) => {
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const acctKey = auth?.accountId ?? auth?.email ?? null
      return $.evolve({
        activeProjectId: projectId,
        activeEnvId: null,
        paletteOpen: false,
        projectSettingsOpen: false,
        pendingDeepLinkThreadId: null,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(
        PersistWorkspaceContextCommand.make({
          activeTeamId: $.model.activeTeamId,
          activeProjectId: projectId,
          activeEnvId: null,
          accountId: acctKey
        }),
        Command.map(
          Router.push(AppRoute, AppRoute.ProjectWorkspace({ params: { id: projectId } })),
          () => Component.noop
        )
      )
    },
    OpenedDeepLink: ($, { url }) => {
      const parsed = parseOpenAgentsDeepLink(url)
      if (parsed.kind === "conversation") {
        return $.evolve({
          sessionId: parsed.conversationId,
          mruThreadIds: recordMruThread($.model.mruThreadIds, parsed.conversationId),
          activeExternalSession: null,
          paletteOpen: false,
          pendingDeepLinkThreadId: null,
          ...($.model.isMobile ? { sidebarOpen: false } : {})
        }).run(
          Command.map(
            Router.push(
              AppRoute,
              AppRoute.Conversation({ params: { id: parsed.conversationId } })
            ),
            () => Component.noop
          )
        )
      }
      if (parsed.kind === "project_thread") {
        return $.evolve({
          activeProjectId: parsed.projectId,
          projectOverviewOpen: true,
          projectSettingsOpen: false,
          pendingDeepLinkThreadId: parsed.conversationId,
          paletteOpen: false,
          ...($.model.isMobile ? { sidebarOpen: false } : {})
        }).run(
          Command.map(
            Router.push(
              AppRoute,
              AppRoute.ProjectWorkspace({ params: { id: parsed.projectId } })
            ),
            () => Component.noop
          )
        )
      }
      if (parsed.kind === "project") {
        return $.evolve({
          activeProjectId: parsed.projectId,
          pendingDeepLinkThreadId: null,
          paletteOpen: false,
          ...($.model.isMobile ? { sidebarOpen: false } : {})
        }).run(
          Command.map(
            Router.push(
              AppRoute,
              AppRoute.ProjectWorkspace({ params: { id: parsed.projectId } })
            ),
            () => Component.noop
          )
        )
      }
      if (parsed.kind === "settings") {
        const sec: SettingsSection =
          parsed.section === "accounts" ||
          parsed.section === "notifications" ||
          parsed.section === "voice" ||
          parsed.section === "usage"
            ? parsed.section
            : "general"
        return $.evolve({
          paletteOpen: false,
          ...($.model.isMobile ? { sidebarOpen: false } : {})
        }).run(
          Command.map(Router.push(AppRoute, routeForSettingsSection(sec)), () => Component.noop)
        )
      }
      return $.model
    },
    ReceivedOutboxSnapshot: ($, { online, syncing, items }) =>
      $.evolve({
        outboxOnline: online,
        outboxSyncing: syncing,
        outboxItems: [...items]
      }),
    ClickedSyncOutbox: ($) => $.run(FlushOfflineOutboxCommand.make()),
    ClickedRetryOutboxItem: ($, { id }) =>
      $.run(RetryOfflineOutboxItemCommand.make({ id })),
    ClickedDiscardOutboxItem: ($, { id }) =>
      $.run(DiscardOfflineOutboxItemCommand.make({ id })),
    ToggledProjectOverview: ($) =>
      $.evolve({ projectOverviewOpen: !$.model.projectOverviewOpen }),
    OpenedProjectSettings: ($) => $.evolve({ projectSettingsOpen: true }),
    ClosedProjectSettings: ($) => $.evolve({ projectSettingsOpen: false }),
    OpenedSettings: ($, { section }) =>
      $.evolve({
        paletteOpen: false,
        balanceRefresh: $.model.balanceRefresh + 1,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(
        Command.map(
          Router.push(AppRoute, routeForSettingsSection(section)),
          () => Component.noop
        )
      ),
    RefreshedBalance: ($) =>
      $.evolve({ balanceRefresh: $.model.balanceRefresh + 1, nowMs: Date.now() }),
    SyncedBalanceClock: ($) =>
      typeof window === "undefined" ? $.model : $.evolve({ nowMs: Date.now() }),
    RefreshedIntrospect: ($) => $.evolve({ introspectRefresh: $.model.introspectRefresh + 1 }),
    RequestedSignOut: ($) =>
      $.evolve({
        activeTeamId: null,
        activeProjectId: null,
        activeEnvId: null,
        paletteOpen: false,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }).run(
        PersistWorkspaceContextCommand.make({
          activeTeamId: null,
          activeProjectId: null,
          activeEnvId: null,
          clear: true
        }),
        Command.map(
          LogoutCommand.make({}),
          (result) => AppMessage.SettledSignOut({ result })
        )
      ),
    SettledSignOut: ($, { result }) => {
      const platform = AsyncResult.isSuccess($.queries.platform)
        ? $.queries.platform.value
        : PlatformCapabilities.detect()
      if (platform.surface !== "web") {
        return $.evolve({
          authRefresh: $.model.authRefresh + 1,
          projectsRefresh: $.model.projectsRefresh + 1,
          teamsRefresh: $.model.teamsRefresh + 1,
          envRefresh: $.model.envRefresh + 1,
          balanceRefresh: $.model.balanceRefresh + 1,
          desktopRefresh: $.model.desktopRefresh + 1,
          sidebarRefresh: $.model.sidebarRefresh + 1
        })
      }
      return $.evolve({
        authRefresh: $.model.authRefresh + 1
      }).run(
        Command.map(
          NavigateLocationCommand.make({
            href: result._tag === "Ok" ? "/" : "/api/auth/logout"
          }),
          () => Component.noop
        )
      )
    },
    SelectedEnvironment: ($, { id }) => {
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const acctKey = auth?.accountId ?? auth?.email ?? null
      return $.evolve({ activeEnvId: id }).run(
        PersistWorkspaceContextCommand.make({
          activeTeamId: $.model.activeTeamId,
          activeProjectId: $.model.activeProjectId,
          activeEnvId: id,
          sessionId: $.model.sessionId,
          accountId: acctKey
        })
      )
    },
    RefreshedEnvironments: ($, { selectId }) => {
      const hasSelect = Boolean(selectId && selectId.length > 0)
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const acctKey = auth?.accountId ?? auth?.email ?? null
      const evolved = $.evolve({
        envRefresh: $.model.envRefresh + 1,
        ...(hasSelect ? { activeEnvId: selectId! } : {})
      })
      return hasSelect
        ? evolved.run(
            PersistWorkspaceContextCommand.make({
              activeTeamId: $.model.activeTeamId,
              activeProjectId: $.model.activeProjectId,
              activeEnvId: selectId!,
              sessionId: $.model.sessionId,
              accountId: acctKey
            })
          )
        : evolved
    },
    SelectedTeam: ($, { teamId }) => {
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const acctKey = auth?.accountId ?? auth?.email ?? null
      // v4 rule: switching active team always clears activeProjectId and env override
      return $.evolve({
        activeTeamId: teamId,
        activeProjectId: null,
        activeEnvId: null,
        projectsRefresh: $.model.projectsRefresh + 1,
        sidebarRefresh: $.model.sidebarRefresh + 1
      }).run(
        PersistWorkspaceContextCommand.make({
          activeTeamId: teamId,
          activeProjectId: null,
          activeEnvId: null,
          accountId: acctKey
        })
      )
    },
    RefreshedTeams: ($, { selectTeamId }) => {
      if (selectTeamId !== undefined) {
        const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
        const acctKey = auth?.accountId ?? auth?.email ?? null
        return $.evolve({
          teamsRefresh: $.model.teamsRefresh + 1,
          activeTeamId: selectTeamId,
          activeProjectId: null,
          activeEnvId: null,
          projectsRefresh: $.model.projectsRefresh + 1,
          sidebarRefresh: $.model.sidebarRefresh + 1
        }).run(
          PersistWorkspaceContextCommand.make({
            activeTeamId: selectTeamId,
            activeProjectId: null,
            activeEnvId: null,
            accountId: acctKey
          })
        )
      }
      return $.evolve({
        teamsRefresh: $.model.teamsRefresh + 1
      })
    },
    SelectedProject: ($, { projectId, defaultEnvironmentId, defaultModel }) => {
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const acctKey = auth?.accountId ?? auth?.email ?? null
      const leavingNonChatForAllSessions = projectId === null && !isChatRoute($.model.route)
      const needsFreshChatId =
        leavingNonChatForAllSessions &&
        (!$.model.sessionId || $.model.sessionId === "demo")
      const nextSessionId = needsFreshChatId ? mintFreshSessionId() : $.model.sessionId
      const nextRoute =
        projectId !== null
          ? AppRoute.ProjectWorkspace({ params: { id: projectId } })
          : leavingNonChatForAllSessions
            ? AppRoute.Conversation({ params: { id: nextSessionId } })
            : null
      return $.evolve({
        ...(needsFreshChatId ? { sessionId: nextSessionId, unsavedDraftSessionId: nextSessionId } : {}),
        activeProjectId: projectId,
        activeEnvId: defaultEnvironmentId ?? null,
        ...(defaultModel ? { model: defaultModel } : {}),
        projectSettingsOpen: false,
        ...($.model.isMobile ? { sidebarOpen: false } : {}),
        sidebarRefresh: $.model.sidebarRefresh + 1
      }).run(
        PersistWorkspaceContextCommand.make({
          activeTeamId: $.model.activeTeamId,
          activeProjectId: projectId,
          activeEnvId: defaultEnvironmentId ?? null,
          accountId: acctKey
        }),
        ...(nextRoute !== null
          ? [Command.map(Router.push(AppRoute, nextRoute), () => Component.noop)]
          : [])
      )
    },
    RefreshedProjects: ($, { selectProjectId }) => {
      if (selectProjectId !== undefined) {
        const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
        const acctKey = auth?.accountId ?? auth?.email ?? null
        return $.evolve({
          projectsRefresh: $.model.projectsRefresh + 1,
          activeProjectId: selectProjectId,
          activeEnvId: null,
          sidebarRefresh: $.model.sidebarRefresh + 1
        }).run(
          PersistWorkspaceContextCommand.make({
            activeTeamId: $.model.activeTeamId,
            activeProjectId: selectProjectId,
            activeEnvId: null,
            accountId: acctKey
          }),
          ...(selectProjectId !== null && $.model.route._tag === "Projects"
            ? [
              Command.map(
                Router.push(
                  AppRoute,
                  AppRoute.ProjectWorkspace({ params: { id: selectProjectId } })
                ),
                () => Component.noop
              )
            ]
            : [])
        )
      }
      return $.evolve({
        projectsRefresh: $.model.projectsRefresh + 1
      })
    },
    RefreshedAuth: ($) => $.evolve({ authRefresh: $.model.authRefresh + 1 }),
    SelectedConversation: ($, { id, archived }) => {
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const acctKey = auth?.accountId ?? auth?.email ?? null
      return $.evolve({
        sessionId: id,
        unsavedDraftSessionId: null,
        mruThreadIds: recordMruThread($.model.mruThreadIds, id),
        ...(id === $.model.splitThreadId ? { splitThreadId: null } : {}),
        activeConversationArchived: Boolean(archived),
        activeEnvId: readSessionEnvHint(id, acctKey),
        activeExternalSession: null,
        paletteOpen: false,
        mruSwitcherOpen: false,
        findOpen: false,
        findQuery: "",
        findActiveIndex: 0,
        scrollToMessageIndex: null,
        activeMinimapMessageId: null,
        ...($.model.isMobile ? { sidebarOpen: false } : {}),
        pendingPrompt: null,
        pendingSteers: [],
        dismissedWorkerError: null,
        dismissedStreamError: null,
        composerHasError: false,
        resolvedMcpElicitations: {},
        submittingMcpElicitationKey: null,
        mcpElicitationErrors: {},
        sidebarRefresh: $.model.sidebarRefresh + 1
      }).run(
        Command.map(
          Router.push(AppRoute, AppRoute.Conversation({ params: { id } })),
          () => Component.noop
        ),
        ...($.model.isMobile || archived ? [] : [FocusComposerCommand.make()])
      )
    },
    SettledNewConversation: ($, { result }) => {
      if (result._tag === "Created") {
        return $.evolve({
          sessionId: result.id,
          unsavedDraftSessionId: null,
          mruThreadIds: recordMruThread($.model.mruThreadIds, result.id),
          activeExternalSession: null,
          paletteOpen: false,
          mruSwitcherOpen: false,
          ...($.model.isMobile ? { sidebarOpen: false } : {}),
          pendingPrompt: null,
          pendingSteers: [],
          dismissedWorkerError: null,
          dismissedStreamError: null,
          composerHasError: false,
          resolvedMcpElicitations: {},
          submittingMcpElicitationKey: null,
          mcpElicitationErrors: {},
          sidebarRefresh: $.model.sidebarRefresh + 1
        }).run(
          Command.map(
            Router.push(AppRoute, AppRoute.Conversation({ params: { id: result.id } })),
            () => Component.noop
          ),
          FocusComposerCommand.make()
        )
      }
      return $.evolve({ paletteOpen: false })
    },
    SubmittedComposerTask: ($, { task, attachments, fileAttachments, contextChips, messageCount }) => {
      triggerMobileHaptic("light")
      const auth = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const acctKey = auth?.accountId ?? auth?.email ?? null
      const evolved = $.evolve({
        unsavedDraftSessionId: null,
        ...(messageCount === 0 ? { sidebarRefresh: $.model.sidebarRefresh + 1 } : {}),
        pendingPrompt: {
          sessionId: $.model.sessionId,
          text: task,
          ...(attachments !== undefined && attachments.length > 0
            ? { attachments: [...attachments] }
            : {}),
          ...(fileAttachments !== undefined && fileAttachments.length > 0
            ? { fileAttachments: [...fileAttachments] }
            : {}),
          ...(contextChips !== undefined && contextChips.length > 0
            ? { contextChips: [...contextChips] }
            : {}),
          minCount: messageCount
        },
        pendingSteers: [],
        dismissedWorkerError: null,
        dismissedStreamError: null
      })
      return $.model.activeEnvId
        ? evolved.run(
            PersistWorkspaceContextCommand.make({
              activeTeamId: $.model.activeTeamId,
              activeProjectId: $.model.activeProjectId,
              activeEnvId: $.model.activeEnvId,
              sessionId: $.model.sessionId,
              accountId: acctKey
            })
          )
        : evolved
    },
    SubmittedComposerSteer: ($, { steer, messageCount }) => {
      triggerMobileHaptic("light")
      return $.evolve({
        pendingSteers: [
          ...$.model.pendingSteers.filter((p) => p.sessionId === $.model.sessionId),
          {
            sessionId: $.model.sessionId,
            text: steer,
            minCount: messageCount
          }
        ]
      })
    },
    ChangedDispatchMode: ($, { mode }) => $.evolve({ dispatchMode: mode }),
    UpdatedStashEntries: ($, { entries }) => $.evolve({ stashEntries: [...entries] }),
    ExecutedSlashCommand: ($, { command, args, messageCount }) => {
      if (command === "plan") {
        return $.evolve({ executionMode: "plan" as const, gated: true })
      }
      if (command === "model") {
        if (args.trim().length > 0) {
          return $.evolve({ model: args.trim() })
        }
        return $.model
      }
      if (command === "side" || command === "btw") {
        const nextNonce = $.model.rightPanelRequestSeq + 1
        const trimmed = args.trim()
        return $.evolve({
          inspectorOpen: true,
          rightPanelRequestSeq: nextNonce,
          rightPanelOpenRequest: {
            nonce: nextNonce,
            kind: "side-chat",
            ...(trimmed.length > 0 ? { prompt: trimmed, title: trimmed.slice(0, 64) } : {})
          },
          announcerPolite:
            trimmed.length > 0
              ? "Opened side chat in right panel and sent question."
              : "Opened side chat in right panel."
        })
      }
      if (command === "clear") {
        return $.run(
          Command.map(
            CreateConversationCommand.make({
              ...($.model.activeTeamId ? { teamId: $.model.activeTeamId } : {}),
              ...($.model.activeProjectId ? { projectId: $.model.activeProjectId } : {})
            }),
            (result) => AppMessage.SettledNewConversation({ result })
          )
        )
      }
      if (command === "compact") {
        const compactTask =
          args.trim().length > 0
            ? `Summarize and compact the key context, decisions, and current state from this conversation. Focus on: ${args.trim()}`
            : "Summarize and compact the key context, decisions, and current state from this conversation so we can continue cleanly."
        const startCmd = Command.map(
          StartTurnCommand.make({
            sessionId: $.model.sessionId,
            task: compactTask,
            model: $.model.model,
            effort: $.model.effort,
            gated: $.model.gated,
            mode: $.model.executionMode,
            ...($.model.activeEnvId ? { environmentId: $.model.activeEnvId } : {}),
            ...($.model.activeTeamId ? { teamId: $.model.activeTeamId } : {}),
            ...($.model.activeProjectId ? { projectId: $.model.activeProjectId } : {})
          }),
          () => Component.noop
        )
        return $.evolve({
          pendingPrompt: {
            sessionId: $.model.sessionId,
            text: compactTask,
            minCount: messageCount
          },
          pendingSteers: []
        }).run(startCmd)
      }
      return $.model
    },
    EditedPrompt: ($, { text }) =>
      $.run(PrefillComposerCommand.make({ text })),
    DismissedWorkerError: ($, { error }) =>
      $.evolve({ dismissedWorkerError: error }),
    DismissedStreamError: ($, { error }) =>
      $.evolve({ dismissedStreamError: error }),
    ChangedComposerError: ($, { hasError }) =>
      $.evolve({ composerHasError: hasError }),
    ToggledDictation: ($) => $.run(ToggleDictationCommand.make()),
    ToggledLiveVoice: ($) => $.run(ToggleLiveVoiceCommand.make()),
    StoppedVoice: ($) => $.run(StopVoiceCommand.make()),
    ToggledSpeakMessage: ($, { messageId, text }) =>
      $.run(SpeakMessageCommand.make({ messageId, text })),
    UpdatedVoiceSettings: ($, s) => {
      const lastAsst =
        s.autoSpeak === true &&
        !$.model.voiceAutoSpeak &&
        !$.model.voiceDuplexActive &&
        AsyncResult.isSuccess($.queries.session) &&
        $.queries.session.value.sessionId === $.model.sessionId
          ? findLastAssistantMessage($.queries.session.value.messages)
          : undefined
      return $.evolve({
        ...(s.autoSpeak !== undefined ? { voiceAutoSpeak: s.autoSpeak } : {}),
        ...(s.speechRate !== undefined ? { voiceSpeechRate: s.speechRate } : {}),
        ...(s.vadSilenceCommitMs !== undefined ? { voiceVadSilenceMs: s.vadSilenceCommitMs } : {}),
        ...(s.microphoneDeviceId !== undefined ? { voiceMicrophoneDeviceId: s.microphoneDeviceId } : {}),
        ...(s.silenceFiltering !== undefined ? { voiceSilenceFiltering: s.silenceFiltering } : {}),
        ...(s.removeFillerWords !== undefined ? { voiceRemoveFillerWords: s.removeFillerWords } : {}),
        ...(s.customDictionary !== undefined ? { voiceCustomDictionary: [...s.customDictionary] } : {})
      }).run(
        SaveVoiceSettingsCommand.make({
          ...(s.autoSpeak !== undefined ? { autoSpeak: s.autoSpeak } : {}),
          ...(s.speechRate !== undefined ? { speechRate: s.speechRate } : {}),
          ...(s.vadSilenceCommitMs !== undefined ? { vadSilenceCommitMs: s.vadSilenceCommitMs } : {}),
          ...(s.microphoneDeviceId !== undefined ? { microphoneDeviceId: s.microphoneDeviceId } : {}),
          ...(s.silenceFiltering !== undefined ? { silenceFiltering: s.silenceFiltering } : {}),
          ...(s.removeFillerWords !== undefined ? { removeFillerWords: s.removeFillerWords } : {}),
          ...(s.customDictionary !== undefined ? { customDictionary: [...s.customDictionary] } : {}),
          ...(lastAsst && lastAsst.text.length > 0
            ? { feedItemId: lastAsst.id, feedFullText: lastAsst.text, feedComplete: !lastAsst.streaming }
            : {})
        })
      )
    },
    ReceivedVoiceSnapshot: ($, snapMsg) => {
      const newlyEnabled =
        (snapMsg.duplexActive && !$.model.voiceDuplexActive) ||
        (snapMsg.autoSpeak && !$.model.voiceAutoSpeak)
      const evolved = $.evolve({
        voiceState: snapMsg.state,
        voiceDuplexActive: snapMsg.duplexActive,
        voiceLevel: snapMsg.level,
        voicePartial: snapMsg.partial,
        voiceError: snapMsg.error,
        speakingMessageId: snapMsg.speakingMessageId,
        voiceAutoSpeak: snapMsg.autoSpeak,
        voiceSpeechRate: snapMsg.speechRate,
        voiceVadSilenceMs: snapMsg.vadSilenceCommitMs,
        voiceMicrophoneDeviceId: snapMsg.microphoneDeviceId,
        voiceSilenceFiltering: snapMsg.silenceFiltering,
        voiceRemoveFillerWords: snapMsg.removeFillerWords,
        voiceCustomDictionary: [...snapMsg.customDictionary]
      })
      if (newlyEnabled && AsyncResult.isSuccess($.queries.session)) {
        const snap = $.queries.session.value
        const last = snap.sessionId === $.model.sessionId ? findLastAssistantMessage(snap.messages) : undefined
        if (last && last.text.length > 0) {
          return evolved.run(
            FeedVoiceAssistantStreamCommand.make({
              itemId: last.id,
              fullText: last.text,
              complete: !last.streaming
            })
          )
        }
      }
      return evolved
    },
    UpdatedSessionAssistantVoice: ($, { sessionId, messageId, text, complete }) =>
      ($.model.voiceDuplexActive || $.model.voiceAutoSpeak) &&
      sessionId === $.model.sessionId &&
      text.length > 0
        ? $.run(FeedVoiceAssistantStreamCommand.make({ itemId: messageId, fullText: text, complete }))
        : $.model,
    ReceivedVoiceFinalTranscript: ($, { text }) =>
      text.trim().length > 0
        ? $.run(PrefillComposerCommand.make({ text: text.trim(), append: true }))
        : $.model,
    ReceivedVoiceAutoSubmit: ($, { text }) => {
      const cleaned = text.trim()
      if (cleaned.length === 0 || $.model.sessionId.length === 0) return $.model
      const snapshot = AsyncResult.isSuccess($.queries.session) ? $.queries.session.value : null
      const baseMessages = snapshot?.messages ?? []
      const showOptimistic =
        $.model.pendingPrompt !== null &&
        $.model.pendingPrompt.sessionId === $.model.sessionId &&
        baseMessages.length <= $.model.pendingPrompt.minCount
      const status = showOptimistic ? "running" : (snapshot?.status ?? "starting")
      const running = status === "running" || status === "waiting_approval"
      const activeTurn = snapshot?.activeTurn ?? 0
      const messageCount = baseMessages.length
      const allEnvironments = ensureBuiltInEnvironments(
        AsyncResult.isSuccess($.queries.environments) && $.queries.environments.value.environments.length > 0
          ? $.queries.environments.value.environments
          : FALLBACK_ENVIRONMENTS,
        0
      )
      const teams = AsyncResult.isSuccess($.queries.teams) ? $.queries.teams.value.teams : []
      const projects = AsyncResult.isSuccess($.queries.projects) ? $.queries.projects.value.projects : []
      const activeTeam = $.model.activeTeamId ? (teams.find((t) => t.id === $.model.activeTeamId) ?? null) : null
      const activeProject = $.model.activeProjectId
        ? (projects.find((p) => p.id === $.model.activeProjectId) ?? null)
        : null
      const sessionProject = snapshot?.projectId ? (projects.find((p) => p.id === snapshot.projectId) ?? null) : null
      const effectiveProject = activeProject ?? (messageCount > 0 ? sessionProject : null)
      const authStatus = AsyncResult.isSuccess($.queries.auth) ? $.queries.auth.value : null
      const acctKey = authStatus?.accountId ?? authStatus?.email ?? null
      const preferredEnvId =
        $.model.activeEnvId ??
        (snapshot?.environmentId?.trim() || null) ??
        readSessionEnvHint($.model.sessionId, acctKey) ??
        (effectiveProject === null && activeTeam === null ? (readWorkspaceContextHint(acctKey).activeEnvId ?? null) : null)
      const activeEnv = resolveActiveEnvironment({
        environments: allEnvironments,
        activeEnvId: preferredEnvId,
        activeTeam,
        activeProject: effectiveProject,
        teams,
        projects
      })
      const envId = activeEnv.id
      const repos =
        activeProject && activeProject.repos.length > 0 ? [...activeProject.repos] : [...activeEnv.repos]
      const setupCommand = activeEnv.setupCommand
      if (running) {
        return $.evolve({
          pendingSteers: [
            ...$.model.pendingSteers.filter((p) => p.sessionId === $.model.sessionId),
            { sessionId: $.model.sessionId, text: cleaned, minCount: messageCount }
          ]
        }).run(
          Command.map(
            SteerCommand.make({ sessionId: $.model.sessionId, steer: cleaned, turn: activeTurn }),
            () => Component.noop
          )
        )
      }
      return $.evolve({
        unsavedDraftSessionId: null,
        sidebarRefresh: $.model.sidebarRefresh + 1,
        dismissedWorkerError: null,
        dismissedStreamError: null,
        pendingPrompt: {
          sessionId: $.model.sessionId,
          text: cleaned,
          minCount: messageCount
        }
      }).run(
        Command.map(
          StartTurnCommand.make({
            sessionId: $.model.sessionId,
            task: cleaned,
            model: $.model.model,
            effort: $.model.effort,
            gated: $.model.gated,
            mode: $.model.executionMode,
            environmentId: envId,
            teamId: $.model.activeTeamId ?? undefined,
            projectId: $.model.activeProjectId ?? undefined,
            repos,
            setupCommand: setupCommand || undefined
          }),
          () => Component.noop
        )
      )
    },
    OpenedExternalSession: ($, { session }) =>
      $.evolve({
        activeExternalSession: session,
        paletteOpen: false,
        ...($.model.isMobile ? { sidebarOpen: false } : {})
      }),
    ClosedExternalSession: ($) => $.evolve({ activeExternalSession: null }),
    PickedSuggestion: ($, { prompt, environmentId, repos, setupCommand, messageCount }) =>
      $.model.sessionId.length > 0
        ? $.evolve({
          unsavedDraftSessionId: null,
          sidebarRefresh: $.model.sidebarRefresh + 1,
          dismissedWorkerError: null,
          dismissedStreamError: null,
          pendingPrompt: {
            sessionId: $.model.sessionId,
            text: prompt,
            minCount: messageCount
          }
        }).run(
          Command.map(
            StartTurnCommand.make({
              sessionId: $.model.sessionId,
              task: prompt,
              model: $.model.model,
              effort: $.model.effort,
              gated: $.model.gated,
              mode: $.model.executionMode,
              environmentId,
              teamId: $.model.activeTeamId ?? undefined,
              projectId: $.model.activeProjectId ?? undefined,
              repos: [...repos],
              setupCommand: setupCommand || undefined
            }),
            () => Component.noop
          ),
          ...($.model.isMobile ? [] : [FocusComposerCommand.make()])
        )
        : $.model,
    DecidedMcpElicitation: (
      $,
      {
        messageId,
        requestKey,
        mode,
        action,
        contentJson,
        connectorId,
        toolName,
        requestState,
        toolArgumentsJson,
        projectId,
        running,
        activeTurn
      }
    ) => {
      const stateKey = `${messageId}:${requestKey}`
      const nextErrors = { ...$.model.mcpElicitationErrors }
      delete nextErrors[stateKey]
      const targetProjectId = projectId ?? $.model.activeProjectId ?? undefined
      return $.evolve({
        submittingMcpElicitationKey: stateKey,
        mcpElicitationErrors: nextErrors
      }).run(
        Command.map(
          RespondMcpElicitationCommand.make({
            sessionId: $.model.sessionId,
            ...(targetProjectId !== undefined ? { projectId: targetProjectId } : {}),
            ...(connectorId !== undefined ? { connectorId } : {}),
            ...(toolName !== undefined ? { toolName } : {}),
            requestKey,
            mode,
            action,
            ...(contentJson !== undefined ? { contentJson } : {}),
            ...(requestState !== undefined ? { requestState } : {}),
            ...(toolArgumentsJson !== undefined ? { toolArgumentsJson } : {}),
            running,
            activeTurn
          }),
          (result) =>
            AppMessage.SettledMcpElicitation({
              stateKey,
              mode,
              action,
              result
            })
        )
      )
    },
    SettledMcpElicitation: ($, { stateKey, mode, action, result }) => {
      const clearSubmitting =
        $.model.submittingMcpElicitationKey === stateKey
          ? null
          : $.model.submittingMcpElicitationKey
      if (result._tag === "Ok") {
        const nextResolved: McpElicitationResolvedState =
          mode === "oauth" && action === "accept"
            ? "signed_in"
            : action === "accept"
              ? "accepted"
              : action === "decline"
                ? "declined"
                : "cancelled"
        const nextErrors = { ...$.model.mcpElicitationErrors }
        delete nextErrors[stateKey]
        return $.evolve({
          submittingMcpElicitationKey: clearSubmitting,
          resolvedMcpElicitations: {
            ...$.model.resolvedMcpElicitations,
            [stateKey]: nextResolved
          },
          mcpElicitationErrors: nextErrors
        })
      }
      return $.evolve({
        submittingMcpElicitationKey: clearSubmitting,
        mcpElicitationErrors: {
          ...$.model.mcpElicitationErrors,
          [stateKey]: result.message
        }
      })
    },
    RequestedMcpAppToolCall: (
      $,
      { connectorId, toolName, argumentsJson, projectId, running, activeTurn }
    ) => {
      const targetProjectId = projectId ?? $.model.activeProjectId ?? undefined
      return $.run(
        Command.map(
          CallMcpAppToolCommand.make({
            sessionId: $.model.sessionId,
            ...(targetProjectId !== undefined ? { projectId: targetProjectId } : {}),
            ...(connectorId !== undefined ? { connectorId } : {}),
            toolName,
            argumentsJson,
            running,
            activeTurn
          }),
          () => Component.noop
        )
      )
    },
    SentMcpAppMessage: (
      $,
      {
        text,
        environmentId,
        repos,
        setupCommand,
        projectId,
        running,
        activeTurn,
        messageCount
      }
    ) => {
      const cleaned = text.trim()
      if (cleaned.length === 0 || $.model.sessionId.length === 0) return $.model
      if (running) {
        return $.evolve({
          pendingSteers: [
            ...$.model.pendingSteers.filter((p) => p.sessionId === $.model.sessionId),
            {
              sessionId: $.model.sessionId,
              text: cleaned,
              minCount: messageCount
            }
          ]
        }).run(
          Command.map(
            SteerCommand.make({
              sessionId: $.model.sessionId,
              steer: cleaned,
              turn: activeTurn > 0 ? activeTurn : 1
            }),
            () => Component.noop
          )
        )
      }
      const targetProjectId = projectId ?? $.model.activeProjectId ?? undefined
      return $.evolve({
        unsavedDraftSessionId: null,
        sidebarRefresh: $.model.sidebarRefresh + 1,
        dismissedWorkerError: null,
        dismissedStreamError: null,
        pendingPrompt: {
          sessionId: $.model.sessionId,
          text: cleaned,
          minCount: messageCount
        }
      }).run(
        Command.map(
          StartTurnCommand.make({
            sessionId: $.model.sessionId,
            task: cleaned,
            model: $.model.model,
            effort: $.model.effort,
            gated: $.model.gated,
            mode: $.model.executionMode,
            environmentId,
            teamId: $.model.activeTeamId ?? undefined,
            projectId: targetProjectId,
            repos: [...repos],
            setupCommand: setupCommand || undefined
          }),
          () => Component.noop
        )
      )
    },
    RequestedMcpAppOpenLink: ($, { url }) =>
      $.run(OpenExternalLinkCommand.make({ url })),
    ExecutedPaletteAction: ($, { action }) => {
      switch (action) {
        case "new-chat": {
          const platform = AsyncResult.isSuccess($.queries.platform)
            ? $.queries.platform.value
            : PlatformCapabilities.detect()
          if (platform.local.nativeDesktopBridge) {
            return $.evolve({ paletteOpen: false }).run(
              Command.map(
                CreateConversationCommand.make({
                  ...($.model.activeTeamId ? { teamId: $.model.activeTeamId } : {}),
                  ...($.model.activeProjectId ? { projectId: $.model.activeProjectId } : {})
                }),
                (result) => AppMessage.SettledNewConversation({ result })
              )
            )
          }
          // Draft-only new chat on Web & Mobile: mint a fresh client UUID without persisting
          // an empty zero-message row to storage until the first message is actually sent.
          const nextId = mintFreshSessionId()
          return $.evolve({
            sessionId: nextId,
            unsavedDraftSessionId: nextId,
            mruThreadIds: recordMruThread($.model.mruThreadIds, nextId),
            activeExternalSession: null,
            paletteOpen: false,
            ...($.model.isMobile ? { sidebarOpen: false } : {}),
            pendingPrompt: null,
            pendingSteers: [],
            dismissedWorkerError: null,
            dismissedStreamError: null,
            composerHasError: false
          }).run(
            Command.map(
              Router.push(AppRoute, AppRoute.Conversation({ params: { id: nextId } })),
              () => Component.noop
            ),
            ...($.model.isMobile ? [] : [FocusComposerCommand.make()])
          )
        }
        case "manage-teams":
          return $.evolve({
            paletteOpen: false,
            teamsRefresh: $.model.teamsRefresh + 1
          }).run(
            Command.map(Router.push(AppRoute, AppRoute.Teams()), () => Component.noop)
          )
        case "manage-projects":
          return $.evolve({
            paletteOpen: false,
            projectsRefresh: $.model.projectsRefresh + 1
          }).run(
            Command.map(Router.push(AppRoute, AppRoute.Projects()), () => Component.noop)
          )
        case "open-pull-requests":
          return $.evolve({
            paletteOpen: false,
            projectsRefresh: $.model.projectsRefresh + 1
          }).run(
            Command.map(Router.push(AppRoute, AppRoute.PullRequests()), () => Component.noop)
          )
        case "open-issues":
          return $.evolve({
            paletteOpen: false,
            projectsRefresh: $.model.projectsRefresh + 1
          }).run(
            Command.map(Router.push(AppRoute, AppRoute.Issues()), () => Component.noop)
          )
        case "manage-environments":
          return $.evolve({
            paletteOpen: false,
            envRefresh: $.model.envRefresh + 1
          }).run(
            Command.map(Router.push(AppRoute, AppRoute.Environments()), () => Component.noop)
          )
        case "pick-local-folder":
          return $.evolve({ paletteOpen: false }).run(
            Command.map(PickLocalFolderCommand.make({}), (result) =>
              AppMessage.SettledPickFolder({ result })
            )
          )
        case "open-settings":
          return $.evolve({
            paletteOpen: false,
            balanceRefresh: $.model.balanceRefresh + 1
          }).run(
            Command.map(Router.push(AppRoute, AppRoute.Settings()), () => Component.noop)
          )
        case "open-keybindings":
          return $.evolve({ paletteOpen: false }).run(
            Command.map(
              Router.push(AppRoute, AppRoute.SettingsKeybindings()),
              () => Component.noop
            )
          )
        case "open-credits":
          return $.evolve({
            paletteOpen: false,
            balanceRefresh: $.model.balanceRefresh + 1
          }).run(
            Command.map(Router.push(AppRoute, AppRoute.SettingsUsage()), () => Component.noop)
          )
        case "toggle-sidebar":
          return $.evolve({ paletteOpen: false, sidebarOpen: !$.model.sidebarOpen })
        case "toggle-inspector":
          return $.evolve({ paletteOpen: false, inspectorOpen: !$.model.inspectorOpen })
        case "toggle-terminal-drawer":
          return $.evolve({
            paletteOpen: false,
            terminalDrawerOpen: !$.model.terminalDrawerOpen
          })
        case "tab-diffs": {
          const nextNonce = $.model.rightPanelRequestSeq + 1
          return $.evolve({
            paletteOpen: false,
            inspectorOpen: true,
            inspectorTab: "diffs",
            rightPanelRequestSeq: nextNonce,
            rightPanelOpenRequest: { nonce: nextNonce, kind: "diff" }
          })
        }
        case "tab-files": {
          const nextNonce = $.model.rightPanelRequestSeq + 1
          return $.evolve({
            paletteOpen: false,
            inspectorOpen: true,
            inspectorTab: "files",
            rightPanelRequestSeq: nextNonce,
            rightPanelOpenRequest: { nonce: nextNonce, kind: "files" }
          })
        }
        case "tab-preview": {
          const nextNonce = $.model.rightPanelRequestSeq + 1
          return $.evolve({
            paletteOpen: false,
            inspectorOpen: true,
            inspectorTab: "preview",
            previewMiniPlayerOpen: false,
            rightPanelRequestSeq: nextNonce,
            rightPanelOpenRequest: { nonce: nextNonce, kind: "preview" }
          })
        }
        case "tab-terminal": {
          const nextNonce = $.model.rightPanelRequestSeq + 1
          return $.evolve({
            paletteOpen: false,
            inspectorOpen: true,
            inspectorTab: "terminal",
            rightPanelRequestSeq: nextNonce,
            rightPanelOpenRequest: { nonce: nextNonce, kind: "terminal" }
          })
        }
        case "tab-pull-request": {
          const nextNonce = $.model.rightPanelRequestSeq + 1
          return $.evolve({
            paletteOpen: false,
            inspectorOpen: true,
            rightPanelRequestSeq: nextNonce,
            rightPanelOpenRequest: { nonce: nextNonce, kind: "pull-request" }
          })
        }
        case "open-btw":
          return $.evolve({
            paletteOpen: false,
            btwOpen: true,
            btwError: ""
          })
        case "tab-side-chat":
        case "open-side-chat": {
          const nextNonce = $.model.rightPanelRequestSeq + 1
          return $.evolve({
            paletteOpen: false,
            inspectorOpen: true,
            rightPanelRequestSeq: nextNonce,
            rightPanelOpenRequest: { nonce: nextNonce, kind: "side-chat" }
          })
        }
        case "compact-session": {
          const snap = AsyncResult.isSuccess($.queries.session) ? $.queries.session.value : null
          const msgs = (snap?.messages ?? []).map((m) => ({
            id: m.id,
            role: m.role,
            text: m.text
          }))
          return $.evolve({ paletteOpen: false, announcerPolite: "Compacting session context…" }).run(
            CompactWebSessionCmd.make({
              model: $.model.model || "google/gemini-4-neon",
              messages: msgs
            })
          )
        }
        case "export-transcript": {
          const snap = AsyncResult.isSuccess($.queries.session) ? $.queries.session.value : null
          const msgs = (snap?.messages ?? []).map((m) => ({
            id: m.id,
            role: m.role,
            text: m.text
          }))
          return $.evolve({ paletteOpen: false }).run(
            ExportWebTranscriptCmd.make({
              sessionId: $.model.sessionId,
              model: $.model.model || "google/gemini-4-neon",
              messages: msgs
            })
          )
        }
        case "export-diagnostics": {
          const snap = AsyncResult.isSuccess($.queries.session) ? $.queries.session.value : null
          return $.evolve({ paletteOpen: false }).run(
            ExportWebDiagnosticsCmd.make({
              sessionId: $.model.sessionId,
              model: $.model.model || "google/gemini-4-neon",
              executionMode: $.model.executionMode,
              messageCount: snap?.messages.length ?? 0
            })
          )
        }
        case "toggle-split-compare": {
          if ($.model.splitThreadId !== null) {
            return $.evolve({
              paletteOpen: false,
              splitThreadId: null,
              announcerPolite: "Closed split-thread compare."
            })
          }
          const convs =
            AsyncResult.isSuccess($.queries.mentionConversations) &&
            Array.isArray($.queries.mentionConversations.value?.conversations)
              ? $.queries.mentionConversations.value.conversations
              : []
          const candidate = pickDefaultSplitThreadId(
            $.model.sessionId,
            $.model.mruThreadIds,
            convs
          )
          if (!candidate) {
            return $.evolve({
              paletteOpen: false,
              announcerPolite: "Open at least two threads to compare side-by-side."
            })
          }
          return $.evolve({
            paletteOpen: false,
            splitThreadId: candidate,
            announcerPolite: "Opened split-thread compare."
          })
        }
        case "tab-activity": {
          const nextNonce = $.model.rightPanelRequestSeq + 1
          return $.evolve({
            paletteOpen: false,
            inspectorOpen: true,
            inspectorTab: "activity",
            rightPanelRequestSeq: nextNonce,
            rightPanelOpenRequest: { nonce: nextNonce, kind: "activity" }
          })
        }
        case "reopen-closed-tab":
          return $.evolve({
            paletteOpen: false,
            inspectorOpen: true,
            rightPanelReopenNonce: $.model.rightPanelReopenNonce + 1
          })
        case "find-in-thread":
          return $.evolve({
            paletteOpen: false,
            findOpen: true,
            announcerPolite: "Opened find in thread."
          }).run(FocusFindInputCmd.make())
        case "toggle-minimap": {
          const next = !$.model.minimapEnabled
          writeLocalMinimapEnabled(next)
          return $.evolve({
            paletteOpen: false,
            minimapEnabled: next,
            announcerPolite: next ? "Timeline minimap shown." : "Timeline minimap hidden."
          })
        }
        case "cycle-activity-mode": {
          const next = nextActivityLogMode($.model.activityLogMode)
          writeLocalActivityLogMode(next)
          const enteringZen = next === "zen" && $.model.activityLogMode !== "zen"
          const exitingZen = next !== "zen" && $.model.activityLogMode === "zen"
          return $.evolve({
            paletteOpen: false,
            activityLogMode: next,
            ...(enteringZen
              ? {
                  preZenSidebarOpen: $.model.sidebarOpen,
                  preZenInspectorOpen: $.model.inspectorOpen,
                  sidebarOpen: false,
                  inspectorOpen: false
                }
              : exitingZen
                ? {
                    sidebarOpen: $.model.preZenSidebarOpen,
                    inspectorOpen: $.model.preZenInspectorOpen
                  }
                : {}),
            announcerPolite: `Activity log mode: ${next}.`
          })
        }
        case "toggle-zen-mode": {
          const isZen = $.model.activityLogMode === "zen"
          const next: ActivityLogDisplayMode = isZen ? "show_all" : "zen"
          writeLocalActivityLogMode(next)
          return $.evolve({
            paletteOpen: false,
            activityLogMode: next,
            ...(isZen
              ? {
                  sidebarOpen: $.model.preZenSidebarOpen,
                  inspectorOpen: $.model.preZenInspectorOpen
                }
              : {
                  preZenSidebarOpen: $.model.sidebarOpen,
                  preZenInspectorOpen: $.model.inspectorOpen,
                  sidebarOpen: false,
                  inspectorOpen: false
                }),
            announcerPolite: isZen ? "Exited Zen mode." : "Entered Zen mode."
          })
        }
        case "fork-thread":
          return $.evolve({ paletteOpen: false, announcerPolite: "Forking conversation…" }).run(
            ForkConversationCmd.make({ sessionId: $.model.sessionId })
          )
        case "settle-thread": {
          const now = Date.now()
          const toast: ThreadUndoToastState = {
            id: `undo-settle-${$.model.sessionId}-${now}`,
            conversationId: $.model.sessionId,
            title: $.model.sessionId,
            action: "settle",
            label: "Settled current thread",
            createdAtMs: now,
            expiresAtMs: now + UNDO_TOAST_DURATION_MS
          }
          return $.evolve({
            paletteOpen: false,
            undoToast: toast,
            announcerPolite: "Thread settled. Press Command Z to undo."
          }).run(
            PostThreadHygieneCmd.make({
              url: `/api/sessions/${encodeURIComponent($.model.sessionId)}/settle`,
              bodyJson: JSON.stringify({ settled: true }),
              successMessage: "Thread settled."
            }),
            ExpireUndoToastCmd.make({ toastId: toast.id })
          )
        }
        case "snooze-thread-1h": {
          const now = Date.now()
          const toast: ThreadUndoToastState = {
            id: `undo-snooze-${$.model.sessionId}-${now}`,
            conversationId: $.model.sessionId,
            title: $.model.sessionId,
            action: "snooze",
            label: "Snoozed current thread for 1 hour",
            createdAtMs: now,
            expiresAtMs: now + UNDO_TOAST_DURATION_MS
          }
          return $.evolve({
            paletteOpen: false,
            undoToast: toast,
            announcerPolite: "Thread snoozed for 1 hour."
          }).run(
            PostThreadHygieneCmd.make({
              url: `/api/sessions/${encodeURIComponent($.model.sessionId)}/snooze`,
              bodyJson: JSON.stringify({ preset: "1h" }),
              successMessage: "Thread snoozed."
            }),
            ExpireUndoToastCmd.make({ toastId: toast.id })
          )
        }
        case "archive-thread": {
          const now = Date.now()
          const toast: ThreadUndoToastState = {
            id: `undo-archive-${$.model.sessionId}-${now}`,
            conversationId: $.model.sessionId,
            title: $.model.sessionId,
            action: "archive",
            label: "Archived current thread",
            previousArchived: false,
            createdAtMs: now,
            expiresAtMs: now + UNDO_TOAST_DURATION_MS
          }
          return $.evolve({
            paletteOpen: false,
            activeConversationArchived: true,
            undoToast: toast,
            announcerPolite: "Thread archived. Press Command Z to undo."
          }).run(
            PostThreadHygieneCmd.make({
              url: `/api/sessions/${encodeURIComponent($.model.sessionId)}/archive`,
              bodyJson: JSON.stringify({ archived: true }),
              successMessage: "Thread archived."
            }),
            ExpireUndoToastCmd.make({ toastId: toast.id })
          )
        }
        case "undo-thread-action": {
          if (!$.model.undoToast || $.model.undoBusy) return $.evolve({ paletteOpen: false })
          return $.evolve({ paletteOpen: false, undoBusy: true }).run(
            UndoThreadActionCmd.make({ toast: $.model.undoToast })
          )
        }
        case "focus-next-landmark": {
          const visibleLandmarks: Array<WorkspaceLandmark> = [
            ...($.model.sidebarOpen ? (["sidebar"] as const) : []),
            "timeline",
            "composer",
            ...($.model.inspectorOpen ? (["right-panel"] as const) : [])
          ]
          const target = nextWorkspaceLandmark(
            ($.model.focusedLandmark as WorkspaceLandmark | null) ?? null,
            "next",
            visibleLandmarks
          )
          if (!target) return $.evolve({ paletteOpen: false })
          return $.evolve({
            paletteOpen: false,
            focusedLandmark: target,
            announcerPolite: `Focused ${target.replace("-", " ")}.`
          }).run(FocusLandmarkCmd.make({ landmark: target }))
        }
        case "focus-prev-landmark": {
          const visibleLandmarks: Array<WorkspaceLandmark> = [
            ...($.model.sidebarOpen ? (["sidebar"] as const) : []),
            "timeline",
            "composer",
            ...($.model.inspectorOpen ? (["right-panel"] as const) : [])
          ]
          const target = nextWorkspaceLandmark(
            ($.model.focusedLandmark as WorkspaceLandmark | null) ?? null,
            "previous",
            visibleLandmarks
          )
          if (!target) return $.evolve({ paletteOpen: false })
          return $.evolve({
            paletteOpen: false,
            focusedLandmark: target,
            announcerPolite: `Focused ${target.replace("-", " ")}.`
          }).run(FocusLandmarkCmd.make({ landmark: target }))
        }
        case "mode-ask":
          return $.evolve({ paletteOpen: false, executionMode: "ask", gated: true })
        case "mode-plan":
          return $.evolve({ paletteOpen: false, executionMode: "plan", gated: true })
        case "mode-auto":
          return $.evolve({ paletteOpen: false, executionMode: "auto", gated: false })
        case "model-neon":
          return $.evolve({
            paletteOpen: false,
            model: "google/gemini-4-neon",
            providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
            harness: "oa-worker",
            announcerPolite: "Switched model to Gemini 4 Neon."
          })
        case "model-carbon":
          return $.evolve({
            paletteOpen: false,
            model: "google/gemini-4-carbon",
            providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
            harness: "oa-worker",
            announcerPolite: "Switched model to Gemini 4 Carbon."
          })
        case "model-hydrogen":
          return $.evolve({
            paletteOpen: false,
            model: "google/gemini-4-hydrogen",
            providerAccountId: MANAGED_PROVIDER_ACCOUNT_ID,
            harness: "oa-worker",
            announcerPolite: "Switched model to Gemini 4 Hydrogen."
          })
        case "toggle-dictation":
          return $.evolve({ paletteOpen: false }).run(ToggleDictationCommand.make())
        case "toggle-live-voice":
          return $.evolve({ paletteOpen: false }).run(ToggleLiveVoiceCommand.make())
        case "toggle-theme": {
          const next = resolveTheme($.model.theme) === "dark" ? ("light" as const) : ("dark" as const)
          return $.evolve({ paletteOpen: false, theme: next }).run(
            ApplyThemeCommand.make({ theme: next })
          )
        }
      }
    },
    SelectedPaletteSetting: ($, { section }) => {
      const sec: SettingsSection =
        section === "keybindings" ||
        section === "accounts" ||
        section === "notifications" ||
        section === "voice" ||
        section === "usage"
          ? section
          : "general"
      return $.evolve({ paletteOpen: false }).run(
        Command.map(Router.push(AppRoute, routeForSettingsSection(sec)), () => Component.noop)
      )
    },
    ForkedFromMessage: ($, { messageId, turnId }) =>
      $.evolve({ announcerPolite: "Forking conversation from message…" }).run(
        ForkConversationCmd.make({
          sessionId: $.model.sessionId,
          ...(messageId ? { messageId } : {}),
          ...(turnId ? { turnId } : {})
        })
      ),
    SettledForkConversation: ($, { ok, conversationId, message }) => {
      if (!ok || !conversationId) {
        return $.evolve({ announcerAssertive: message })
      }
      return $.evolve({
        sessionId: conversationId,
        mruThreadIds: recordMruThread($.model.mruThreadIds, conversationId),
        activeConversationArchived: false,
        sidebarRefresh: $.model.sidebarRefresh + 1,
        announcerPolite: message
      }).run(
        Command.map(
          Router.push(AppRoute, AppRoute.Conversation({ params: { id: conversationId } })),
          () => Component.noop
        )
      )
    },
    ShownUndoToast: ($, { toast }) =>
      $.evolve({
        undoToast: toast,
        undoBusy: false,
        announcerPolite: `${toast.label}. Press Command Z within 5 seconds to undo.`
      }).run(ExpireUndoToastCmd.make({ toastId: toast.id })),
    ExpiredUndoToast: ($, { toastId }) =>
      $.model.undoToast?.id === toastId ? $.evolve({ undoToast: null, undoBusy: false }) : $.model,
    DismissedUndoToast: ($, { toastId }) =>
      $.model.undoToast?.id === toastId ? $.evolve({ undoToast: null, undoBusy: false }) : $.model,
    TriggeredUndoToast: ($, { toastId }) => {
      const toast = $.model.undoToast
      if (!toast || $.model.undoBusy) return $.model
      if (toastId && toast.id !== toastId) return $.model
      return $.evolve({ undoBusy: true }).run(UndoThreadActionCmd.make({ toast }))
    },
    CompletedUndoToast: ($, { ok, message }) =>
      $.evolve({
        undoToast: null,
        undoBusy: false,
        activeConversationArchived: false,
        sidebarRefresh: $.model.sidebarRefresh + 1,
        ...(ok ? { announcerPolite: message } : { announcerAssertive: message })
      }),
    WebUpdateChanged: ($, { state }) => $.evolve({ webUpdate: state }),
    ReloadedForWebUpdate: ($) => {
      if (typeof window !== "undefined") {
        window.location.reload()
      }
      return $.model
    },
    RestoredActiveArchivedThread: ($) =>
      $.evolve({
        activeConversationArchived: false,
        announcerPolite: "Restored archived thread."
      }).run(
        PostThreadHygieneCmd.make({
          url: `/api/sessions/${encodeURIComponent($.model.sessionId)}/archive`,
          bodyJson: JSON.stringify({ archived: false }),
          successMessage: "Restored archived thread."
        })
      ),
    CompletedThreadHygieneRequest: ($, { ok, message }) =>
      $.evolve({
        sidebarRefresh: $.model.sidebarRefresh + 1,
        ...(ok ? { announcerPolite: message } : { announcerAssertive: message })
      }),
    OpenedRightPanelTabRequest: ($, { kind, prompt, title, filePath }) => {
      const nextNonce = $.model.rightPanelRequestSeq + 1
      return $.evolve({
        inspectorOpen: true,
        rightPanelRequestSeq: nextNonce,
        rightPanelOpenRequest: {
          nonce: nextNonce,
          kind,
          ...(prompt ? { prompt } : {}),
          ...(title ? { title } : {}),
          ...(filePath ? { filePath } : {})
        }
      })
    },
    RequestedReopenClosedRightPanelTab: ($) =>
      $.evolve({
        inspectorOpen: true,
        rightPanelReopenNonce: $.model.rightPanelReopenNonce + 1
      }),
    PromotedSideChatConversation: ($, { conversationId }) =>
      $.evolve({
        sessionId: conversationId,
        mruThreadIds: recordMruThread($.model.mruThreadIds, conversationId),
        activeConversationArchived: false,
        sidebarRefresh: $.model.sidebarRefresh + 1,
        announcerPolite: "Promoted side chat to a full thread."
      }).run(
        Command.map(
          Router.push(AppRoute, AppRoute.Conversation({ params: { id: conversationId } })),
          () => Component.noop
        )
      ),
    OpenedFindInThread: ($) =>
      $.evolve({
        findOpen: true,
        announcerPolite: "Opened find in thread."
      }).run(FocusFindInputCmd.make()),
    ClosedFindInThread: ($) =>
      $.evolve({
        findOpen: false,
        findQuery: "",
        findActiveIndex: 0,
        scrollToMessageIndex: null,
        announcerPolite: "Closed find in thread."
      }),
    ChangedFindQuery: ($, { query }) =>
      $.evolve({
        findQuery: query,
        findActiveIndex: 0,
        scrollToMessageIndex: null
      }),
    ToggledFindCaseSensitive: ($) =>
      $.evolve({
        findCaseSensitive: !$.model.findCaseSensitive,
        findActiveIndex: 0
      }),
    MovedFindMatch: ($, { delta, totalMatches, targetMessageIndex }) => {
      if (totalMatches <= 0) return $.model
      const nextIdx = ($.model.findActiveIndex + delta + totalMatches) % totalMatches
      return $.evolve({
        findActiveIndex: nextIdx,
        scrollToMessageIndex: targetMessageIndex ?? null,
        announcerPolite: `Match ${nextIdx + 1} of ${totalMatches}.`
      })
    },
    JumpedMinimapMessage: ($, { messageId, messageIndex }) =>
      $.evolve({
        activeMinimapMessageId: messageId,
        scrollToMessageIndex: messageIndex,
        announcerPolite: `Jumped to message ${messageIndex + 1}.`
      }),
    ChangedActivityLogMode: ($, { mode }) => {
      writeLocalActivityLogMode(mode)
      const enteringZen = mode === "zen" && $.model.activityLogMode !== "zen"
      const exitingZen = mode !== "zen" && $.model.activityLogMode === "zen"
      return $.evolve({
        activityLogMode: mode,
        ...(enteringZen
          ? {
              preZenSidebarOpen: $.model.sidebarOpen,
              preZenInspectorOpen: $.model.inspectorOpen,
              sidebarOpen: false,
              inspectorOpen: false
            }
          : exitingZen
            ? {
                sidebarOpen: $.model.preZenSidebarOpen,
                inspectorOpen: $.model.preZenInspectorOpen
              }
            : {}),
        announcerPolite: `Activity log display mode set to ${mode}.`
      })
    },
    ToggledZenMode: ($) => {
      const isZen = $.model.activityLogMode === "zen"
      const next: ActivityLogDisplayMode = isZen ? "show_all" : "zen"
      writeLocalActivityLogMode(next)
      return $.evolve({
        activityLogMode: next,
        ...(isZen
          ? {
              sidebarOpen: $.model.preZenSidebarOpen,
              inspectorOpen: $.model.preZenInspectorOpen
            }
          : {
              preZenSidebarOpen: $.model.sidebarOpen,
              preZenInspectorOpen: $.model.inspectorOpen,
              sidebarOpen: false,
              inspectorOpen: false
            }),
        announcerPolite: isZen ? "Exited Zen mode." : "Entered Zen mode."
      })
    },
    CycledActivityLogMode: ($) => {
      const next = nextActivityLogMode($.model.activityLogMode)
      writeLocalActivityLogMode(next)
      const enteringZen = next === "zen" && $.model.activityLogMode !== "zen"
      const exitingZen = next !== "zen" && $.model.activityLogMode === "zen"
      return $.evolve({
        activityLogMode: next,
        ...(enteringZen
          ? {
              preZenSidebarOpen: $.model.sidebarOpen,
              preZenInspectorOpen: $.model.inspectorOpen,
              sidebarOpen: false,
              inspectorOpen: false
            }
          : exitingZen
            ? {
                sidebarOpen: $.model.preZenSidebarOpen,
                inspectorOpen: $.model.preZenInspectorOpen
              }
            : {}),
        announcerPolite: `Activity log display mode set to ${next}.`
      })
    },
    ChangedMinimapEnabled: ($, { enabled }) => {
      writeLocalMinimapEnabled(enabled)
      return $.evolve({
        minimapEnabled: enabled,
        announcerPolite: enabled ? "Timeline minimap enabled." : "Timeline minimap disabled."
      })
    },
    ChangedAutoSettleDays: ($, { days }) => {
      writeLocalAutoSettleDays(days)
      return $.evolve({ autoSettleInactiveDays: days })
    },
    RequestedRunAutoSettle: ($) =>
      $.run(
        PostThreadHygieneCmd.make({
          url: "/api/sessions/auto-settle",
          bodyJson: JSON.stringify({ inactiveDays: $.model.autoSettleInactiveDays }),
          successMessage: "Auto-settle sweep completed."
        })
      ),
    ChangedAnnouncerLevel: ($, { level }) => {
      writeLocalAnnouncerLevel(level)
      return $.evolve({ announcerLevel: level })
    },
    UpdatedKeybindingOverride: ($, { command, key }) => {
      const map = overridesArrayToRecord($.model.keybindingOverrides)
      map[command] = key
      writeLocalKeybindingOverrides(map)
      return $.evolve({
        keybindingOverrides: overridesRecordToArray(map),
        announcerPolite: `Updated keybinding for ${command}.`
      })
    },
    ResetKeybindingCommand: ($, { command }) => {
      const map = overridesArrayToRecord($.model.keybindingOverrides)
      delete map[command]
      writeLocalKeybindingOverrides(map)
      return $.evolve({
        keybindingOverrides: overridesRecordToArray(map),
        announcerPolite: `Reset keybinding for ${command}.`
      })
    },
    ResetAllKeybindings: ($) => {
      writeLocalKeybindingOverrides({})
      return $.evolve({
        keybindingOverrides: [],
        announcerPolite: "Reset all keyboard shortcuts to defaults."
      })
    },
    CycledFocusLandmark: ($, { direction }) => {
      const visibleLandmarks: Array<WorkspaceLandmark> = [
        ...($.model.sidebarOpen ? (["sidebar"] as const) : []),
        "timeline",
        "composer",
        ...($.model.inspectorOpen ? (["right-panel"] as const) : [])
      ]
      const target = nextWorkspaceLandmark(
        ($.model.focusedLandmark as WorkspaceLandmark | null) ?? null,
        direction === "next" ? "next" : "previous",
        visibleLandmarks
      )
      if (!target) return $.model
      return $.evolve({
        focusedLandmark: target,
        announcerPolite: `Focused ${target.replace("-", " ")}.`
      }).run(FocusLandmarkCmd.make({ landmark: target }))
    },
    DispatchedKeybindingCommand: ($, { command }) => {
      switch (command) {
        case "commandPalette.toggle":
          return $.evolve({ paletteOpen: !$.model.paletteOpen })
        case "sidebar.toggle":
          return $.evolve({ sidebarOpen: !$.model.sidebarOpen })
        case "rightPanel.toggle":
          return $.evolve({ inspectorOpen: !$.model.inspectorOpen })
        case "view.reopenClosed":
          return $.evolve({
            inspectorOpen: true,
            rightPanelReopenNonce: $.model.rightPanelReopenNonce + 1
          })
        case "diff.toggle": {
          const nextNonce = $.model.rightPanelRequestSeq + 1
          return $.evolve({
            inspectorOpen: true,
            inspectorTab: "diffs",
            rightPanelRequestSeq: nextNonce,
            rightPanelOpenRequest: { nonce: nextNonce, kind: "diff" }
          })
        }
        case "files.toggle": {
          const nextNonce = $.model.rightPanelRequestSeq + 1
          return $.evolve({
            inspectorOpen: true,
            inspectorTab: "files",
            rightPanelRequestSeq: nextNonce,
            rightPanelOpenRequest: { nonce: nextNonce, kind: "files" }
          })
        }
        case "preview.toggle": {
          const nextNonce = $.model.rightPanelRequestSeq + 1
          return $.evolve({
            inspectorOpen: true,
            inspectorTab: "preview",
            rightPanelRequestSeq: nextNonce,
            rightPanelOpenRequest: { nonce: nextNonce, kind: "preview" }
          })
        }
        case "pullRequest.toggle": {
          const nextNonce = $.model.rightPanelRequestSeq + 1
          return $.evolve({
            inspectorOpen: true,
            rightPanelRequestSeq: nextNonce,
            rightPanelOpenRequest: { nonce: nextNonce, kind: "pull-request" }
          })
        }
        case "sideChat.open": {
          const nextNonce = $.model.rightPanelRequestSeq + 1
          return $.evolve({
            inspectorOpen: true,
            rightPanelRequestSeq: nextNonce,
            rightPanelOpenRequest: { nonce: nextNonce, kind: "side-chat" }
          })
        }
        case "terminal.toggle":
          return $.evolve({ terminalDrawerOpen: !$.model.terminalDrawerOpen })
        case "chat.new": {
          const nextId = mintFreshSessionId()
          return $.evolve({
            sessionId: nextId,
            unsavedDraftSessionId: nextId,
            mruThreadIds: recordMruThread($.model.mruThreadIds, nextId),
            activeConversationArchived: false,
            activeExternalSession: null,
            paletteOpen: false,
            pendingPrompt: null,
            pendingSteers: []
          }).run(
            Command.map(
              Router.push(AppRoute, AppRoute.Conversation({ params: { id: nextId } })),
              () => Component.noop
            ),
            ...($.model.isMobile ? [] : [FocusComposerCommand.make()])
          )
        }
        case "chat.find":
          return $.evolve({
            findOpen: true,
            announcerPolite: "Opened find in thread."
          }).run(FocusFindInputCmd.make())
        case "thread.fork":
          return $.evolve({ announcerPolite: "Forking conversation…" }).run(
            ForkConversationCmd.make({ sessionId: $.model.sessionId })
          )
        case "thread.settle": {
          const now = Date.now()
          const toast: ThreadUndoToastState = {
            id: `undo-settle-${$.model.sessionId}-${now}`,
            conversationId: $.model.sessionId,
            title: $.model.sessionId,
            action: "settle",
            label: "Settled current thread",
            createdAtMs: now,
            expiresAtMs: now + UNDO_TOAST_DURATION_MS
          }
          return $.evolve({
            undoToast: toast,
            announcerPolite: "Thread settled. Press Command Z to undo."
          }).run(
            PostThreadHygieneCmd.make({
              url: `/api/sessions/${encodeURIComponent($.model.sessionId)}/settle`,
              bodyJson: JSON.stringify({ settled: true }),
              successMessage: "Thread settled."
            }),
            ExpireUndoToastCmd.make({ toastId: toast.id })
          )
        }
        case "thread.snooze": {
          const now = Date.now()
          const toast: ThreadUndoToastState = {
            id: `undo-snooze-${$.model.sessionId}-${now}`,
            conversationId: $.model.sessionId,
            title: $.model.sessionId,
            action: "snooze",
            label: "Snoozed current thread for 1 hour",
            createdAtMs: now,
            expiresAtMs: now + UNDO_TOAST_DURATION_MS
          }
          return $.evolve({
            undoToast: toast,
            announcerPolite: "Thread snoozed for 1 hour."
          }).run(
            PostThreadHygieneCmd.make({
              url: `/api/sessions/${encodeURIComponent($.model.sessionId)}/snooze`,
              bodyJson: JSON.stringify({ preset: "1h" }),
              successMessage: "Thread snoozed."
            }),
            ExpireUndoToastCmd.make({ toastId: toast.id })
          )
        }
        case "thread.archive": {
          const now = Date.now()
          const toast: ThreadUndoToastState = {
            id: `undo-archive-${$.model.sessionId}-${now}`,
            conversationId: $.model.sessionId,
            title: $.model.sessionId,
            action: "archive",
            label: "Archived current thread",
            previousArchived: false,
            createdAtMs: now,
            expiresAtMs: now + UNDO_TOAST_DURATION_MS
          }
          return $.evolve({
            activeConversationArchived: true,
            undoToast: toast,
            announcerPolite: "Thread archived. Press Command Z to undo."
          }).run(
            PostThreadHygieneCmd.make({
              url: `/api/sessions/${encodeURIComponent($.model.sessionId)}/archive`,
              bodyJson: JSON.stringify({ archived: true }),
              successMessage: "Thread archived."
            }),
            ExpireUndoToastCmd.make({ toastId: toast.id })
          )
        }
        case "thread.undo": {
          if (!$.model.undoToast || $.model.undoBusy) return $.model
          return $.evolve({ undoBusy: true }).run(
            UndoThreadActionCmd.make({ toast: $.model.undoToast })
          )
        }
        case "view.toggleZenMode": {
          const isZen = $.model.activityLogMode === "zen"
          const next: ActivityLogDisplayMode = isZen ? "show_all" : "zen"
          writeLocalActivityLogMode(next)
          return $.evolve({
            activityLogMode: next,
            ...(isZen
              ? {
                  sidebarOpen: $.model.preZenSidebarOpen,
                  inspectorOpen: $.model.preZenInspectorOpen
                }
              : {
                  preZenSidebarOpen: $.model.sidebarOpen,
                  preZenInspectorOpen: $.model.inspectorOpen,
                  sidebarOpen: false,
                  inspectorOpen: false
                }),
            announcerPolite: isZen ? "Exited Zen mode." : "Entered Zen mode."
          })
        }
        case "view.cycleActivityMode": {
          const next = nextActivityLogMode($.model.activityLogMode)
          writeLocalActivityLogMode(next)
          return $.evolve({
            activityLogMode: next,
            announcerPolite: `Activity log mode: ${next}.`
          })
        }
        case "timeline.toggleMinimap": {
          const next = !$.model.minimapEnabled
          writeLocalMinimapEnabled(next)
          return $.evolve({
            minimapEnabled: next,
            announcerPolite: next ? "Timeline minimap shown." : "Timeline minimap hidden."
          })
        }
        case "workspace.focusNext": {
          const visibleLandmarks: Array<WorkspaceLandmark> = [
            ...($.model.sidebarOpen ? (["sidebar"] as const) : []),
            "timeline",
            "composer",
            ...($.model.inspectorOpen ? (["right-panel"] as const) : [])
          ]
          const target = nextWorkspaceLandmark(
            ($.model.focusedLandmark as WorkspaceLandmark | null) ?? null,
            "next",
            visibleLandmarks
          )
          if (!target) return $.model
          return $.evolve({
            focusedLandmark: target,
            announcerPolite: `Focused ${target.replace("-", " ")}.`
          }).run(FocusLandmarkCmd.make({ landmark: target }))
        }
        case "workspace.focusPrevious": {
          const visibleLandmarks: Array<WorkspaceLandmark> = [
            ...($.model.sidebarOpen ? (["sidebar"] as const) : []),
            "timeline",
            "composer",
            ...($.model.inspectorOpen ? (["right-panel"] as const) : [])
          ]
          const target = nextWorkspaceLandmark(
            ($.model.focusedLandmark as WorkspaceLandmark | null) ?? null,
            "previous",
            visibleLandmarks
          )
          if (!target) return $.model
          return $.evolve({
            focusedLandmark: target,
            announcerPolite: `Focused ${target.replace("-", " ")}.`
          }).run(FocusLandmarkCmd.make({ landmark: target }))
        }
        case "composer.focus":
          return $.evolve({ focusedLandmark: "composer" }).run(FocusComposerCommand.make())
        case "navigation.projects":
          return $.run(
            Command.map(Router.push(AppRoute, AppRoute.Projects()), () => Component.noop)
          )
        case "navigation.teams":
          return $.run(
            Command.map(Router.push(AppRoute, AppRoute.Teams()), () => Component.noop)
          )
        case "navigation.environments":
          return $.run(
            Command.map(Router.push(AppRoute, AppRoute.Environments()), () => Component.noop)
          )
        case "navigation.settings":
          return $.run(
            Command.map(Router.push(AppRoute, AppRoute.Settings()), () => Component.noop)
          )
        case "navigation.keybindings":
          return $.run(
            Command.map(
              Router.push(AppRoute, AppRoute.SettingsKeybindings()),
              () => Component.noop
            )
          )
        case "voice.toggleDictation":
          return $.run(ToggleDictationCommand.make())
        case "voice.toggleLive":
          return $.run(ToggleLiveVoiceCommand.make())
        case "theme.toggle": {
          const next = resolveTheme($.model.theme) === "dark" ? ("light" as const) : ("dark" as const)
          return $.evolve({ theme: next }).run(ApplyThemeCommand.make({ theme: next }))
        }
        case "thread.mruNext":
        case "thread.mruPrevious": {
          const convs =
            AsyncResult.isSuccess($.queries.mentionConversations) &&
            Array.isArray($.queries.mentionConversations.value?.conversations)
              ? $.queries.mentionConversations.value.conversations
              : []
          const items = buildMruSwitcherItems($.model.mruThreadIds, $.model.sessionId, convs)
          const delta: 1 | -1 = command === "thread.mruNext" ? 1 : -1
          const nextIdx = $.model.mruSwitcherOpen
            ? stepMruIndex($.model.mruSwitcherIndex, items.length, delta)
            : delta === 1
              ? items.length > 1
                ? 1
                : 0
              : Math.max(0, items.length - 1)
          return $.evolve({
            mruSwitcherOpen: true,
            mruSwitcherIndex: nextIdx,
            paletteOpen: false,
            announcerPolite: "Opened recent thread switcher."
          })
        }
        case "thread.toggleSplitCompare": {
          if ($.model.splitThreadId !== null) {
            return $.evolve({
              splitThreadId: null,
              announcerPolite: "Closed split-thread compare."
            })
          }
          const convs =
            AsyncResult.isSuccess($.queries.mentionConversations) &&
            Array.isArray($.queries.mentionConversations.value?.conversations)
              ? $.queries.mentionConversations.value.conversations
              : []
          const candidate = pickDefaultSplitThreadId(
            $.model.sessionId,
            $.model.mruThreadIds,
            convs
          )
          if (!candidate) {
            return $.evolve({
              announcerPolite: "Open at least two threads to compare side-by-side."
            })
          }
          return $.evolve({
            splitThreadId: candidate,
            announcerPolite: "Opened split-thread compare."
          })
        }
        default: {
          const jumpSlot = threadJumpIndexFromCommand(command)
          if (jumpSlot !== null) {
            const convs =
              AsyncResult.isSuccess($.queries.mentionConversations) &&
              Array.isArray($.queries.mentionConversations.value?.conversations)
                ? $.queries.mentionConversations.value.conversations
                : []
            const ordered = orderThreadsForDirectJump(convs)
            const target = ordered[jumpSlot]
            if (!target) return $.model
            if (target.id === $.model.sessionId) {
              return $.evolve({
                mruThreadIds: recordMruThread($.model.mruThreadIds, target.id),
                mruSwitcherOpen: false
              })
            }
            const nextRoute = AppRoute.Conversation({ params: { id: target.id } })
            return $.evolve({
              route: nextRoute,
              sessionId: target.id,
              mruThreadIds: recordMruThread($.model.mruThreadIds, target.id),
              ...(target.id === $.model.splitThreadId ? { splitThreadId: null } : {}),
              mruSwitcherOpen: false,
              paletteOpen: false,
              activeExternalSession: null,
              activeConversationArchived: Boolean(target.archived),
              findOpen: false,
              findQuery: "",
              findActiveIndex: 0,
              scrollToMessageIndex: null,
              activeMinimapMessageId: null,
              pendingPrompt: null,
              pendingSteers: [],
              announcerPolite: `Switched to thread ${jumpSlot + 1}: ${target.title || target.id}.`
            }).run(
              Command.map(Router.push(AppRoute, nextRoute), () => Component.noop)
            )
          }
          return $.model
        }
      }
    },
    CycledMruSwitcher: ($, { delta }) => {
      const convs =
        AsyncResult.isSuccess($.queries.mentionConversations) &&
        Array.isArray($.queries.mentionConversations.value?.conversations)
          ? $.queries.mentionConversations.value.conversations
          : []
      const items = buildMruSwitcherItems($.model.mruThreadIds, $.model.sessionId, convs)
      return $.evolve({
        mruSwitcherOpen: true,
        mruSwitcherIndex: stepMruIndex($.model.mruSwitcherIndex, items.length, delta)
      })
    },
    HighlightedMruIndex: ($, { index }) =>
      $.evolve({ mruSwitcherIndex: Math.max(0, index) }),
    CommittedMruSwitcher: ($, { id }) => {
      if (!$.model.mruSwitcherOpen) return $.model
      const convs =
        AsyncResult.isSuccess($.queries.mentionConversations) &&
        Array.isArray($.queries.mentionConversations.value?.conversations)
          ? $.queries.mentionConversations.value.conversations
          : []
      const items = buildMruSwitcherItems($.model.mruThreadIds, $.model.sessionId, convs)
      const safeIdx =
        items.length > 0
          ? Math.max(0, Math.min(items.length - 1, $.model.mruSwitcherIndex))
          : 0
      const targetId = id?.trim() || items[safeIdx]?.id || null
      if (!targetId || targetId === $.model.sessionId) {
        return $.evolve({
          mruSwitcherOpen: false,
          mruSwitcherIndex: 0,
          ...(targetId ? { mruThreadIds: recordMruThread($.model.mruThreadIds, targetId) } : {})
        })
      }
      const nextRoute = AppRoute.Conversation({ params: { id: targetId } })
      return $.evolve({
        route: nextRoute,
        sessionId: targetId,
        mruThreadIds: recordMruThread($.model.mruThreadIds, targetId),
        ...(targetId === $.model.splitThreadId ? { splitThreadId: null } : {}),
        mruSwitcherOpen: false,
        mruSwitcherIndex: 0,
        paletteOpen: false,
        activeExternalSession: null,
        findOpen: false,
        findQuery: "",
        findActiveIndex: 0,
        scrollToMessageIndex: null,
        activeMinimapMessageId: null,
        pendingPrompt: null,
        pendingSteers: [],
        announcerPolite: `Switched to recent thread ${items.find((i) => i.id === targetId)?.title ?? targetId}.`
      }).run(Command.map(Router.push(AppRoute, nextRoute), () => Component.noop))
    },
    CancelledMruSwitcher: ($) =>
      $.evolve({ mruSwitcherOpen: false, mruSwitcherIndex: 0 }),
    PinnedInspectorReferenceTab: ($, { entry }) => {
      const nextPinned = pinReferenceTab($.model.pinnedReferenceTabs, entry)
      writeLocalPinnedReferenceTabs(nextPinned)
      return $.evolve({
        pinnedReferenceTabs: nextPinned,
        announcerPolite: `Pinned ${entry.tab.title} across threads.`
      })
    },
    UnpinnedInspectorReferenceTab: ($, { pinId }) => {
      const nextPinned = unpinReferenceTab($.model.pinnedReferenceTabs, pinId)
      writeLocalPinnedReferenceTabs(nextPinned)
      return $.evolve({
        pinnedReferenceTabs: nextPinned,
        activePinnedRefId:
          $.model.activePinnedRefId === pinId ? null : $.model.activePinnedRefId,
        announcerPolite: "Unpinned reference tab."
      })
    },
    SelectedPinnedReferenceTab: ($, { pinId }) =>
      $.evolve({
        activePinnedRefId: pinId,
        ...(pinId !== null ? { inspectorOpen: true } : {})
      }),
    ToggledSplitThreadCompare: ($) => {
      if ($.model.splitThreadId !== null) {
        return $.evolve({
          splitThreadId: null,
          announcerPolite: "Closed split-thread compare."
        })
      }
      const convs =
        AsyncResult.isSuccess($.queries.mentionConversations) &&
        Array.isArray($.queries.mentionConversations.value?.conversations)
          ? $.queries.mentionConversations.value.conversations
          : []
      const candidate = pickDefaultSplitThreadId(
        $.model.sessionId,
        $.model.mruThreadIds,
        convs
      )
      if (!candidate) {
        return $.evolve({
          announcerPolite: "Open at least two threads to compare side-by-side."
        })
      }
      return $.evolve({
        splitThreadId: candidate,
        announcerPolite: "Opened split-thread compare."
      })
    },
    SelectedSplitThread: ($, { threadId }) => {
      const clean = threadId.trim()
      if (clean.length === 0 || clean === $.model.sessionId) return $.model
      return $.evolve({ splitThreadId: clean })
    },
    SwappedSplitThreads: ($) => {
      const secondary = $.model.splitThreadId
      const primary = $.model.sessionId
      if (!secondary || !primary || secondary === primary) return $.model
      const nextRoute = AppRoute.Conversation({ params: { id: secondary } })
      return $.evolve({
        route: nextRoute,
        sessionId: secondary,
        splitThreadId: primary,
        mruThreadIds: recordMruThread($.model.mruThreadIds, secondary),
        pendingPrompt: null,
        pendingSteers: [],
        announcerPolite: "Swapped split-compare threads."
      }).run(Command.map(Router.push(AppRoute, nextRoute), () => Component.noop))
    },
    ClosedSplitThread: ($) =>
      $.evolve({
        splitThreadId: null,
        announcerPolite: "Closed split-thread compare."
      }),
    OpenedBtw: ($) =>
      $.evolve({ paletteOpen: false, btwOpen: true, btwError: "" }),
    ClosedBtw: ($) =>
      $.evolve({ btwOpen: false, btwLoading: false }),
    ChangedBtwQuestion: ($, { value }) =>
      $.evolve({ btwQuestion: value, btwError: "" }),
    RequestedSubmitBtw: ($) => {
      const q = $.model.btwQuestion.trim()
      if (!q || $.model.btwLoading) return $.model
      return $.evolve({ btwLoading: true, btwError: "" }).run(
        AskWebBtwCmd.make({
          question: q,
          model: $.model.model || "google/gemini-4-neon"
        })
      )
    },
    SettledBtw: ($, { ok, answer, error }) =>
      $.evolve({
        btwLoading: false,
        btwAnswer: ok ? answer : $.model.btwAnswer,
        btwError: ok ? "" : error
      }),
    InsertedBtwAnswer: ($) => {
      const ans = $.model.btwAnswer.trim()
      if (!ans) return $.model
      dispatchComposerPrefill(`${ans}\n`, true)
      return $.evolve({ btwOpen: false, announcerPolite: "Inserted side answer into composer." })
    },
    SettledSessionUtility: ($, { ok, message }) =>
      ok
        ? $.evolve({ announcerPolite: message })
        : $.evolve({ announcerAssertive: message }),
    AnnouncedPolite: ($, { text }) => $.evolve({ announcerPolite: text }),
    AnnouncedAssertive: ($, { text }) => $.evolve({ announcerAssertive: text })
  },
  view: (h, model) => {
    const desktopHostResult = h.queries.desktopHost
    const desktopHost = AsyncResult.isSuccess(desktopHostResult) ? desktopHostResult.value : null
    const basePlatform = AsyncResult.isSuccess(h.queries.platform)
      ? h.queries.platform.value
      : PlatformCapabilities.detect()
    const platform = mergeDesktopHostCapabilities(basePlatform, desktopHost)
    const isDesktop = platform.surface === "desktop"
    const isMobileNative = platform.surface === "mobile"

    const showCountdownHome = model.route._tag === "Home" && !isDesktop && !isMobileNative
    const inChat =
      isChatWorkspaceRoute(model.route) ||
      ((isDesktop || isMobileNative) && model.route._tag === "Home")

    if (showCountdownHome) {
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(HomePage(h, { key: "countdown-home", props: {} }))
    }

    if (model.route._tag === "PublicProjectsIndex") {
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(PublicProjectsDirectoryPage(h, { key: "public-projects-dir", props: {} }))
    }

    if (model.route._tag === "PublicTeam") {
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        PublicTeamPage(h, {
          key: `public-team-${model.route.params.teamSlug}`,
          props: { teamSlug: model.route.params.teamSlug }
        })
      )
    }

    if (model.route._tag === "OpenAgentsPublicTeam") {
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        PublicTeamPage(h, {
          key: "public-team-openagents",
          props: { teamSlug: "openagents" }
        })
      )
    }

    if (model.route._tag === "PublicProject") {
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        PublicProjectDetailPage(h, {
          key: `public-project-${model.route.params.teamSlug}-${model.route.params.projectSlug}`,
          props: {
            teamSlug: model.route.params.teamSlug,
            projectSlug: model.route.params.projectSlug
          }
        })
      )
    }

    if (model.route._tag === "OpenAgentsPublicProject") {
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        PublicProjectDetailPage(h, {
          key: `public-project-openagents-${model.route.params.projectSlug}`,
          props: {
            teamSlug: "openagents",
            projectSlug: model.route.params.projectSlug
          }
        })
      )
    }

    if (model.route._tag === "Login") {
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        LoginPage(h, {
          key: "login-page",
          props: { ...(isDesktop ? { isDesktop: true } : {}) },
          onEmit: {
            RequestedBack: () => AppMessage.OpenedChat(),
            SignedIn: () => AppMessage.SettledDesktopLogin()
          }
        })
      )
    }

    if (model.route._tag === "Claim") {
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(
        ClaimCreditsPage(h, {
          key: "claim-credits-page",
          props: {},
          onEmit: {
            RequestedWorkspace: () => AppMessage.OpenedChat(),
            ClaimedCredits: () => AppMessage.RefreshedBalance()
          }
        })
      )
    }

    const authResult = h.queries.auth
    const authStatus = AsyncResult.isSuccess(authResult) ? authResult.value : null
    const isAdmin = Boolean(authStatus?.isAdmin || isAdminEmail(authStatus?.email))
    const uiRouteBlocked =
      authStatus !== null &&
      authStatus.checked &&
      authStatus.authRequired &&
      !isAdmin

    const isUiRoute = model.route._tag === "Ui" && !uiRouteBlocked
    const isUiSidebarRoute = model.route._tag === "UiSidebar" && !uiRouteBlocked
    const isUiComposerRoute = model.route._tag === "UiComposer" && !uiRouteBlocked
    const isUiDesktopKitRoute = model.route._tag === "UiDesktopKit" && !uiRouteBlocked
    const isNotFound =
      model.route._tag === "NotFound" || (isUiShowcaseRoute(model.route) && uiRouteBlocked)

    if (isUiSidebarRoute) {
      return ThemeProvider(h, {
        theme: model.theme,
        className: "fixed inset-0 flex h-dvh w-full flex-col overflow-hidden overscroll-none"
      }).children(
        UiSidebarShowcase(h, {
          key: "ui-sidebar-showcase",
          props: { theme: model.theme },
          onEmit: {
            RequestedToggleTheme: () => AppMessage.ToggledTheme()
          }
        })
      )
    }

    if (
      inChat &&
      !platform.local.offlineLocalChat &&
      !platform.local.nativeMobileBridge &&
      authStatus !== null &&
      authStatus.checked &&
      authStatus.authRequired &&
      !authStatus.authenticated
    ) {
      const nextPath =
        model.route._tag === "Conversation"
          ? `/chat/${encodeURIComponent(model.route.params.id)}`
          : model.route._tag === "LegacyConversation"
            ? `/c/${encodeURIComponent(model.route.params.id)}`
            : model.route._tag === "Projects"
              ? "/projects"
              : model.route._tag === "ProjectWorkspace"
                ? `/projects/${encodeURIComponent(model.route.params.id)}`
                : model.route._tag === "PullRequests"
                  ? "/pull-requests"
                  : model.route._tag === "Issues"
                    ? "/issues"
                    : model.route._tag === "Teams"
                  ? "/teams"
                  : model.route._tag === "Environments"
                    ? "/environments"
                    : model.route._tag === "Settings"
                      ? "/settings"
                      : model.route._tag === "SettingsKeybindings"
                        ? "/settings/keybindings"
                        : model.route._tag === "SettingsAccounts"
                          ? "/settings/accounts"
                          : model.route._tag === "SettingsNotifications"
                            ? "/settings/notifications"
                            : model.route._tag === "SettingsVoice"
                              ? "/settings/voice"
                              : model.route._tag === "SettingsUsage"
                                ? "/settings/usage"
                                : model.route._tag === "SettingsDiagnostics"
                                  ? "/settings/diagnostics"
                              : "/chat"
      return ThemeProvider(h, {
        theme: "dark",
        className: "min-h-screen bg-surface"
      }).children(RedirectToLogin(h, { key: `auth-redirect-${nextPath}`, props: { nextPath } }))
    }

    const queryResult = h.queries.session
    const snapshot = AsyncResult.isSuccess(queryResult) ? queryResult.value : null
    const streamError = AsyncResult.isFailure(queryResult)
      ? String(queryResult.cause)
      : null

    const envResult = h.queries.environments
    const allEnvironments: ReadonlyArray<SandboxEnvironment> = ensureBuiltInEnvironments(
      AsyncResult.isSuccess(envResult) && envResult.value.environments.length > 0
        ? envResult.value.environments
        : FALLBACK_ENVIRONMENTS,
      0
    )
    const cachedRepos: ReadonlyArray<string> = AsyncResult.isSuccess(envResult)
      ? envResult.value.cachedRepos
      : DEFAULT_PREBAKED_REPOS.map((r) => r.slug)
    const teamsResult = h.queries.teams
    const teams = AsyncResult.isSuccess(teamsResult) ? teamsResult.value.teams : []
    const pendingInvitations = AsyncResult.isSuccess(teamsResult)
      ? teamsResult.value.pendingInvitations
      : []
    const activeTeam =
      model.activeTeamId !== null
        ? (teams.find((t) => t.id === model.activeTeamId) ?? null)
        : null
    const effectiveTeamId =
      activeTeam !== null
        ? activeTeam.id
        : AsyncResult.isSuccess(teamsResult)
          ? null
          : model.activeTeamId

    const projectsResult = h.queries.projects
    const projects = AsyncResult.isSuccess(projectsResult) ? projectsResult.value.projects : []
    const authChecked = authStatus?.checked === true
    const authSignedIn = authStatus?.signedIn === true
    const authCloudStatus = authStatus?.cloudStatus
    const desktopCloudSignedOut =
      (platform.surface === "desktop" && authChecked && !authSignedIn) ||
      authCloudStatus === "sign_in_required"
    const desktopCloudOffline = authCloudStatus === "offline"

    const deriveCloudPageState = (
      queryFailure: ClassifiedWorkspaceFailure | null
    ): { readonly state: CloudAccessState; readonly error: string | null } => {
      if (desktopCloudSignedOut || queryFailure?.kind === "unauthenticated") {
        return {
          state: "unauthenticated",
          error:
            queryFailure?.message ??
            "Sign in to your OpenAgents account to sync cloud workspaces."
        }
      }
      if (desktopCloudOffline || queryFailure?.kind === "offline") {
        return {
          state: "offline",
          error:
            queryFailure?.message ??
            "Unable to reach OpenAgents Cloud. Check your connection and try again."
        }
      }
      return { state: "ready", error: null }
    }

    const teamsFailure = AsyncResult.isFailure(teamsResult)
      ? classifyWorkspaceQueryFailure(teamsResult.cause)
      : null
    const projectsFailure = AsyncResult.isFailure(projectsResult)
      ? classifyWorkspaceQueryFailure(projectsResult.cause)
      : null
    const envFailure = AsyncResult.isFailure(envResult)
      ? classifyWorkspaceQueryFailure(envResult.cause)
      : null
    const teamsCloud = deriveCloudPageState(teamsFailure)
    const projectsCloud = deriveCloudPageState(projectsFailure)
    const envCloud = deriveCloudPageState(envFailure)
    const activeProject =
      model.activeProjectId !== null
        ? (projects.find((p) => p.id === model.activeProjectId) ?? null)
        : null

    const sessionProject =
      snapshot?.projectId
        ? (projects.find((p) => p.id === snapshot.projectId) ?? null)
        : null
    const sessionHasMessages =
      (snapshot?.messages.length ?? 0) > 0 ||
      (model.pendingPrompt !== null && model.pendingPrompt.sessionId === model.sessionId)
    const effectiveProject =
      activeProject ?? (sessionHasMessages && sessionProject !== null ? sessionProject : null)

    const authAcctKey = authStatus?.accountId ?? authStatus?.email ?? null
    const sessionEnvHint = readSessionEnvHint(model.sessionId, authAcctKey)
    const persistedWorkspaceEnvId =
      effectiveProject === null && effectiveTeamId === null
        ? (readWorkspaceContextHint(authAcctKey).activeEnvId ?? null)
        : null
    const preferredEnvId =
      model.activeEnvId ??
      (snapshot?.environmentId && snapshot.environmentId.trim().length > 0
        ? snapshot.environmentId.trim()
        : null) ??
      sessionEnvHint ??
      persistedWorkspaceEnvId ??
      null

    const scopedEnvironments = filterEnvironmentsForContext({
      environments: allEnvironments,
      activeTeamId: effectiveTeamId,
      teams,
      projects,
      includeEnvId:
        effectiveProject?.defaultEnvironmentId ?? activeTeam?.defaultEnvironmentId ?? null
    })
    const activeEnv = resolveActiveEnvironment({
      environments: allEnvironments,
      activeEnvId: preferredEnvId,
      activeTeam,
      activeProject: effectiveProject,
      teams,
      projects
    })
    const missingPreferredEnvWarning =
      !isDesktop &&
      AsyncResult.isSuccess(envResult) &&
      preferredEnvId !== null &&
      !isBuiltInEnvironmentId(preferredEnvId) &&
      activeEnv.id !== preferredEnvId
    const effectiveEnvRepos =
      effectiveProject && effectiveProject.repos.length > 0
        ? [...effectiveProject.repos]
        : [...activeEnv.repos]
    const effectiveEnvName =
      isDesktop && desktopHost
        ? desktopHost.folderLabel
        : effectiveProject &&
            !effectiveProject.defaultEnvironmentId &&
            effectiveProject.repos.length > 0 &&
            activeEnv.builtIn
          ? effectiveProject.name
          : activeEnv.name

    const balanceResult = h.queries.balance
    const accountBalance = AsyncResult.isSuccess(balanceResult) ? balanceResult.value.balance : null
    const usageResult = h.queries.usage
    const usageSummary = AsyncResult.isSuccess(usageResult) ? usageResult.value : null
    const introspectResult = h.queries.introspect
    const introspectData = AsyncResult.isSuccess(introspectResult) ? introspectResult.value : null
    const providerAccountsResult = h.queries.providerAccounts
    const providerAccounts =
      AsyncResult.isSuccess(providerAccountsResult) &&
      Array.isArray(providerAccountsResult.value?.accounts)
        ? providerAccountsResult.value.accounts
        : []
    const runtimesResult = h.queries.runtimes
    const connectedRuntimes =
      AsyncResult.isSuccess(runtimesResult) && Array.isArray(runtimesResult.value?.runtimes)
        ? runtimesResult.value.runtimes
        : []
    const composerRuntimes = connectedRuntimes.map(agentRuntimeToComposerOption)
    const activeRuntimeId = model.selectedRuntimeId ?? snapshot?.runtimeId ?? null
    const activeRuntimeRecord =
      activeRuntimeId !== null
        ? connectedRuntimes.find((r) => r.runtimeId === activeRuntimeId)
        : undefined
    const desktopHostsResult = h.queries.desktopHosts
    const desktopHosts =
      AsyncResult.isSuccess(desktopHostsResult) &&
      Array.isArray(desktopHostsResult.value?.hosts)
        ? desktopHostsResult.value.hosts.map((dh) => ({
          id: dh.id,
          label: dh.label || dh.hostname || dh.id.slice(0, 12),
          platform: dh.platform,
          online: dh.online
        }))
        : []
    const activeProviderAccount =
      model.providerAccountId && model.providerAccountId !== MANAGED_PROVIDER_ACCOUNT_ID
        ? providerAccounts.find((a) => a.providerAccountId === model.providerAccountId)
        : undefined
    const activeProviderLabel =
      snapshot?.providerLabel ??
      (activeProviderAccount ? providerDisplayName(activeProviderAccount.provider) : undefined)
    const activeAccountPromoMicros =
      accountBalance !== null
        ? accountBalance.promoNearestExpiryMs === null ||
            model.nowMs < accountBalance.promoNearestExpiryMs
          ? Math.max(0, accountBalance.promoMicros)
          : 0
        : null
    const effectiveCreditsMicros =
      activeAccountPromoMicros !== null
        ? activeAccountPromoMicros
        : Math.max(0, usageSummary?.usdCreditsMicros ?? 0)
    const creditsExpiresAtMs =
      accountBalance?.promoNearestExpiryMs ?? usageSummary?.creditsExpiresAtMs ?? null
    const starterClaimed = usageSummary?.starterClaimed === true
    const starterCapReached = usageSummary?.starterCapReached === true
    const usingManagedCloudCredits =
      !isDesktop &&
      activeRuntimeRecord === undefined &&
      (activeProviderAccount === undefined ||
        activeProviderAccount.providerAccountId === MANAGED_PROVIDER_ACCOUNT_ID)
    const creditsBalanceLoaded =
      AsyncResult.isSuccess(balanceResult) || AsyncResult.isSuccess(usageResult)
    const paidMsat = accountBalance?.paidMsat ?? 0
    const showZeroCreditsBanner =
      authSignedIn &&
      usingManagedCloudCredits &&
      creditsBalanceLoaded &&
      effectiveCreditsMicros <= 0 &&
      paidMsat <= 0
    const canClaimStarterCredits =
      !starterClaimed && !starterCapReached && !(authStatus?.githubConnected ?? false)
    const creditsBadge =
      effectiveCreditsMicros > 0
        ? formatUsdMicros(effectiveCreditsMicros)
        : null

    const baseMessages = snapshot?.messages ?? []
    const showOptimistic =
      model.pendingPrompt !== null &&
      model.pendingPrompt.sessionId === model.sessionId &&
      baseMessages.length <= model.pendingPrompt.minCount

    const optimisticBase: Array<ChatMessage> = showOptimistic
      ? [
        ...baseMessages,
        {
          id: `optimistic-user-${model.pendingPrompt!.minCount}`,
          role: "user",
          turn: (snapshot?.activeTurn ?? 0) + 1,
          thinking: "",
          text: model.pendingPrompt!.text,
          ...(model.pendingPrompt!.attachments !== undefined &&
            model.pendingPrompt!.attachments.length > 0
            ? { attachments: [...model.pendingPrompt!.attachments] }
            : {}),
          ...(model.pendingPrompt!.fileAttachments !== undefined &&
            model.pendingPrompt!.fileAttachments.length > 0
            ? { fileAttachments: [...model.pendingPrompt!.fileAttachments] }
            : {}),
          ...(model.pendingPrompt!.contextChips !== undefined &&
            model.pendingPrompt!.contextChips.length > 0
            ? { contextChips: [...model.pendingPrompt!.contextChips] }
            : {}),
          tools: [],
          ending: null,
          streaming: false
        },
        {
          id: `optimistic-asst-${model.pendingPrompt!.minCount}`,
          role: "assistant",
          turn: (snapshot?.activeTurn ?? 0) + 1,
          thinking: "",
          text: "",
          tools: [],
          ending: null,
          streaming: true
        }
      ]
      : [...baseMessages]

    const isActivelyRunning =
      showOptimistic || snapshot?.status === "running" || snapshot?.status === "waiting_approval"
    // Keep the live warmup WorkingRow seamlessly visible after `user_message` lands in Convex
    // and before Cloud Run emits its initial `started` / phase event.
    if (
      !showOptimistic &&
      isActivelyRunning &&
      optimisticBase.length > 0 &&
      optimisticBase[optimisticBase.length - 1]!.role === "user"
    ) {
      const lastUser = optimisticBase[optimisticBase.length - 1]!
      optimisticBase.push({
        id: `pending-asst-${lastUser.id}`,
        role: "assistant",
        turn: snapshot?.activeTurn || lastUser.turn,
        thinking: "",
        text: "",
        tools: [],
        ending: null,
        streaming: true
      })
    }
    const activePhase = showOptimistic
      ? "Starting…"
      : (snapshot?.phase ?? undefined)
    const activePhaseDetail = showOptimistic
      ? undefined
      : (snapshot?.phaseDetail ?? undefined)
    const visiblePendingSteers = isActivelyRunning
      ? model.pendingSteers.filter((st) => {
        if (st.sessionId !== model.sessionId) return false
        const alreadyRendered = baseMessages
          .slice(Math.max(0, st.minCount - 1))
          .some((m) => m.role === "user" && m.text === st.text)
        return !alreadyRendered
      })
      : []

    const displayMessages: ReadonlyArray<ChatMessage> =
      visiblePendingSteers.length > 0
        ? [
          ...optimisticBase,
          ...visiblePendingSteers.map(
            (st, idx): ChatMessage => ({
              id: `optimistic-steer-${st.minCount}-${idx}`,
              role: "user",
              turn: snapshot?.activeTurn ?? 1,
              thinking: "",
              text: st.text,
              tools: [],
              ending: null,
              streaming: false
            })
          )
        ]
        : optimisticBase

    const status = showOptimistic ? "running" : (snapshot?.status ?? "starting")
    const running = status === "running" || status === "waiting_approval"
    const activeSessionRunning = showOptimistic
      ? true
      : snapshot !== null && snapshot.sessionId === model.sessionId
        ? running
        : null
    const stats = snapshot?.stats ?? null
    const sessionContextPct = estimateSessionContextPct(displayMessages, model.model)
    const mentionTreeRes = h.queries.mentionWorkspaceTree
    const mentionTreeEntries =
      AsyncResult.isSuccess(mentionTreeRes) && Array.isArray(mentionTreeRes.value?.entries)
        ? mentionTreeRes.value.entries
        : []
    const mentionFiles: ReadonlyArray<ComposerMentionFile> = mentionTreeEntries
      .filter((e) => e.kind === "file")
      .map((e) => ({
        path: e.path,
        name: e.name,
        kind: "file" as const,
        ...(e.size !== undefined ? { size: e.size } : {})
      }))
    const mentionProjRes = h.queries.mentionProjectWorkspace
    const mentionPrs: ReadonlyArray<ComposerMentionPr> =
      AsyncResult.isSuccess(mentionProjRes) &&
      mentionProjRes.value?.workspace !== null &&
      Array.isArray(mentionProjRes.value?.workspace?.pullRequests)
        ? mentionProjRes.value.workspace.pullRequests.map((pr) => ({
          id: pr.id,
          prNumber: pr.prNumber,
          title: pr.title,
          repoSlug: pr.repoSlug,
          ...(pr.branchName ? { branchName: pr.branchName } : {}),
          status: pr.status,
          ...(pr.url ? { url: pr.url } : {})
        }))
        : []
    const mentionConvsRes = h.queries.mentionConversations
    const mentionThreadItems: Array<ComposerMentionThread> = []
    if (
      AsyncResult.isSuccess(mentionConvsRes) &&
      Array.isArray(mentionConvsRes.value?.conversations)
    ) {
      for (const conv of mentionConvsRes.value.conversations.slice(0, 24)) {
        if (conv.id === model.sessionId) continue
        mentionThreadItems.push({
          id: conv.id,
          title: conv.title || `Chat ${conv.id.slice(0, 8)}`,
          kind: "thread",
          detail: conv.workspace || "Conversation"
        })
      }
    }
    if (introspectData) {
      for (const ext of introspectData.sessions.slice(0, 16)) {
        mentionThreadItems.push({
          id: ext.id,
          title: ext.title || ext.id,
          kind: "session",
          detail: ext.harness || ext.cwd || "External session"
        })
      }
    }
    const promptHistory = buildPromptHistoryEntries(displayMessages)

    if (!inChat) {
      const isScrollableUiShowcase = isUiRoute || isUiComposerRoute || isUiDesktopKitRoute
      return ThemeProvider(h, {
        theme: model.theme,
        className: isScrollableUiShowcase ? "flex min-h-screen flex-col" : "flex h-screen flex-col"
      }).children(
        h.header
          .class(
            "flex h-12 shrink-0 items-center justify-between gap-2 border-b border-default bg-surface px-3"
          )
          .children(
            h.div.class("flex items-center gap-2 min-w-0").children(
              Icon(h, { name: isScrollableUiShowcase ? "palette" : "terminal", size: 16 }),
              h.h1.class("truncate text-sm font-medium text-primary").children("OpenAgents"),
              isUiRoute
                ? Badge(h, {
                  color: "discovery",
                  variant: "soft",
                  size: "sm",
                  pill: true,
                  children: "UI Showcase"
                })
                : isUiDesktopKitRoute
                  ? Badge(h, {
                    color: "info",
                    variant: "soft",
                    size: "sm",
                    pill: true,
                    children: "Desktop Kit"
                  })
                  : null
            ),
            h.div.class("flex items-center gap-1.5").children(
              isScrollableUiShowcase
                ? ButtonLink(h, {
                  href: AppRoute.print(AppRoute.UiDesktopKit()),
                  color: "secondary",
                  variant: isUiDesktopKitRoute ? "soft" : "ghost",
                  size: "xs",
                  pill: true,
                  children: [Icon(h, { name: "monitor", size: 13 }), h.span("Desktop Kit")]
                })
                : null,
              isScrollableUiShowcase
                ? ButtonLink(h, {
                  href: AppRoute.print(AppRoute.UiSidebar()),
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  pill: true,
                  children: [Icon(h, { name: "panel-left", size: 13 }), h.span("Sidebar")]
                })
                : null,
              ButtonLink(h, {
                href: AppRoute.print(AppRoute.ChatIndex()),
                color: "secondary",
                variant: "soft",
                size: "xs",
                pill: true,
                attrs: { "data-testid": "nav-chat-link" },
                children: [Icon(h, { name: "terminal", size: 13 }), h.span("Chat")]
              }),
              ThemeToggle(h, {
                theme: model.theme,
                size: "xs",
                onToggle: AppMessage.ToggledTheme()
              })
            )
          ),
        isUiRoute
          ? UiShowcase(h, {
            key: "ui-showcase",
            props: { theme: model.theme },
            onEmit: {
              RequestedToggleTheme: () => AppMessage.ToggledTheme()
            }
          })
          : isUiComposerRoute
            ? UiComposerPage(h, {
              key: "ui-composer-page",
              props: { theme: model.theme },
              onEmit: {
                RequestedToggleTheme: () => AppMessage.ToggledTheme()
              }
            })
            : isUiDesktopKitRoute
              ? UiDesktopKitPage(h, {
                key: "ui-desktop-kit-page",
                props: { theme: model.theme },
                onEmit: {
                  RequestedToggleTheme: () => AppMessage.ToggledTheme()
                }
              })
              : isNotFound
            ? h.main.class("flex flex-1 items-center justify-center p-8").children(
              EmptyMessage(h, {
                icon: "alert-circle",
                title: "Page not found",
                description: "The requested route does not exist.",
                actions: ButtonLink(h, {
                  href: AppRoute.print(AppRoute.Home()),
                  color: "primary",
                  variant: "solid",
                  size: "sm",
                  children: "Return to OpenAgents"
                })
              })
            )
            : null
      )
    }

    const extendedUi = ENABLE_WEB_EXTENDED_WORKSPACE_UI
    const teamsProjectsUi = ENABLE_TEAMS_AND_PROJECTS_UI || extendedUi
    const onProjectsScreen = teamsProjectsUi && model.route._tag === "Projects"
    const onProjectWorkspaceScreen = teamsProjectsUi && model.route._tag === "ProjectWorkspace"
    const onPullRequestsScreen = extendedUi && model.route._tag === "PullRequests"
    const onIssuesScreen = extendedUi && model.route._tag === "Issues"
    const onTeamsScreen = teamsProjectsUi && model.route._tag === "Teams"
    const onEnvironmentsScreen = model.route._tag === "Environments"
    const rawSettingsSection = settingsSectionFromRoute(model.route)
    const settingsSection =
      rawSettingsSection === null
        ? null
        : extendedUi || rawSettingsSection === "general" || rawSettingsSection === "usage"
          ? rawSettingsSection
          : ("general" as const)
    const onSettingsScreen = settingsSection !== null
    const onChatScreen =
      !onProjectsScreen &&
      !onProjectWorkspaceScreen &&
      !onPullRequestsScreen &&
      !onIssuesScreen &&
      !onTeamsScreen &&
      !onEnvironmentsScreen &&
      !onSettingsScreen
    const workspaceProjectId =
      model.route._tag === "ProjectWorkspace" ? model.route.params.id : null
    const workspaceProject =
      workspaceProjectId !== null
        ? (projects.find((p) => p.id === workspaceProjectId) ?? null)
        : null
    const isLoadingConversation = AsyncResult.isInitial(queryResult) && !showOptimistic
    const isEmptyChat = !isLoadingConversation && displayMessages.length === 0
    const headerProject =
      !isEmptyChat && sessionProject !== null
        ? sessionProject
        : (activeProject ?? sessionProject)
    const rawSessionTitle = (snapshot?.title ?? "").trim()
    const sessionTitle =
      rawSessionTitle.length > 0 && rawSessionTitle.toLowerCase() !== "new chat"
        ? rawSessionTitle
        : ""
    const modelShortLabel =
      model.model.includes("/")
        ? model.model.slice(model.model.indexOf("/") + 1)
        : model.model || "gemini-4-neon"
    const fullChatCopyText =
      displayMessages.length > 0
        ? displayMessages
          .map((m) => `${m.role === "user" ? "User" : "OpenAgents"}:\n${m.text}`)
          .join("\n\n")
        : ""

    return ThemeProvider(h, {
      theme: model.theme,
      className: "fixed inset-0 flex h-dvh w-full flex-col overflow-hidden overscroll-none"
    }).children(
      h.div
        .attrs({
          "data-slot": "workspace-shell",
          "data-hydrated": model.authRefresh > 0 ? "true" : undefined
        })
        .children(
        ServiceRail(h, {
          testId: "workspace-service-rail",
          top: [
            ServiceRailButton(h, {
              icon: "panel-left",
              label: "Toggle sidebar",
              title: "Toggle sidebar (⌘B)",
              testId: "toggle-sidebar-btn",
              onClick: AppMessage.ToggledSidebar()
            }),
            h.div.attrs({ "data-slot": "rail-sep" }),
            ServiceRailButton(h, {
              icon: "home",
              label: "Home",
              title: "Home",
              active:
                onChatScreen &&
                model.activeExternalSession === null &&
                !model.paletteOpen,
              testId: "rail-home-btn",
              ...(isDesktop || isMobileNative
                ? { onClick: AppMessage.OpenedChat() }
                : { href: "/", native: true })
            }),
            ServiceRailButton(h, {
              icon: "square-pen",
              label: "New Session",
              title: "New Session (⌃N)",
              testId: "rail-new-chat-btn",
              onClick: AppMessage.ExecutedPaletteAction({ action: "new-chat" })
            }),
            ...(extendedUi && platform.cloud.projectsV2
              ? [
                ServiceRailButton(h, {
                  icon: "git-pull-request",
                  label: "Pull Requests",
                  title: "Pull Requests Inbox",
                  active: onPullRequestsScreen && !model.paletteOpen,
                  testId: "rail-pull-requests-btn",
                  onClick: AppMessage.OpenedPullRequests()
                }),
                ServiceRailButton(h, {
                  icon: "inbox",
                  label: "Issues",
                  title: "Issues Inbox",
                  active: onIssuesScreen && !model.paletteOpen,
                  testId: "rail-issues-btn",
                  onClick: AppMessage.OpenedIssues()
                })
              ]
              : []),
            ...(teamsProjectsUi && platform.cloud.teams
              ? [
                ServiceRailButton(h, {
                  icon: "users",
                  label: "Teams & Collaboration",
                  title: "Teams, Members & Invitations",
                  active: onTeamsScreen && !model.paletteOpen,
                  testId: "rail-teams-btn",
                  onClick: AppMessage.OpenedTeams()
                })
              ]
              : []),
            ...(platform.cloud.environments
              ? [
                ServiceRailButton(h, {
                  icon: "git-branch",
                  label: "Sandbox environments",
                  title: "Sandbox Environments & Pre-cloned Repos",
                  active: onEnvironmentsScreen && !model.paletteOpen,
                  testId: "header-environments-btn",
                  onClick: AppMessage.OpenedEnvironments()
                })
              ]
              : []),
            ...(extendedUi
              ? [
                ServiceRailButton(h, {
                  icon: "search",
                  label: "Open command palette",
                  title: "Command Palette (⌘K)",
                  active: model.paletteOpen,
                  testId: "header-palette-btn",
                  onClick: AppMessage.OpenedPalette()
                })
              ]
              : [])
          ],
          bottom: [
            ServiceRailButton(h, {
              icon: resolveTheme(model.theme) === "dark" ? "sun" : "moon",
              label:
                resolveTheme(model.theme) === "dark"
                  ? "Switch to light mode"
                  : "Switch to dark mode",
              title: resolveTheme(model.theme) === "dark" ? "Light mode" : "Dark mode",
              testId: "rail-theme-toggle",
              onClick: AppMessage.ToggledTheme()
            })
          ]
        }),

        h.div.attrs({ "data-slot": "workspace-frame" }).children(
          model.sidebarOpen
            ? SidebarBackdrop(h, { onClose: AppMessage.ClosedSidebar() })
            : null,
          model.sidebarOpen
            ? Sidebar(h, {
              key: "workspace-sidebar",
              props: {
                activeSessionId: model.sessionId,
                activeSessionRunning,
                activeRouteTag: model.route._tag,
                refreshNonce: model.sidebarRefresh,
                activeTeamId: effectiveTeamId,
                activeProjectId: model.activeProjectId,
                teams: [...teams],
                projects: [...projects],
                pendingInvitationCount: pendingInvitations.length,
                envCount: scopedEnvironments.length,
                workosEnabled: authStatus?.workosEnabled ?? false,
                authChecked: authStatus?.checked ?? false,
                userLabel: authStatus?.label ?? "",
                userEmail: authStatus?.email ?? null,
                signedIn: authStatus?.signedIn ?? false,
                theme: resolveTheme(model.theme),
                creditsBadge,
                appVersion:
                  formatAppVersionLabel({ version: platform.appVersion }) ??
                  (model.webUpdate !== null
                    ? formatAppVersionLabel({
                        version: model.webUpdate.currentVersion,
                        channel: model.webUpdate.channel,
                        commit: model.webUpdate.currentCommit
                      })
                    : null) ??
                  (() => {
                    const env = (import.meta as unknown as { readonly env?: Record<string, unknown> })
                      .env
                    const version =
                      typeof env?.["VITE_OA_BUILD_VERSION"] === "string" &&
                      env["VITE_OA_BUILD_VERSION"].trim().length > 0
                        ? env["VITE_OA_BUILD_VERSION"].trim()
                        : HOME_RELEASE_VERSION
                    const commit =
                      typeof env?.["VITE_OA_BUILD_COMMIT"] === "string"
                        ? env["VITE_OA_BUILD_COMMIT"].trim()
                        : ""
                    const channel =
                      typeof env?.["VITE_OA_BUILD_CHANNEL"] === "string"
                        ? env["VITE_OA_BUILD_CHANNEL"].trim()
                        : ""
                    const isTestEnv = env?.["MODE"] === "test" || env?.["VITEST"] === true
                    const isDevBuild =
                      env?.["VITE_OA_IS_DEV_BUILD"] === "true" ||
                      (!isTestEnv && env?.["DEV"] === true)
                    return formatAppVersionLabel({ version, channel, commit, isDevBuild })
                  })(),
                usageSummary,
                sessionContextPct,
                creditsMicros: effectiveCreditsMicros,
                creditsExpiresAtMs,
                starterClaimed,
                starterCapReached,
                introspect: introspectData,
                activeExternalSessionId: model.activeExternalSession?.id ?? null,
                isDesktop,
                canPickLocalFolder: platform.local.localFilesystem,
                showProjects: teamsProjectsUi && platform.cloud.projectsV2,
                extendedWorkspaceUi: extendedUi,
                ...(desktopHost
                  ? {
                    localFolderLabel: desktopHost.folderLabel,
                    localBranch: desktopHost.gitBranch
                  }
                  : {})
              },
              onEmit: {
                SelectedConversation: ({ id, archived }) =>
                  AppMessage.SelectedConversation({
                    id,
                    ...(archived !== undefined ? { archived } : {})
                  }),
                PerformedUndoableAction: ({ toast }) => AppMessage.ShownUndoToast({ toast }),
                RequestedNewConversation: () => AppMessage.ExecutedPaletteAction({ action: "new-chat" }),
                SelectedExternalSession: ({ session }) =>
                  AppMessage.OpenedExternalSession({ session }),
                SelectedTeam: ({ teamId }) => AppMessage.SelectedTeam({ teamId }),
                SelectedProject: ({ projectId }) => {
                  const picked = projectId ? projects.find((p) => p.id === projectId) : undefined
                  return AppMessage.SelectedProject({
                    projectId,
                    defaultEnvironmentId: picked?.defaultEnvironmentId ?? null,
                    defaultModel: picked?.defaultModel ?? null
                  })
                },
                RequestedOpenPalette: () => AppMessage.OpenedPalette(),
                RequestedOpenEnvironments: () => AppMessage.OpenedEnvironments(),
                RequestedOpenTeams: () => AppMessage.OpenedTeams(),
                RequestedOpenProjects: () => AppMessage.OpenedProjects(),
                RequestedPickFolder: () => AppMessage.RequestedPickFolder(),
                RequestedDesktopSignIn: () => AppMessage.RequestedDesktopSignIn(),
                RequestedOpenSettings: () => AppMessage.OpenedSettings({ section: "general" }),
                RequestedOpenCredits: () => AppMessage.OpenedSettings({ section: "usage" }),
                RequestedOpenClaimCredits: () => AppMessage.OpenedClaimCredits(),
                RequestedRefreshUsage: () => AppMessage.RefreshedBalance(),
                RequestedRefreshIntrospect: () => AppMessage.RefreshedIntrospect(),
                RequestedToggleTheme: () => AppMessage.ToggledTheme(),
                RequestedSignOut: () => AppMessage.RequestedSignOut(),
                RequestedTalkToBriefing: ({ prompt }) =>
                  AppMessage.OpenedChatWithPrompt({ prompt }),
                RequestedFiveVersionsBriefing: ({ prompt }) =>
                  AppMessage.OpenedChatWithPrompt({ prompt }),
                RequestedClose: () => AppMessage.ClosedSidebar()
              }
            })
            : null,

          h.div.class("flex flex-1 flex-col min-w-0 min-h-0 overflow-hidden").children(
            h.header
              .attrs({
                "data-slot": "workspace-header",
                "data-mobile": model.isMobile ? "true" : undefined,
                "data-quiet": onChatScreen && isEmptyChat ? "true" : undefined
              })
              .children(
                h.div.class("flex items-center gap-2 min-w-0 flex-1").children(
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: model.isMobile ? "sm" : "xs",
                    uniform: true,
                    className: "md:hidden shrink-0",
                    attrs: {
                      "aria-label": "Toggle sidebar",
                      "data-testid": "mobile-toggle-sidebar-btn"
                    },
                    onClick: AppMessage.ToggledSidebar(),
                    children: Icon(h, { name: "panel-left", size: model.isMobile ? 17 : 15 })
                  }),
                  onProjectsScreen || onProjectWorkspaceScreen
                    ? Icon(h, { name: "briefcase", size: 15 })
                    : onPullRequestsScreen
                      ? Icon(h, { name: "git-pull-request", size: 15 })
                      : onIssuesScreen
                        ? Icon(h, { name: "inbox", size: 15 })
                        : onTeamsScreen
                          ? Icon(h, { name: "users", size: 15 })
                          : onEnvironmentsScreen
                            ? Icon(h, { name: "git-branch", size: 15 })
                            : onSettingsScreen
                              ? Icon(h, {
                                name:
                                  settingsSection === "accounts"
                                    ? "layers"
                                    : settingsSection === "notifications"
                                      ? "bell"
                                      : settingsSection === "voice"
                                        ? "mic"
                                        : settingsSection === "usage"
                                          ? "activity"
                                          : "settings",
                                size: 15
                              })
                              : !model.isMobile || status === "running"
                                ? StatusDot(h, { status })
                                : null,
                  onProjectsScreen
                    ? h.h1
                      .attrs({ "data-testid": "workspace-header-title" })
                      .class("oa-text-13 truncate font-medium text-primary")
                      .children("Projects")
                    : onPullRequestsScreen
                      ? h.h1
                        .attrs({ "data-testid": "workspace-header-title" })
                        .class("oa-text-13 truncate font-medium text-primary")
                        .children("Pull Requests")
                      : onIssuesScreen
                        ? h.h1
                          .attrs({ "data-testid": "workspace-header-title" })
                          .class("oa-text-13 truncate font-medium text-primary")
                          .children("Issues")
                        : onProjectWorkspaceScreen
                      ? h.div.class("flex min-w-0 items-center gap-1.5").children(
                        h.h1
                          .attrs({ "data-testid": "workspace-header-title" })
                          .class("oa-text-13 truncate font-medium text-primary")
                          .children(
                            h.span
                              .attrs({ "data-testid": "workspace-header-project" })
                              .children(workspaceProject?.name ?? "Project")
                          ),
                        workspaceProject?.paused
                          ? Badge(h, {
                            color: "warning",
                            variant: "soft",
                            size: "sm",
                            children: "Paused"
                          })
                          : null
                      )
                      : onTeamsScreen
                        ? h.h1
                          .attrs({ "data-testid": "workspace-header-title" })
                          .class("oa-text-13 truncate font-medium text-primary")
                          .children("Teams")
                        : onEnvironmentsScreen
                          ? h.h1
                            .attrs({ "data-testid": "workspace-header-title" })
                            .class("oa-text-13 truncate font-medium text-primary")
                            .children("Environments")
                          : onSettingsScreen
                            ? h.h1
                              .attrs({ "data-testid": "workspace-header-title" })
                              .class("oa-text-13 truncate font-medium text-primary")
                              .children(
                                settingsSection === "accounts"
                                  ? "Settings / Connected Accounts"
                                  : settingsSection === "notifications"
                                    ? "Settings / Notifications"
                                    : settingsSection === "voice"
                                      ? "Settings / Voice"
                                      : settingsSection === "usage"
                                        ? "Settings / Usage & Credits"
                                        : "Settings"
                              )
                            : headerProject !== null && sessionTitle.length > 0
                        ? h.div.class("flex min-w-0 items-center gap-1.5").children(
                          h.span
                            .attrs({ "data-testid": "workspace-header-project" })
                            .class("oa-text-13 max-w-[12rem] shrink-0 truncate font-medium text-secondary")
                            .children(headerProject.name),
                          h.span
                            .attrs({ "aria-hidden": "true" })
                            .class("oa-text-13 shrink-0 text-tertiary")
                            .children("/"),
                          h.h1
                            .attrs({ "data-testid": "workspace-header-title" })
                            .class("oa-text-13 truncate font-medium text-primary")
                            .children(sessionTitle)
                        )
                        : headerProject !== null
                          ? h.h1
                            .attrs({ "data-testid": "workspace-header-title" })
                            .class("oa-text-13 truncate font-medium text-primary")
                            .children(
                              h.span
                                .attrs({ "data-testid": "workspace-header-project" })
                                .children(headerProject.name)
                            )
                          : h.h1
                            .attrs({ "data-testid": "workspace-header-title" })
                            .class("oa-text-13 truncate font-medium text-primary")
                            .children(sessionTitle || "OpenAgents")
                ),
                h.div.class("flex shrink-0 items-center gap-1.5").children(
                  onProjectWorkspaceScreen
                    ? Button(h, {
                      color: "secondary",
                      variant: model.projectOverviewOpen ? "soft" : "ghost",
                      size: "xs",
                      attrs: {
                        "data-testid": "toggle-project-overview-btn",
                        title: "Toggle Overview panel"
                      },
                      onClick: AppMessage.ToggledProjectOverview(),
                      children: [Icon(h, { name: "panel-right", size: 13 }), h.span("Overview")]
                    })
                    : null,
                  onProjectWorkspaceScreen
                    ? Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: "xs",
                      attrs: {
                        "data-testid": "open-project-settings-btn",
                        title: "Project settings"
                      },
                      onClick: AppMessage.OpenedProjectSettings(),
                      children: [Icon(h, { name: "settings", size: 13 }), h.span("Settings")]
                    })
                    : null,
                  !isDesktop &&
                  !model.isMobile &&
                  onChatScreen &&
                  authStatus?.workosEnabled &&
                  authStatus.checked &&
                  authStatus.signedIn &&
                  !authStatus.githubConnected
                    ? ButtonLink(h, {
                      href:
                        model.sessionId && model.sessionId !== "demo"
                          ? `/api/auth/github/connect?return_to=${encodeURIComponent(`/chat/${model.sessionId}`)}`
                          : "/api/auth/github/connect",
                      color: "primary",
                      variant: "soft",
                      size: "xs",
                      pill: true,
                      className: "hidden md:inline-flex",
                      attrs: { "data-testid": "header-connect-github" },
                      children: [
                        Icon(h, { name: "git-branch", size: 12 }),
                        h.span("Connect GitHub")
                      ]
                    })
                    : null,
                  onChatScreen && !model.isMobile && !isEmptyChat && !isLoadingConversation
                    ? h.span.class("hidden md:inline-flex").children(
                      CopyButton(h, {
                        key: `copy-chat-${model.sessionId}`,
                        props: {
                          copyValue: fullChatCopyText,
                          size: "xs",
                          variant: "ghost",
                          color: "secondary",
                          uniform: true,
                          ariaLabel: "Copy chat"
                        }
                      })
                    )
                    : null,
                  onChatScreen && !model.isMobile && !model.sidebarOpen
                    ? Button(h, {
                      color: "secondary",
                      variant: "soft",
                      size: "xs",
                      pill: true,
                      className: "hidden md:inline-flex",
                      attrs: {
                        "aria-label": "Open live usage and credits",
                        title: "Live usage & USD credits",
                        "data-testid": "header-usage-pill"
                      },
                      onClick: AppMessage.OpenedSettings({ section: "usage" }),
                      children: [
                        Icon(h, { name: "activity", size: 12 }),
                        h.span.class("font-mono tabular-nums").children(
                          effectiveCreditsMicros > 0
                            ? `${formatUsdSpend(effectiveCreditsMicros)} · ${sessionContextPct}%`
                            : `${formatUsdSpend(usageSummary?.todayUsdMicros ?? 0)} · ${sessionContextPct}%`
                        )
                      ]
                    })
                    : null,
                  onChatScreen && (!model.sidebarOpen || model.isMobile)
                    ? Button(h, {
                      color: "secondary",
                      variant: "ghost",
                      size: model.isMobile ? "sm" : "xs",
                      uniform: true,
                      attrs: {
                        "aria-label": "New chat",
                        title: model.isMobile ? "New chat" : "New chat (⌃N)",
                        "data-testid": "header-new-chat-btn"
                      },
                      onClick: AppMessage.ExecutedPaletteAction({ action: "new-chat" }),
                      children: Icon(h, { name: "square-pen", size: model.isMobile ? 16 : 14 })
                    })
                    : null,
                  extendedUi &&
                  onChatScreen &&
                  !model.isMobile &&
                  !isEmptyChat &&
                  !isLoadingConversation &&
                  !model.inspectorOpen &&
                  model.activityLogMode !== "zen"
                    ? Button(h, {
                      color: "secondary",
                      variant: model.threadDetailsOpen ? "soft" : "ghost",
                      size: "xs",
                      uniform: true,
                      className: "hidden xl:inline-flex",
                      attrs: {
                        "aria-label": "Toggle thread details",
                        "aria-pressed": String(model.threadDetailsOpen),
                        title: "Toggle thread details card",
                        "data-testid": "toggle-thread-details-btn"
                      },
                      onClick: AppMessage.ToggledThreadDetails(),
                      children: Icon(h, { name: "sliders", size: 14 })
                    })
                    : null,
                  extendedUi &&
                  onChatScreen &&
                  !model.isMobile &&
                  (model.isUltrawide || model.splitThreadId !== null) &&
                  !isEmptyChat &&
                  !isLoadingConversation &&
                  model.activityLogMode !== "zen"
                    ? Button(h, {
                      color: "secondary",
                      variant: model.splitThreadId !== null ? "soft" : "ghost",
                      size: "xs",
                      uniform: true,
                      className: "hidden xl:inline-flex",
                      attrs: {
                        "aria-label":
                          model.splitThreadId !== null
                            ? "Close split-thread compare"
                            : "Compare another thread side-by-side",
                        "aria-pressed": String(model.splitThreadId !== null),
                        title: "Split-thread compare (⌘⌥\\)",
                        "data-testid": "toggle-split-thread-btn"
                      },
                      onClick: AppMessage.ToggledSplitThreadCompare(),
                      children: Icon(h, { name: "columns", size: 14 })
                    })
                    : null,
                  extendedUi && onChatScreen && !model.isMobile
                    ? Button(h, {
                      color: "secondary",
                      variant: model.btwOpen ? "soft" : "ghost",
                      size: "xs",
                      uniform: true,
                      className: "hidden md:inline-flex",
                      attrs: {
                        "aria-label": "Quick Side Question (/btw)",
                        title: "Quick Side Question (/btw, ⌘⇧K)",
                        "data-testid": "header-btw-btn"
                      },
                      onClick: AppMessage.OpenedBtw(),
                      children: Icon(h, { name: "message-square", size: 14 })
                    })
                    : null,
                  extendedUi && onChatScreen && !model.isMobile
                    ? Button(h, {
                      color: "secondary",
                      variant: model.inspectorOpen ? "soft" : "ghost",
                      size: "xs",
                      uniform: true,
                      className: "hidden md:inline-flex",
                      attrs: {
                        "aria-label": "Toggle inspector",
                        title: "Toggle IDE Inspector (⌘\\)",
                        "data-testid": "toggle-inspector-btn"
                      },
                      onClick: AppMessage.ToggledInspector(),
                      children: Icon(h, { name: "panel-right", size: 14 })
                    })
                    : null
                )
              ),

            onTeamsScreen
                  ? TeamsPage(h, {
                    key: "teams-page",
                    props: {
                      activeTeamId: effectiveTeamId,
                      teams: [...teams],
                      pendingInvitations: [...pendingInvitations],
                      environments: [...allEnvironments],
                      currentAccountEmail: authStatus?.email ?? null,
                      cloudState: teamsCloud.state,
                      cloudError: teamsCloud.error
                    },
                    onEmit: {
                      SelectedTeam: ({ teamId }) => AppMessage.SelectedTeam({ teamId }),
                      ChangedTeams: ({ selectTeamId }) => AppMessage.RefreshedTeams({ selectTeamId }),
                      RequestedSignIn: () => AppMessage.RequestedDesktopSignIn(),
                      RequestedRetry: () => AppMessage.RetriedCloudSync()
                    }
                  })
                  : onProjectsScreen
              ? ProjectsPage(h, {
                key: "projects-page",
                props: {
                  activeTeamId: effectiveTeamId,
                  activeTeamName: activeTeam?.name ?? null,
                  activeProjectId: model.activeProjectId,
                  projects: [...projects],
                  environments: [...scopedEnvironments],
                  cachedRepos: [...cachedRepos],
                  cloudState: projectsCloud.state,
                  cloudError: projectsCloud.error
                },
                onEmit: {
                  SelectedProject: ({ projectId }) => {
                    const picked = projectId ? projects.find((p) => p.id === projectId) : undefined
                    return AppMessage.SelectedProject({
                      projectId,
                      defaultEnvironmentId: picked?.defaultEnvironmentId ?? null,
                      defaultModel: picked?.defaultModel ?? null
                    })
                  },
                  ChangedProjects: ({ selectProjectId }) =>
                    AppMessage.RefreshedProjects({ selectProjectId }),
                  RequestedOpenTeams: () => AppMessage.OpenedTeams(),
                  RequestedSignIn: () => AppMessage.RequestedDesktopSignIn(),
                  RequestedRetry: () => AppMessage.RetriedCloudSync()
                }
              })
              : onPullRequestsScreen
                ? PullRequestsInboxPage(h, {
                  key: "pull-requests-inbox-page",
                  props: {
                    projects: [...projects],
                    cloudState: projectsCloud.state,
                    cloudError: projectsCloud.error
                  },
                  onEmit: {
                    RequestedOpenProject: ({ projectId }) =>
                      AppMessage.OpenedProjectWorkspace({ projectId }),
                    RequestedOpenSession: ({ conversationId }) =>
                      AppMessage.SelectedConversation({ id: conversationId }),
                    RequestedSignIn: () => AppMessage.RequestedDesktopSignIn(),
                    RequestedRetry: () => AppMessage.RetriedCloudSync()
                  }
                })
                : onIssuesScreen
                  ? IssuesInboxPage(h, {
                    key: "issues-inbox-page",
                    props: {
                      projects: [...projects],
                      cloudState: projectsCloud.state,
                      cloudError: projectsCloud.error
                    },
                    onEmit: {
                      RequestedOpenProject: ({ projectId }) =>
                        AppMessage.OpenedProjectWorkspace({ projectId }),
                      RequestedOpenSession: ({ conversationId }) =>
                        AppMessage.SelectedConversation({ id: conversationId }),
                      RequestedSignIn: () => AppMessage.RequestedDesktopSignIn(),
                      RequestedRetry: () => AppMessage.RetriedCloudSync()
                    }
                  })
                  : onProjectWorkspaceScreen && workspaceProjectId !== null
                ? ProjectWorkspacePage(h, {
                  key: `project-workspace-${workspaceProjectId}`,
                  props: {
                    projectId: workspaceProjectId,
                    environments: [...allEnvironments],
                    teams: [...teams],
                    providerAccounts: [...providerAccounts],
                    desktopHosts: [...desktopHosts],
                    cachedRepos: [...cachedRepos],
                    defaultModel: model.model,
                    defaultEffort: model.effort,
                    gated: model.gated,
                    executionMode: model.executionMode,
                    voiceState: model.voiceState,
                    voiceDuplexActive: model.voiceDuplexActive,
                    voiceLevel: model.voiceLevel,
                    voicePartial: model.voicePartial,
                    voiceError: model.voiceError,
                    speakingMessageId: model.speakingMessageId,
                    overviewOpen: model.projectOverviewOpen,
                    settingsOpen: model.projectSettingsOpen,
                    ...(model.pendingDeepLinkThreadId !== null
                      ? { initialSelectedThreadId: model.pendingDeepLinkThreadId }
                      : {}),
                    signedIn: authSignedIn,
                    authChecked,
                    isDesktop,
                    ...(authCloudStatus !== undefined ? { cloudStatus: authCloudStatus } : {})
                  },
                  onEmit: {
                    RequestedOpenSession: ({ conversationId }) =>
                      AppMessage.SelectedConversation({ id: conversationId }),
                    RequestedOpenSettings: () => AppMessage.OpenedProjectSettings(),
                    RequestedCloseSettings: () => AppMessage.ClosedProjectSettings(),
                    ChangedProjects: () => AppMessage.RefreshedProjects({}),
                    DeletedProject: () => AppMessage.OpenedProjects(),
                    RequestedToggleDictation: () => AppMessage.ToggledDictation(),
                    RequestedToggleLiveVoice: () => AppMessage.ToggledLiveVoice(),
                    RequestedStopVoice: () => AppMessage.StoppedVoice(),
                    RequestedToggleSpeakMessage: ({ messageId, text }) =>
                      AppMessage.ToggledSpeakMessage({ messageId, text }),
                    RequestedSignIn: () => AppMessage.RequestedDesktopSignIn(),
                    RequestedRetry: () => AppMessage.RetriedCloudSync()
                  }
                })
                : onEnvironmentsScreen
                ? EnvironmentsPage(h, {
                  key: `environments-page-${effectiveTeamId ?? "personal"}`,
                  props: {
                    activeEnvId: activeEnv.id,
                    environments: [...scopedEnvironments],
                    cachedRepos: [...cachedRepos],
                    activeTeamId: effectiveTeamId,
                    activeTeamName: activeTeam?.name ?? null,
                    teams: [...teams],
                    activeProjectName: activeProject?.name ?? null,
                    activeProjectRepos: activeProject ? [...activeProject.repos] : [],
                    workosEnabled: authStatus?.workosEnabled ?? false,
                    signedIn: authSignedIn,
                    userLabel: authStatus?.label ?? "",
                    githubConnected: authStatus?.githubConnected ?? false,
                    githubNeedsReauth: authStatus?.githubNeedsReauth ?? false,
                    githubLogin: authStatus?.githubLogin ?? null,
                    githubScopes: [...(authStatus?.githubScopes ?? [])],
                    isDesktop,
                    authChecked,
                    cloudState: envCloud.state,
                    cloudError: envCloud.error
                  },
                  onEmit: {
                    SelectedEnvironment: ({ id }) => AppMessage.SelectedEnvironment({ id }),
                    ChangedEnvironments: ({ selectId }) =>
                      AppMessage.RefreshedEnvironments({ selectId }),
                    ChangedAuth: () => AppMessage.RefreshedAuth(),
                    RequestedSignIn: () => AppMessage.RequestedDesktopSignIn(),
                    RequestedRetry: () => AppMessage.RetriedCloudSync()
                  }
                })
                : onSettingsScreen && settingsSection !== null
                ? SettingsPage(h, {
                  key: "settings-page",
                  props: {
                    section: settingsSection,
                    theme: model.theme,
                    executionMode: model.executionMode,
                    sessionId: model.sessionId,
                    userLabel: authStatus?.label ?? "",
                    userEmail: authStatus?.email ?? null,
                    initials: getAccountInitials(authStatus?.label || authStatus?.email || "Account"),
                    signedIn: authSignedIn,
                    workosEnabled: authStatus?.workosEnabled ?? false,
                    githubConnected: authStatus?.githubConnected ?? false,
                    githubNeedsReauth: authStatus?.githubNeedsReauth ?? false,
                    githubLogin: authStatus?.githubLogin ?? null,
                    githubScopes: authStatus?.githubScopes ?? [],
                    balance: accountBalance,
                    usageSummary,
                    sessionContextPct,
                    voiceAutoSpeak: model.voiceAutoSpeak,
                    voiceSpeechRate: model.voiceSpeechRate,
                    voiceVadSilenceMs: model.voiceVadSilenceMs,
                    voiceMicrophoneDeviceId: model.voiceMicrophoneDeviceId,
                    voiceSilenceFiltering: model.voiceSilenceFiltering,
                    voiceRemoveFillerWords: model.voiceRemoveFillerWords,
                    voiceCustomDictionary: [...model.voiceCustomDictionary],
                    activityLogMode: model.activityLogMode,
                    minimapEnabled: model.minimapEnabled,
                    autoSettleInactiveDays: model.autoSettleInactiveDays,
                    announcerLevel: model.announcerLevel,
                    keybindingOverrides: [...model.keybindingOverrides],
                    isDesktop,
                    authChecked
                  },
                  onEmit: {
                    SelectedSection: ({ section }) => AppMessage.OpenedSettings({ section }),
                    SelectedTheme: ({ theme }) => AppMessage.SelectedTheme({ theme }),
                    SelectedMode: ({ mode }) => AppMessage.SelectedMode({ mode }),
                    ChangedActivityLogMode: ({ mode }) => AppMessage.ChangedActivityLogMode({ mode }),
                    ChangedMinimapEnabled: ({ enabled }) => AppMessage.ChangedMinimapEnabled({ enabled }),
                    ChangedAutoSettleDays: ({ days }) => AppMessage.ChangedAutoSettleDays({ days }),
                    ChangedAnnouncerLevel: ({ level }) => AppMessage.ChangedAnnouncerLevel({ level }),
                    RequestedRunAutoSettle: () => AppMessage.RequestedRunAutoSettle(),
                    UpdatedKeybindingOverride: ({ command, key }) =>
                      AppMessage.UpdatedKeybindingOverride({ command, key }),
                    ResetKeybindingCommand: ({ command }) =>
                      AppMessage.ResetKeybindingCommand({ command }),
                    ResetAllKeybindings: () => AppMessage.ResetAllKeybindings(),
                    ChangedVoiceSettings: (patch) => AppMessage.UpdatedVoiceSettings(patch),
                    RequestedOpenEnvironments: () => AppMessage.OpenedEnvironments(),
                    RequestedOpenTeams: () => AppMessage.OpenedTeams(),
                    ChangedAuth: () => AppMessage.RefreshedAuth(),
                    RequestedRefreshBalance: () => AppMessage.RefreshedBalance(),
                    RequestedSignIn: () => AppMessage.RequestedDesktopSignIn(),
                    RequestedSignOut: () => AppMessage.RequestedSignOut(),
                    RequestedConnectRuntime: ({ prompt }) =>
                      AppMessage.OpenedChatWithPrompt({ prompt })
                  }
                })
                : model.activeExternalSession !== null
                ? ExternalSessionView(h, {
                  key: `external-session-${model.activeExternalSession.id}`,
                  props: { session: model.activeExternalSession },
                  onEmit: {
                    RequestedClose: () => AppMessage.ClosedExternalSession(),
                    UpdatedSessions: () => AppMessage.RefreshedDesktopHost()
                  }
                })
                : (() => {
                  const findMatches = model.findOpen
                    ? findMatchesInMessages(displayMessages, model.findQuery, {
                        caseSensitive: model.findCaseSensitive
                      })
                    : []
                  const clampedFindIdx =
                    findMatches.length > 0
                      ? ((model.findActiveIndex % findMatches.length) + findMatches.length) %
                        findMatches.length
                      : 0
                  const activeFindMatch = findMatches[clampedFindIdx] ?? null
                  const activeFindOccurrenceParsed =
                    activeFindMatch !== null
                      ? Number.parseInt(
                          activeFindMatch.id.slice(activeFindMatch.messageId.length + 1),
                          10
                        )
                      : Number.NaN
                  const activeFindOccurrenceIndex = Number.isFinite(activeFindOccurrenceParsed)
                    ? activeFindOccurrenceParsed
                    : null
                  const findMatchedMessageIds = new Set(findMatches.map((m) => m.messageId))
                  const activeMinimapIdx =
                    model.activeMinimapMessageId !== null
                      ? displayMessages.findIndex((m) => m.id === model.activeMinimapMessageId)
                      : -1
                  const effectiveScrollIndex =
                    model.findOpen && activeFindMatch !== null
                      ? activeFindMatch.messageIndex
                      : model.scrollToMessageIndex
                  const showThreadDetailsCard =
                    !isEmptyChat &&
                    !isLoadingConversation &&
                    !model.inspectorOpen &&
                    model.activityLogMode !== "zen" &&
                    model.threadDetailsOpen
                  const detailsExecutionTarget: "cloud" | "desktop" =
                    snapshot?.executionTarget === "desktop" ? "desktop" : "cloud"
                  const matchedDesktopHost =
                    detailsExecutionTarget === "desktop" && snapshot?.desktopHostId
                      ? desktopHosts.find((host) => host.id === snapshot.desktopHostId)
                      : undefined
                  const detailsTargetLabel =
                    detailsExecutionTarget === "desktop"
                      ? matchedDesktopHost?.label || desktopHost?.folderLabel || "Desktop Host"
                      : "Cloud Sandbox"
                  const detailsPrimaryRepo = effectiveEnvRepos[0]?.slug
                  const detailsBranchLabel = isDesktop
                    ? desktopHost?.gitBranch || effectiveEnvRepos[0]?.ref || "local"
                    : effectiveEnvRepos[0]?.ref ||
                      (effectiveEnvRepos.length > 1 ? `${effectiveEnvRepos.length} repos` : "main")
                  const effectiveRuntimeCaps =
                    activeRuntimeRecord?.capabilities ?? snapshot?.runtimeCapabilities ?? null
                  const projectExplicitlyRepoLess =
                    effectiveProject !== null &&
                    effectiveProject.repos.length === 0 &&
                    (effectiveProject.githubRepo?.trim().length ?? 0) === 0 &&
                    !(effectiveProject.defaultEnvironmentId && activeEnv.repos.length > 0)
                  const activeWorkspaceMode = inferWorkspaceMode({
                    hasGitRepo: projectExplicitlyRepoLess
                      ? false
                      : isDesktop
                        ? Boolean(desktopHost?.gitBranch?.trim()) || effectiveEnvRepos.length > 0
                        : effectiveEnvRepos.length > 0,
                    repoCount: projectExplicitlyRepoLess ? 0 : effectiveEnvRepos.length,
                    workspacePath: snapshot?.cwd,
                    runtimeHasWorkspaceFs: effectiveRuntimeCaps?.hasWorkspaceFs
                  })

                  const primaryMain = h.main
                    .attrs({
                      "data-slot": "chat-main",
                      "data-empty": String(isEmptyChat),
                      "data-zen-mode": model.activityLogMode === "zen" ? "true" : undefined,
                      "data-activity-mode": model.activityLogMode
                    })
                    .class(
                      isEmptyChat
                        ? "flex flex-1 flex-col min-w-0 min-h-0 overflow-y-auto overflow-x-hidden"
                        : "relative flex flex-1 flex-col min-w-0 min-h-0 overflow-hidden"
                    )
                    .children(
                      ThreadFindBar(h, {
                        key: `thread-find-${model.sessionId}`,
                        props: {
                          open: model.findOpen,
                          query: model.findQuery,
                          caseSensitive: model.findCaseSensitive,
                          matchCount: findMatches.length,
                          activeMatchIndex: clampedFindIdx
                        },
                        onEmit: {
                          ChangedQuery: ({ query }) => AppMessage.ChangedFindQuery({ query }),
                          ToggledCaseSensitive: () => AppMessage.ToggledFindCaseSensitive(),
                          RequestedNext: () => {
                            const nextIdx =
                              findMatches.length > 0 ? (clampedFindIdx + 1) % findMatches.length : 0
                            return AppMessage.MovedFindMatch({
                              delta: 1,
                              totalMatches: findMatches.length,
                              ...(findMatches[nextIdx] !== undefined
                                ? { targetMessageIndex: findMatches[nextIdx]!.messageIndex }
                                : {})
                            })
                          },
                          RequestedPrev: () => {
                            const prevIdx =
                              findMatches.length > 0
                                ? (clampedFindIdx - 1 + findMatches.length) % findMatches.length
                                : 0
                            return AppMessage.MovedFindMatch({
                              delta: -1,
                              totalMatches: findMatches.length,
                              ...(findMatches[prevIdx] !== undefined
                                ? { targetMessageIndex: findMatches[prevIdx]!.messageIndex }
                                : {})
                            })
                          },
                          RequestedClose: () => AppMessage.ClosedFindInThread()
                        }
                      }),

                      missingPreferredEnvWarning
                        ? h.div
                            .class("mx-auto mt-2 flex w-full max-w-3xl items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-primary")
                            .attrs({
                              role: "alert",
                              "data-testid": "missing-environment-banner"
                            })
                            .children(
                              h.span.class("inline-flex items-center gap-1.5").children(
                                Icon(h, { name: "warning", size: 13 }),
                                `Your previously selected environment could not be restored, so this chat is using "${activeEnv.name}". Choose an environment before sending if you intended a different repository.`
                              ),
                              Button(h, {
                                color: "secondary",
                                variant: "outline",
                                size: "2xs",
                                attrs: { "data-testid": "missing-environment-open-btn" },
                                onClick: AppMessage.OpenedEnvironments(),
                                children: "Environments"
                              })
                            )
                        : null,

                      model.activeConversationArchived
                        ? h.div
                            .class("mx-auto mt-2 flex w-full max-w-3xl items-center justify-between gap-2 rounded-lg border border-default bg-surface-secondary px-3 py-2 text-xs text-secondary")
                            .attrs({
                              role: "status",
                              "data-testid": "archived-thread-banner"
                            })
                            .children(
                              h.span.class("inline-flex items-center gap-1.5").children(
                                Icon(h, { name: "archive", size: 13 }),
                                "Archived thread (read-only). Restore to resume messaging."
                              ),
                              Button(h, {
                                color: "primary",
                                variant: "solid",
                                size: "2xs",
                                attrs: { "data-testid": "archived-thread-restore-btn" },
                                onClick: AppMessage.RestoredActiveArchivedThread(),
                                children: [Icon(h, { name: "rotate-ccw", size: 12 }), "Restore"]
                              })
                            )
                        : null,

                      streamError !== null && streamError !== model.dismissedStreamError ||
                        (snapshot?.lastError && snapshot.lastError !== model.dismissedWorkerError)
                        ? h.div
                          .class(
                            "relative z-20 mx-auto flex w-full max-w-3xl shrink-0 flex-col gap-2 px-3.5 pt-3 sm:px-6"
                          )
                          .children(
                            streamError !== null && streamError !== model.dismissedStreamError
                              ? ErrorBanner(h, {
                                key: `stream-err-${model.sessionId}-${streamError.slice(0, 32)}`,
                                props: {
                                  rawError: streamError,
                                  source: "stream",
                                  sessionId: model.sessionId,
                                  testId: "stream-error"
                                },
                                onEmit: {
                                  Dismissed: () =>
                                    AppMessage.DismissedStreamError({ error: streamError })
                                }
                              })
                              : null,
                            snapshot?.lastError && snapshot.lastError !== model.dismissedWorkerError
                              ? ErrorBanner(h, {
                                key: `worker-err-${model.sessionId}-${snapshot.lastError.slice(0, 32)}`,
                                props: {
                                  rawError: snapshot.lastError,
                                  source: "worker",
                                  sessionId: model.sessionId,
                                  testId: "worker-error"
                                },
                                onEmit: {
                                  Dismissed: () =>
                                    AppMessage.DismissedWorkerError({ error: snapshot.lastError! })
                                }
                              })
                              : null
                          )
                        : null,

                      isLoadingConversation
                        ? h.div
                          .attrs({ "data-testid": "transcript-loading" })
                          .class("flex flex-1 items-center justify-center px-6 py-10")
                          .children(LoadingIndicator(h, { size: 18, label: "Loading conversation" }))
                        : isEmptyChat
                          ? renderEmptyHero(h)
                          : renderTranscript(h, displayMessages, {
                            sessionId: model.sessionId,
                            projectId: effectiveProject?.id ?? snapshot?.projectId ?? null,
                            running,
                            providerLabel: activeProviderLabel,
                            theme: resolveTheme(model.theme),
                            modelLabel: modelShortLabel,
                            lastStats: stats,
                            phase: activePhase,
                            phaseDetail: activePhaseDetail,
                            extraBottomClearance:
                              Boolean(snapshot?.pendingPermit) ||
                              (snapshot?.todos.length ?? 0) > 0 ||
                              (snapshot?.queuedTurns?.length ?? 0) > 0 ||
                              model.composerHasError ||
                              model.voiceState !== "off",
                            speakingMessageId: model.speakingMessageId,
                            resolvedMcpElicitations: model.resolvedMcpElicitations,
                            submittingMcpElicitationKey: model.submittingMcpElicitationKey,
                            mcpElicitationErrors: model.mcpElicitationErrors,
                            activityLogMode: model.activityLogMode,
                            findOpen: model.findOpen,
                            findQuery: model.findQuery,
                            findCaseSensitive: model.findCaseSensitive,
                            findMatchedMessageIds,
                            activeFindMessageId: activeFindMatch?.messageId ?? null,
                            activeFindOccurrenceIndex,
                            minimapEnabled: model.minimapEnabled,
                            activeMinimapMessageId: model.activeMinimapMessageId,
                            detailsCardVisible: showThreadDetailsCard,
                            scrollToMessageIndex: effectiveScrollIndex,
                            onMinimapJump: (messageId) => {
                              const idx = displayMessages.findIndex((m) => m.id === messageId)
                              return AppMessage.JumpedMinimapMessage({
                                messageId,
                                messageIndex: idx >= 0 ? idx : 0
                              })
                            },
                            onMinimapPrevTurn: () => {
                              const cur = activeMinimapIdx >= 0 ? activeMinimapIdx : displayMessages.length - 1
                              const nextIdx = Math.max(0, cur - 1)
                              const target = displayMessages[nextIdx]
                              return AppMessage.JumpedMinimapMessage({
                                messageId: target?.id ?? "",
                                messageIndex: nextIdx
                              })
                            },
                            onMinimapNextTurn: () => {
                              const cur = activeMinimapIdx >= 0 ? activeMinimapIdx : 0
                              const nextIdx = Math.min(Math.max(0, displayMessages.length - 1), cur + 1)
                              const target = displayMessages[nextIdx]
                              return AppMessage.JumpedMinimapMessage({
                                messageId: target?.id ?? "",
                                messageIndex: nextIdx
                              })
                            },
                            onForkFromMessage: ({ messageId }) =>
                              AppMessage.ForkedFromMessage({ messageId }),
                            onEditPrompt: (text) => AppMessage.EditedPrompt({ text }),
                      onToggleSpeak: ({ messageId, text }) =>
                        AppMessage.ToggledSpeakMessage({ messageId, text }),
                      onRetryPrompt: (prompt) =>
                        AppMessage.PickedSuggestion({
                          prompt,
                          environmentId: activeEnv.id,
                          repos: [...effectiveEnvRepos],
                          setupCommand: activeEnv.setupCommand,
                          messageCount: baseMessages.length
                        }),
                      onMcpElicitationDecision: (payload) => {
                        const targetProjectId = effectiveProject?.id ?? snapshot?.projectId
                        return AppMessage.DecidedMcpElicitation({
                          ...payload,
                          ...(targetProjectId ? { projectId: targetProjectId } : {}),
                          running,
                          activeTurn: snapshot?.activeTurn ?? 1
                        })
                      },
                      onMcpAppToolCall: (payload) => {
                        const targetProjectId = effectiveProject?.id ?? snapshot?.projectId
                        return AppMessage.RequestedMcpAppToolCall({
                          ...(payload.connectorId !== undefined
                            ? { connectorId: payload.connectorId }
                            : {}),
                          toolName: payload.toolName,
                          argumentsJson: payload.argumentsJson,
                          ...(targetProjectId ? { projectId: targetProjectId } : {}),
                          running,
                          activeTurn: snapshot?.activeTurn ?? 1
                        })
                      },
                      onMcpAppMessage: ({ text }) => {
                        const targetProjectId = effectiveProject?.id ?? snapshot?.projectId
                        return AppMessage.SentMcpAppMessage({
                          text,
                          environmentId: activeEnv.id,
                          repos: [...effectiveEnvRepos],
                          setupCommand: activeEnv.setupCommand,
                          ...(targetProjectId ? { projectId: targetProjectId } : {}),
                          running,
                          activeTurn: snapshot?.activeTurn ?? 1,
                          messageCount: baseMessages.length
                        })
                      },
                      onMcpAppOpenLink: ({ url }) =>
                        AppMessage.RequestedMcpAppOpenLink({ url })
                    }),

                model.activeConversationArchived
                  ? null
                  : h.div
                      .key("composer-dock")
                      .attrs({
                        "data-slot": "composer-dock",
                        "data-centered": isEmptyChat ? "true" : undefined
                      })
                      .children(
                    renderTodosPanel(h, snapshot?.todos ?? []),

                    snapshot?.pendingPermit
                      ? ApprovalCard(h, {
                        key: `permit-${snapshot.pendingPermit.ticket}`,
                        props: {
                          sessionId: model.sessionId,
                          permit: snapshot.pendingPermit
                        }
                      })
                      : null,

                    (() => {
                      const sessionOutboxItems = model.outboxItems.filter(
                        (item) => item.sessionId === model.sessionId
                      )
                      if (model.outboxOnline && sessionOutboxItems.length === 0) return null
                      return h.div.class("mb-2 w-full px-3 sm:px-6").children(
                        OfflineOutboxIndicator(h, {
                          online: model.outboxOnline,
                          syncing: model.outboxSyncing,
                          items: sessionOutboxItems,
                          testId: "chat-offline-outbox-indicator",
                          onSyncNow: AppMessage.ClickedSyncOutbox(),
                          onRetryItem: (id) => AppMessage.ClickedRetryOutboxItem({ id }),
                          onDiscardItem: (id) => AppMessage.ClickedDiscardOutboxItem({ id })
                        })
                      )
                    })(),

                    showZeroCreditsBanner
                      ? h.div
                          .class(
                            "mx-auto mb-2.5 flex w-full max-w-3xl flex-wrap items-center justify-between gap-2.5 rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-xs text-primary"
                          )
                          .attrs({
                            role: "status",
                            "data-testid": "zero-credits-banner"
                          })
                          .children(
                            h.span.class("inline-flex items-center gap-2").children(
                              Icon(h, { name: "warning", size: 14 }),
                              canClaimStarterCredits
                                ? "You have $0.00 in cloud credits. Connect GitHub to claim $100 in free starter credits, or connect your own API key."
                                : "You have $0.00 in cloud credits remaining. Add credits or connect your own API key before sending."
                            ),
                            h.div.class("flex flex-wrap items-center gap-1.5").children(
                              canClaimStarterCredits
                                ? Button(h, {
                                    color: "primary",
                                    variant: "solid",
                                    size: "2xs",
                                    attrs: { "data-testid": "zero-credits-claim-btn" },
                                    onClick: AppMessage.OpenedClaimCredits(),
                                    children: "Claim $100 Free Credits"
                                  })
                                : Button(h, {
                                    color: "primary",
                                    variant: "solid",
                                    size: "2xs",
                                    attrs: { "data-testid": "zero-credits-billing-btn" },
                                    onClick: AppMessage.OpenedSettings({ section: "usage" }),
                                    children: "Billing & Credits"
                                  }),
                              Button(h, {
                                color: "secondary",
                                variant: "outline",
                                size: "2xs",
                                attrs: { "data-testid": "zero-credits-keys-btn" },
                                onClick: AppMessage.OpenedSettings({ section: "accounts" }),
                                children: "API Keys"
                              })
                            )
                          )
                      : null,

                    Composer(h, {
                      key: `composer-${model.sessionId}`,
                      props: {
                        sessionId: model.sessionId,
                        running,
                        activeTurn: snapshot?.activeTurn ?? 0,
                        messageCount: baseMessages.length,
                        centered: isEmptyChat,
                        isMobile: model.isMobile,
                        model: model.model,
                        providerAccountId: model.providerAccountId,
                        providerAccounts: [...providerAccounts],
                        ...(composerRuntimes.length > 0 ? { runtimes: composerRuntimes } : {}),
                        selectedRuntimeId: activeRuntimeId,
                        ...(model.harness !== null ? { harness: model.harness } : {}),
                        effort: model.effort,
                        gated: model.gated,
                        mode: model.executionMode,
                        dispatchMode: model.dispatchMode,
                        queuedTurns: snapshot?.queuedTurns ? [...snapshot.queuedTurns] : [],
                        mentionFiles: [...mentionFiles],
                        mentionPrs: [...mentionPrs],
                        mentionThreads: [...mentionThreadItems],
                        promptHistory: [...promptHistory],
                        promptSuggestions:
                          !running && !isEmptyChat
                            ? [...generateFallbackPromptSuggestions(baseMessages)]
                            : [],
                        initialStashEntries: [...model.stashEntries],
                        environmentId: activeEnv.id,
                        teamId: effectiveTeamId ?? undefined,
                        projectId: effectiveProject?.id,
                        environmentName: effectiveEnvName,
                        environmentRepos: [...effectiveEnvRepos],
                        environmentSetupCommand: activeEnv.setupCommand || undefined,
                        workspaceMode: activeWorkspaceMode,
                        ...(isDesktop && activeWorkspaceMode === "code"
                          ? {
                            showContextStrip: true,
                            contextBranchLabel: desktopHost?.gitBranch || "local"
                          }
                          : {}),
                        voiceState: model.voiceState,
                        voiceDuplexActive: model.voiceDuplexActive,
                        voiceLevel: model.voiceLevel,
                        voicePartial: model.voicePartial,
                        voiceError: model.voiceError,
                        allowTargetHandoff: !isEmptyChat,
                        ...(snapshot?.executionTarget !== undefined
                          ? { executionTarget: snapshot.executionTarget }
                          : {}),
                        ...(snapshot?.desktopHostId !== undefined
                          ? { desktopHostId: snapshot.desktopHostId }
                          : {}),
                        desktopHosts: desktopHosts.map((h) => ({
                          id: h.id,
                          label: h.label,
                          ...(h.platform !== undefined ? { platform: h.platform } : {}),
                          online: h.online
                        }))
                      },
                      onEmit: {
                        ChangedModel: ({
                          model: m,
                          providerAccountId,
                          harness,
                          runtimeId,
                          runtimeKind,
                          runtimeLabel
                        }) =>
                          AppMessage.SelectedModel({
                            model: m,
                            ...(providerAccountId !== undefined ? { providerAccountId } : {}),
                            ...(harness !== undefined ? { harness } : {}),
                            ...(runtimeId !== undefined ? { runtimeId } : {}),
                            ...(runtimeKind !== undefined ? { runtimeKind } : {}),
                            ...(runtimeLabel !== undefined ? { runtimeLabel } : {}),
                            hasMessages: baseMessages.length > 0
                          }),
                        LaunchedMultiModel: ({ sessions }) =>
                          AppMessage.LaunchedMultiModelSessions({ sessions: [...sessions] }),
                        HandedOffTarget: ({ target, desktopHostId }) =>
                          AppMessage.HandedOffSessionTarget({
                            target,
                            ...(desktopHostId !== undefined ? { desktopHostId } : {})
                          }),
                        ChangedEffort: ({ effort }) => AppMessage.SelectedEffort({ effort }),
                        ChangedMode: ({ mode }) => AppMessage.SelectedMode({ mode }),
                        ChangedDispatchMode: ({ mode }) => AppMessage.ChangedDispatchMode({ mode }),
                        ToggledGated: () => AppMessage.ToggledGated(),
                        RequestedOpenEnvironments: () =>
                          platform.local.localFilesystem && activeEnv.id === "local_mac"
                            ? AppMessage.RequestedPickFolder()
                            : AppMessage.OpenedEnvironments(),
                        RequestedToggleDictation: () => AppMessage.ToggledDictation(),
                        RequestedToggleLiveVoice: () => AppMessage.ToggledLiveVoice(),
                        RequestedStopVoice: () => AppMessage.StoppedVoice(),
                        ExecutedSlashCommand: ({ command, args }) =>
                          AppMessage.ExecutedSlashCommand({
                            command,
                            args,
                            messageCount: baseMessages.length
                          }),
                        UpdatedStashEntries: ({ entries }) =>
                          AppMessage.UpdatedStashEntries({ entries }),
                        SubmittedTask: ({
                          task,
                          attachments,
                          fileAttachments,
                          contextChips,
                          messageCount
                        }) =>
                          AppMessage.SubmittedComposerTask({
                            task,
                            ...(attachments !== undefined ? { attachments } : {}),
                            ...(fileAttachments !== undefined ? { fileAttachments } : {}),
                            ...(contextChips !== undefined ? { contextChips } : {}),
                            messageCount
                          }),
                        SubmittedSteer: ({ steer, messageCount }) =>
                          AppMessage.SubmittedComposerSteer({ steer, messageCount }),
                        ErrorVisibilityChanged: ({ hasError }) =>
                          AppMessage.ChangedComposerError({ hasError })
                      }
                    })
                  ),

                isEmptyChat
                  ? h.div.attrs({ "aria-hidden": "true" }).class("flex-1")
                  : null,

                showThreadDetailsCard
                  ? ThreadDetailsCard(h, {
                      key: `thread-details-${model.sessionId}`,
                      props: {
                        open: true,
                        executionTarget: detailsExecutionTarget,
                        targetLabel: detailsTargetLabel,
                        workspaceLabel: effectiveProject?.name || effectiveEnvName,
                        workspaceMode: activeWorkspaceMode,
                        ...(detailsPrimaryRepo !== undefined && activeWorkspaceMode === "code"
                          ? { repoLabel: detailsPrimaryRepo }
                          : {}),
                        ...(activeWorkspaceMode === "code"
                          ? { branchLabel: detailsBranchLabel }
                          : {}),
                        canHandoff: !model.activeConversationArchived,
                        ...(snapshot?.desktopHostId !== undefined
                          ? { desktopHostId: snapshot.desktopHostId }
                          : {}),
                        desktopHosts: desktopHosts.map((host) => ({
                          id: host.id,
                          label: host.label,
                          online: host.online
                        })),
                        findBarOpen: model.findOpen
                      },
                      onEmit: {
                        RequestedHandoff: ({ target, desktopHostId }) =>
                          AppMessage.RequestedDetailsHandoff({
                            target,
                            ...(desktopHostId !== undefined ? { desktopHostId } : {})
                          }),
                        RequestedOpenEnvironments: () =>
                          platform.local.localFilesystem && activeEnv.id === "local_mac"
                            ? AppMessage.RequestedPickFolder()
                            : AppMessage.OpenedEnvironments(),
                        RequestedOpenCommitPr: () =>
                          AppMessage.OpenedRightPanelTabRequest({ kind: "diff" }),
                        RequestedOpenChanges: () =>
                          AppMessage.OpenedRightPanelTabRequest({ kind: "diff" }),
                        RequestedOpenFiles: () =>
                          AppMessage.OpenedRightPanelTabRequest({ kind: "files" }),
                        RequestedOpenTerminal: () =>
                          AppMessage.OpenedRightPanelTabRequest({ kind: "terminal" }),
                        RequestedOpenPreview: () =>
                          AppMessage.OpenedRightPanelTabRequest({ kind: "preview" }),
                        RequestedOpenSources: () =>
                          AppMessage.OpenedRightPanelTabRequest({ kind: "sources" }),
                        RequestedOpenCanvas: () =>
                          AppMessage.OpenedRightPanelTabRequest({ kind: "canvas" }),
                        RequestedOpenDrafts: () =>
                          AppMessage.OpenedRightPanelTabRequest({ kind: "drafts" }),
                        RequestedOpenSideChat: () =>
                          AppMessage.OpenedRightPanelTabRequest({ kind: "side-chat" }),
                        RequestedClose: () => AppMessage.ToggledThreadDetails()
                      }
                    })
                  : null,

                model.terminalDrawerOpen
                  ? h.section
                    .class("oa-terminal-drawer")
                    .style({ height: `${model.terminalDrawerHeight}px` })
                    .attrs({
                      "aria-label": "Interactive terminal drawer",
                      "data-thread-terminal-drawer": "true",
                      "data-testid": "terminal-bottom-drawer"
                    })
                    .children(
                      h.div
                        .class("oa-terminal-drawer-resize-handle")
                        .attrs({
                          role: "separator",
                          "aria-orientation": "horizontal",
                          "aria-label": "Resize terminal drawer",
                          "data-testid": "terminal-drawer-resize-handle"
                        })
                        .onMount(
                          AttachTerminalDrawerResize({
                            currentHeight: model.terminalDrawerHeight
                          }).pipe(
                            Mount.map((height) => AppMessage.ResizedTerminalDrawer({ height }))
                          )
                        ),
                      LazyTerminalWorkspace(h, {
                        key: `drawer-pty-${model.sessionId}`,
                        props: {
                          sessionId: model.sessionId,
                          dockMode: "drawer"
                        },
                        onEmit: {
                          SentSelectionToComposer: (sel) =>
                            AppMessage.SentDrawerTerminalSelection(sel),
                          RequestedOpenFile: ({ path }) =>
                            AppMessage.OpenedDrawerFileLink({ path }),
                          RequestedToggleDock: () => AppMessage.DockedTerminalToInspector()
                        },
                        fallback: (result) =>
                          h.div.class("flex flex-1 items-center justify-center p-4").children(
                            result._tag === "Failure"
                              ? Alert(h, {
                                color: "danger",
                                variant: "soft",
                                title: "Terminal bundle failed to load",
                                description: "Reload the page to retry."
                              })
                              : LoadingIndicator(h, { size: 16, label: "Loading interactive terminal" })
                          )
                      })
                    )
                  : null
              )

                  if (model.splitThreadId === null) {
                    return primaryMain
                  }

                  const splitThreadId = model.splitThreadId
                  const splitRes = h.queries.splitSession
                  const splitSnapshot = AsyncResult.isSuccess(splitRes) ? splitRes.value : null
                  const splitMessages = splitSnapshot?.messages ?? []
                  const allVisibleConvs =
                    AsyncResult.isSuccess(mentionConvsRes) &&
                    Array.isArray(mentionConvsRes.value?.conversations)
                      ? orderThreadsForDirectJump(mentionConvsRes.value.conversations)
                      : []
                  const splitCandidates = allVisibleConvs.filter(
                    (c) => c.id !== model.sessionId
                  )
                  const splitSelectItems = [
                    ...splitCandidates.map((c) => ({
                      value: c.id,
                      label: c.title && c.title.trim().length > 0 ? c.title.trim() : `Thread ${c.id.slice(0, 8)}`
                    })),
                    ...(!splitCandidates.some((c) => c.id === splitThreadId)
                      ? [
                          {
                            value: splitThreadId,
                            label:
                              splitSnapshot?.title && splitSnapshot.title.trim().length > 0
                                ? splitSnapshot.title.trim()
                                : `Thread ${splitThreadId.slice(0, 8)}`
                          }
                        ]
                      : [])
                  ]

                  return h.div
                    .class("flex flex-1 min-w-0 min-h-0 overflow-hidden")
                    .attrs({ "data-testid": "split-thread-layout" })
                    .children(
                      primaryMain,
                      h.section
                        .class(
                          "flex w-1/2 min-w-[340px] max-w-[50%] flex-col min-h-0 border-l border-subtle bg-surface overflow-hidden"
                        )
                        .attrs({
                          "aria-label": "Split-thread compare pane",
                          "data-testid": "split-thread-pane",
                          "data-split-thread-id": splitThreadId
                        })
                        .children(
                          h.div
                            .class(
                              "flex h-10 shrink-0 items-center justify-between gap-2 border-b border-subtle bg-surface px-3"
                            )
                            .children(
                              h.div.class("flex items-center gap-2 min-w-0 flex-1").children(
                                Icon(h, {
                                  name: "columns",
                                  size: 13,
                                  className: "shrink-0 text-tertiary"
                                }),
                                Select(h, {
                                  key: `split-select-${splitThreadId}`,
                                  props: {
                                    value: splitThreadId,
                                    items: splitSelectItems,
                                    size: "xs",
                                    variant: "ghost",
                                    ariaLabel: "Select thread to compare",
                                    testId: "split-thread-select",
                                    className: "min-w-0 max-w-[260px]"
                                  },
                                  onEmit: {
                                    Picked: ({ value }) =>
                                      AppMessage.SelectedSplitThread({ threadId: value })
                                  }
                                })
                              ),
                              h.div.class("flex items-center gap-1 shrink-0").children(
                                Button(h, {
                                  color: "secondary",
                                  variant: "ghost",
                                  size: "xs",
                                  uniform: true,
                                  attrs: {
                                    "aria-label": "Swap primary and compare threads",
                                    title: "Swap threads",
                                    "data-testid": "split-thread-swap-btn"
                                  },
                                  onClick: AppMessage.SwappedSplitThreads(),
                                  children: Icon(h, { name: "rotate-cw", size: 13 })
                                }),
                                Button(h, {
                                  color: "secondary",
                                  variant: "ghost",
                                  size: "xs",
                                  uniform: true,
                                  attrs: {
                                    "aria-label": "Close split-thread compare",
                                    title: "Close compare pane",
                                    "data-testid": "split-thread-close-btn"
                                  },
                                  onClick: AppMessage.ClosedSplitThread(),
                                  children: Icon(h, { name: "x", size: 13 })
                                })
                              )
                            ),
                          h.div
                            .class(
                              "flex flex-1 min-h-0 flex-col gap-3 overflow-y-auto px-4 py-4"
                            )
                            .attrs({ "data-testid": "split-thread-messages" })
                            .children(
                              AsyncResult.isInitial(splitRes)
                                ? h.div
                                    .class("flex flex-1 items-center justify-center p-6")
                                    .children(
                                      LoadingIndicator(h, {
                                        size: 15,
                                        label: "Loading compare thread"
                                      })
                                    )
                                : splitMessages.length === 0
                                  ? h.div
                                      .class("flex flex-1 items-center justify-center p-6")
                                      .children(
                                        EmptyMessage(h, {
                                          icon: "message-square",
                                          title: "No messages yet",
                                          description:
                                            "Messages in the compared thread appear live here."
                                        })
                                      )
                                  : splitMessages.map((msg, idx) =>
                                      h.div
                                        .key(`split-msg-${msg.id || idx}`)
                                        .class(
                                          msg.role === "user"
                                            ? "ml-auto max-w-[85%] rounded-lg border border-default bg-surface-secondary px-3 py-2 text-xs text-primary whitespace-pre-wrap"
                                            : "max-w-full rounded-lg border border-subtle bg-surface px-3 py-2 text-xs text-primary whitespace-pre-wrap"
                                        )
                                        .attrs({
                                          "data-testid": `split-thread-message-${idx + 1}`,
                                          "data-role": msg.role
                                        })
                                        .children(
                                          h.div
                                            .class(
                                              "mb-1 text-[10px] font-medium uppercase tracking-wide text-tertiary"
                                            )
                                            .children(
                                              msg.role === "user" ? "You" : "Assistant"
                                            ),
                                          h.div.class("leading-relaxed").children(msg.text)
                                        )
                                    )
                            )
                        )
                    )
                })()
          ),

          onChatScreen && model.inspectorOpen
            ? (() => {
                const inspectorRuntimeCaps =
                  activeRuntimeRecord?.capabilities ?? snapshot?.runtimeCapabilities ?? null
                const inspectorProjectRepoLess =
                  effectiveProject !== null &&
                  effectiveProject.repos.length === 0 &&
                  (effectiveProject.githubRepo?.trim().length ?? 0) === 0 &&
                  !(effectiveProject.defaultEnvironmentId && activeEnv.repos.length > 0)
                const inspectorWorkspaceMode = inferWorkspaceMode({
                  hasGitRepo: inspectorProjectRepoLess
                    ? false
                    : isDesktop
                      ? Boolean(desktopHost?.gitBranch?.trim()) || effectiveEnvRepos.length > 0
                      : effectiveEnvRepos.length > 0,
                  repoCount: inspectorProjectRepoLess ? 0 : effectiveEnvRepos.length,
                  workspacePath: snapshot?.cwd,
                  runtimeHasWorkspaceFs: inspectorRuntimeCaps?.hasWorkspaceFs
                })
                return InspectorPane(h, {
                  key: `workspace-inspector-${model.sessionId}-${model.inspectorFileTarget ?? ""}-${activeRuntimeId ?? "default"}-${inspectorWorkspaceMode}`,
                  props: {
                    sessionId: model.sessionId,
                    activeTab: model.inspectorTab,
                    snapshot,
                    parentTitle: sessionTitle || snapshot?.sessionId || model.sessionId,
                    openTabRequest: model.rightPanelOpenRequest,
                    reopenClosedTabNonce: model.rightPanelReopenNonce,
                    workspaceMode: inspectorWorkspaceMode,
                    pinnedReferenceTabs: [...model.pinnedReferenceTabs],
                    activePinnedRefId: model.activePinnedRefId,
                    ...(model.inspectorFileTarget !== null
                      ? { initialSelectedFile: model.inspectorFileTarget }
                      : {}),
                    isDesktop,
                    canEdit: !model.activeConversationArchived,
                    floatingPreview: model.previewMiniPlayerOpen,
                    ...(activeRuntimeId !== null ? { runtimeId: activeRuntimeId } : {}),
                    ...(activeRuntimeRecord?.displayName ?? snapshot?.runtimeLabel
                      ? {
                          runtimeLabel:
                            activeRuntimeRecord?.displayName ?? snapshot?.runtimeLabel ?? null
                        }
                      : {}),
                    ...(activeRuntimeRecord?.kind ?? snapshot?.runtimeKind
                      ? { runtimeKind: activeRuntimeRecord?.kind ?? snapshot?.runtimeKind ?? null }
                      : {}),
                    ...(inspectorRuntimeCaps
                      ? { runtimeCapabilities: inspectorRuntimeCaps }
                      : {})
                  },
                  onEmit: {
                    ChangedTab: ({ tab }) => AppMessage.SelectedInspectorTab({ tab }),
                    RequestedClose: () => AppMessage.ToggledInspector(),
                    RequestedToggleTerminalDrawer: () => AppMessage.ToggledTerminalDrawer(),
                    RewoundSession: ({ forkedSessionId }) =>
                      forkedSessionId
                        ? AppMessage.SelectedConversation({ id: forkedSessionId })
                        : AppMessage.SelectedInspectorTab({ tab: model.inspectorTab }),
                    PromotedSideChat: ({ conversationId }) =>
                      AppMessage.PromotedSideChatConversation({ conversationId }),
                    ToggledPinReferenceTab: ({ entry }) =>
                      AppMessage.PinnedInspectorReferenceTab({ entry }),
                    SelectedPinnedReferenceTab: ({ pinId }) =>
                      AppMessage.SelectedPinnedReferenceTab({ pinId }),
                    UnpinnedReferenceTab: ({ pinId }) =>
                      AppMessage.UnpinnedInspectorReferenceTab({ pinId }),
                    AnnouncedStatus: ({ text }) => AppMessage.AnnouncedPolite({ text }),
                    ToggledFloatingPreview: ({ floating, session }) =>
                      AppMessage.ToggledFloatingPreview({ floating, session }),
                    UpdatedPreviewSession: ({ session }) =>
                      AppMessage.UpdatedPreviewSession({ session })
                  }
                })
              })()
            : null
        )
      ),

      onChatScreen && model.previewMiniPlayerOpen && model.previewSession !== null
        ? PreviewMiniPlayer(h, {
          key: `preview-mini-player-${model.previewSession.id}`,
          props: {
            session: model.previewSession
          },
          onEmit: {
            RequestedExpand: () => AppMessage.ExpandedMiniPlayer(),
            RequestedClose: () => AppMessage.ClosedMiniPlayer(),
            RequestedToggleControl: () => AppMessage.ToggledMiniPlayerControl()
          }
        })
        : null,

      UndoToast(h, {
        key: "thread-undo-toast",
        props: {
          toast: model.undoToast,
          busy: model.undoBusy
        },
        onEmit: {
          RequestedUndo: ({ toastId }) => AppMessage.TriggeredUndoToast({ toastId }),
          RequestedDismiss: ({ toastId }) => AppMessage.DismissedUndoToast({ toastId })
        }
      }),

      model.webUpdate !== null && model.webUpdate.status === "available"
        ? h.div
            .key("web-update-banner")
            .attrs({
              "data-testid": "web-update-banner",
              role: "status",
              "aria-live": "polite"
            })
            .class(
              "fixed bottom-4 right-4 z-50 flex items-center gap-2.5 rounded-lg border border-subtle bg-surface-elevated px-3 py-2 text-xs text-primary shadow-md"
            )
            .children(
              Icon(h, { name: "download", size: 14 }),
              h.span(
                model.webUpdate.channel === "dev" && model.webUpdate.latestCommit.length > 0
                  ? `Update available (${model.webUpdate.latestCommit.slice(0, 7)})`
                  : `Update available (${model.webUpdate.latestVersion})`
              ),
              Button(h, {
                size: "xs",
                variant: "soft",
                color: "primary",
                attrs: { "data-testid": "web-update-reload" },
                onClick: AppMessage.ReloadedForWebUpdate(),
                children: "Reload"
              })
            )
        : null,

      ThreadActivityAnnouncer(h, {
        key: "thread-activity-announcer",
        props: {
          politeText:
            model.announcerPolite ||
            (running ? "Agent is working." : snapshot?.pendingPermit ? "Approval requested." : ""),
          assertiveText:
            model.announcerAssertive ||
            (snapshot?.pendingPermit
              ? `Approval required: ${snapshot.pendingPermit.title || "Confirm tool action"}`
              : snapshot?.lastError
                ? `Error: ${snapshot.lastError}`
                : "")
        }
      }),

      Dialog(h, {
        key: "web-btw-dialog",
        open: model.btwOpen,
        onClose: AppMessage.ClosedBtw(),
        title: "Quick Side Question (/btw)",
        description:
          "Ask Gemini 4 Neon in an isolated side session without adding turns to this conversation.",
        size: "md",
        testId: "web-btw-dialog",
        children: h.div.class("flex flex-col gap-3").children(
          h.div.class("flex items-center gap-2").children(
            Input(h, {
              value: model.btwQuestion,
              placeholder: "Ask a quick question about this repo or concept…",
              size: "md",
              className: "flex-1",
              ariaLabel: "Quick side question",
              onInput: (value) => AppMessage.ChangedBtwQuestion({ value }),
              onKeyDown: (evt) =>
                evt.key === "Enter" && !evt.composing ? AppMessage.RequestedSubmitBtw() : undefined
            }),
            Button(h, {
              size: "md",
              variant: "solid",
              color: "primary",
              loading: model.btwLoading,
              onClick: AppMessage.RequestedSubmitBtw(),
              children: "Ask"
            })
          ),
          model.btwError
            ? Alert(h, {
                color: "danger",
                variant: "soft",
                title: "Side question failed",
                description: model.btwError
              })
            : null,
          model.btwAnswer
            ? h.div.class("flex flex-col gap-2").children(
                h.pre.class("oa-ide-btw-answer").children(model.btwAnswer),
                h.div.class("flex justify-end").children(
                  Button(h, {
                    size: "xs",
                    variant: "soft",
                    color: "secondary",
                    onClick: AppMessage.InsertedBtwAnswer(),
                    children: "Insert into Prompt"
                  })
                )
              )
            : null
        )
      }),

      CommandPalette(h, {
        key: "command-palette",
        props: {
          open: model.paletteOpen,
          theme: resolveTheme(model.theme),
          sidebarOpen: model.sidebarOpen,
          inspectorOpen: model.inspectorOpen,
          executionMode: model.executionMode,
          activityLogMode: model.activityLogMode,
          minimapEnabled: model.minimapEnabled,
          isDesktop,
          canPickLocalFolder: platform.local.localFilesystem
        },
        onEmit: {
          SelectedAction: ({ action }) => AppMessage.ExecutedPaletteAction({ action }),
          SelectedConversationHit: ({ conversationId, archived }) =>
            AppMessage.SelectedConversation({
              id: conversationId,
              ...(archived !== undefined ? { archived } : {})
            }),
          SelectedProjectHit: ({ projectId }) => AppMessage.SelectedProject({ projectId }),
          SelectedSettingHit: ({ section }) => AppMessage.SelectedPaletteSetting({ section }),
          RequestedClose: () => AppMessage.ClosedPalette()
        }
      }),

      model.mruSwitcherOpen
        ? MruThreadSwitcher(h, {
            key: "mru-thread-switcher",
            props: {
              open: true,
              items: buildMruSwitcherItems(
                model.mruThreadIds,
                model.sessionId,
                AsyncResult.isSuccess(mentionConvsRes) &&
                  Array.isArray(mentionConvsRes.value?.conversations)
                  ? mentionConvsRes.value.conversations
                  : []
              ),
              highlightedIndex: model.mruSwitcherIndex
            },
            onEmit: {
              CommittedThread: ({ id }) => AppMessage.CommittedMruSwitcher({ id }),
              HighlightedIndex: ({ index }) => AppMessage.HighlightedMruIndex({ index }),
              Cancelled: () => AppMessage.CancelledMruSwitcher()
            }
          })
        : null
    )
  }
})
