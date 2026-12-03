import { UiSchema } from "effect/ui"
import { Schema } from "effect"
import {
  ContextChipRecord,
  FileAttachmentRef,
  ImageAttachment
} from "@openagentsinc/shared/wire.ts"
import { UiColorThemeId } from "@openagentsinc/ui/contracts"
import {
  BareProjectItem,
  BareProjectWorkspaceData,
  BareTeamDetails,
  BareTeamInvitationItem,
  BareTeamItem,
} from "../components/BareTeamsProjects.ts"
import {
  BareDesktopHostItem,
  BareEnvironmentsTab
} from "../components/BareEnvironments.ts"
import { SandboxEnvironment } from "@openagentsinc/shared/environments.ts"
import {
  VoiceActionRecord,
  VoiceActivityState,
  VoiceConnectionStatus,
  VoiceKeySource,
  VoiceThinkingLevel,
  VoiceTranscriptEntry
} from "@openagentsinc/voice"
import {
  BareAuthRpcAck,
  BareBackgroundJobState,
  BareClaudeDelegateAuthMode,
  BareClaudeDelegatePermissionMode,
  BareClaudeDelegatePrefsSnapshot,
  BareClaudeDelegateStatus,
  BareConversationItem,
  BareConversationLoadResult,
  BareConversationSyncPayload,
  BareConvexHydrateResult,
  BareCreditsSnapshot,
  BareErgoEndpointStatus,
  BareFireworksEndpointStatus,
  BareLocalModelSnapshot,
  BareModelOption,
  BareOAuthProvider,
  BareLiveCreditsPayload,
  BareSubagentState,
  BareSubqEndpointStatus,
  BareWorkerEvent
} from "./schemas.ts"

export const BareMsg = UiSchema.TaggedEnum({
  LoginEmailChanged: { value: Schema.String },
  LoginCodeChanged: { value: Schema.String },
  LoginSubmittedEmail: {},
  LoginClickedResend: {},
  LoginMagicStartSettled: { result: BareAuthRpcAck },
  LoginSubmittedCode: {},
  LoginClickedChangeEmail: {},
  LoginClickedOAuth: { provider: BareOAuthProvider },
  LoginClickedUseLocally: {},
  LoginAuthSettled: { result: BareAuthRpcAck },
  RequestedSignInFromLocalOnly: {},
  CreditsStatusLoaded: {
    credits: Schema.NullOr(BareCreditsSnapshot),
    autoClaim: Schema.Boolean
  },
  CreditsLiveSynced: {
    accountId: Schema.String,
    credits: BareLiveCreditsPayload
  },
  GitHubStatusLiveSynced: {
    accountId: Schema.String,
    connected: Schema.Boolean,
    login: Schema.NullOr(Schema.String),
    needsReauth: Schema.Boolean
  },
  AccountProfileLiveSynced: {
    accountId: Schema.String,
    email: Schema.NullOr(Schema.String),
    displayName: Schema.NullOr(Schema.String)
  },
  TpTeamsLiveSynced: {
    accountId: Schema.String,
    teams: Schema.Array(BareTeamItem),
    pendingInvitations: Schema.Array(BareTeamInvitationItem)
  },
  TpTeamDetailsLiveSynced: {
    accountId: Schema.String,
    details: BareTeamDetails
  },
  TpProjectsLiveSynced: {
    accountId: Schema.String,
    teamId: Schema.NullOr(Schema.String),
    projects: Schema.Array(BareProjectItem)
  },
  TpCachedReposLiveSynced: {
    accountId: Schema.String,
    cachedRepos: Schema.Array(Schema.String)
  },
  TpProjectWorkspaceLiveSynced: {
    accountId: Schema.String,
    projectId: Schema.String,
    workspace: BareProjectWorkspaceData
  },
  CreditsClickedConnectGitHub: {},
  CreditsGitHubConnectSettled: {
    ok: Schema.Boolean,
    message: Schema.NullOr(Schema.String)
  },
  CreditsClickedClaim: {},
  CreditsClaimSettled: {
    ok: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    credits: Schema.NullOr(BareCreditsSnapshot)
  },
  CreditsClickedRefresh: {},
  CreditsClickedSkip: {},
  CreditsClickedOpenClaim: {},
  ConvexHydrated: { result: BareConvexHydrateResult },
  ConversationsSynced: {
    accountId: Schema.String,
    conversations: Schema.Array(BareConversationItem)
  },
  ConversationSynced: { snapshot: BareConversationSyncPayload },
  SelectedConversation: { id: Schema.String },
  ConversationLoaded: { result: BareConversationLoadResult },
  StartedNewConversation: {},
  ToggledSidebar: {},
  ClosedSidebar: {},
  ToggledRecentGroup: {},
  ClickedLoadMoreConversations: {},
  DraftChanged: { value: Schema.String },
  AddedImageFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  ProcessedImages: {
    gen: Schema.Number,
    attachments: Schema.Array(ImageAttachment),
    error: Schema.NullOr(Schema.String)
  },
  RemovedAttachment: { id: Schema.String },
  DismissedAttachmentError: {},
  DraggingImagesChanged: { dragging: Schema.Boolean },
  Submit: {},
  SubmittedRichComposer: {
    prompt: Schema.String,
    attachments: Schema.Array(ImageAttachment),
    fileAttachments: Schema.optional(Schema.Array(FileAttachmentRef)),
    chips: Schema.optional(Schema.Array(ContextChipRecord)),
    model: Schema.optional(Schema.String)
  },
  SubmitAck: { accepted: Schema.Boolean, conversationId: Schema.optional(Schema.String) },
  Interrupt: {},
  WorkerEvent: { event: BareWorkerEvent, at: Schema.Number },
  IdleFlushElapsed: { gen: Schema.Number, at: Schema.Number },
  FadeSettled: { messageId: Schema.String },
  RequestedPickCwd: {},
  SelectedCwd: { path: Schema.String },
  RequestedCheckForUpdate: {},
  RequestedApplyUpdate: {},
  RequestedOpenSettings: {},
  RequestedOpenLocalModelsSettings: {},
  ToggledSettings: {},
  ClosedSettings: {},
  OpenedModelPicker: {},
  ClosedModelPicker: {},
  ToggledFavoriteModel: { modelId: Schema.String },
  ModelPickerRequestedDownloadLocal: {},
  SettingsSelectedModel: { model: Schema.String },
  SettingsToggledApprovals: { enabled: Schema.Boolean },
  SettingsSelectedColorTheme: { themeId: UiColorThemeId },
  SettingsHoveredColorTheme: { themeId: Schema.NullOr(UiColorThemeId) },
  SettingsToggledPinPreviewColorTheme: { themeId: UiColorThemeId },
  SettingsClearedColorThemePreview: {},
  IdePreferencesSynced: {
    selectedModel: Schema.String,
    interactiveApprovals: Schema.Boolean,
    models: Schema.Array(BareModelOption)
  },
  ErgoStatusReceived: {
    status: BareErgoEndpointStatus,
    models: Schema.optional(Schema.Array(BareModelOption))
  },
  ErgoUrlDraftChanged: { value: Schema.String },
  ErgoApiKeyDraftChanged: { value: Schema.String },
  ErgoClickedSaveAndTest: {},
  ErgoClickedTest: {},
  ErgoActionSettled: {
    ok: Schema.Boolean,
    status: Schema.NullOr(BareErgoEndpointStatus),
    models: Schema.optional(Schema.Array(BareModelOption)),
    error: Schema.NullOr(Schema.String)
  },
  RequestedOpenErgoSettings: {},
  SubqStatusReceived: {
    status: BareSubqEndpointStatus,
    models: Schema.optional(Schema.Array(BareModelOption))
  },
  SubqApiKeyDraftChanged: { value: Schema.String },
  SubqClickedSaveAndTest: {},
  SubqClickedClearKey: {},
  SubqClickedTest: {},
  SubqActionSettled: {
    ok: Schema.Boolean,
    status: Schema.NullOr(BareSubqEndpointStatus),
    models: Schema.optional(Schema.Array(BareModelOption)),
    error: Schema.NullOr(Schema.String),
    clearDraft: Schema.optional(Schema.Boolean)
  },
  RequestedOpenSubqSettings: {},
  FireworksStatusReceived: {
    status: BareFireworksEndpointStatus,
    models: Schema.optional(Schema.Array(BareModelOption))
  },
  FireworksApiKeyDraftChanged: { value: Schema.String },
  FireworksClickedSaveAndTest: {},
  FireworksClickedTest: {},
  FireworksClickedClearApiKey: {},
  FireworksActionSettled: {
    ok: Schema.Boolean,
    status: Schema.NullOr(BareFireworksEndpointStatus),
    models: Schema.optional(Schema.Array(BareModelOption)),
    clearDraft: Schema.optional(Schema.Boolean),
    error: Schema.NullOr(Schema.String)
  },
  RequestedOpenFireworksSettings: {},
  ClaudeDelegateStatusReceived: {
    status: BareClaudeDelegateStatus,
    prefs: Schema.optional(Schema.NullOr(BareClaudeDelegatePrefsSnapshot))
  },
  ClaudeDelegateToggledEnabled: { enabled: Schema.Boolean },
  ClaudeDelegateAuthModeSelected: { authMode: BareClaudeDelegateAuthMode },
  ClaudeDelegatePermissionModeSelected: { permissionMode: BareClaudeDelegatePermissionMode },
  ClaudeDelegateToggledWorktreeDefault: { worktreeByDefault: Schema.Boolean },
  ClaudeDelegateBinaryPathDraftChanged: { value: Schema.String },
  ClaudeDelegateModelDraftChanged: { value: Schema.String },
  ClaudeDelegateBudgetDraftChanged: { value: Schema.String },
  ClaudeDelegateApiKeyDraftChanged: { value: Schema.String },
  ClaudeDelegateClickedSaveConfig: {},
  ClaudeDelegateClickedSaveApiKey: {},
  ClaudeDelegateClickedClearApiKey: {},
  ClaudeDelegateClickedTest: {},
  ClaudeDelegateActionSettled: {
    ok: Schema.Boolean,
    status: Schema.NullOr(BareClaudeDelegateStatus),
    prefs: Schema.optional(Schema.NullOr(BareClaudeDelegatePrefsSnapshot)),
    clearApiKeyDraft: Schema.optional(Schema.Boolean),
    error: Schema.NullOr(Schema.String)
  },
  RequestedOpenClaudeDelegateSettings: {},
  RequestedLogout: {},
  InsertedMentionText: { text: Schema.String },

  // Teams & Projects navigation and CRUD
  TpOpenedTeams: {},
  TpOpenedProjects: {},
  TpOpenedProject: { projectId: Schema.String },
  TpBackToChat: {},

  // Environments & Machines navigation and CRUD
  EnvOpenedEnvironments: {},
  EnvRefreshedAll: {},
  EnvDataLoaded: {
    environments: Schema.Array(SandboxEnvironment),
    hosts: Schema.Array(BareDesktopHostItem),
    cachedRepos: Schema.Array(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  EnvTabSelected: { tab: BareEnvironmentsTab },
  EnvSelectedEnvironment: { envId: Schema.String },
  EnvSelectedDesktopHost: { hostId: Schema.String },
  EnvStartedCreate: {},
  EnvStartedEdit: { envId: Schema.String },
  EnvCancelledForm: {},
  EnvDraftChanged: {
    field: Schema.Literals(["name", "teamScope", "repoInput", "setup"]),
    value: Schema.String
  },
  EnvRepoAdded: { slug: Schema.optional(Schema.String) },
  EnvRepoRemoved: { slug: Schema.String },
  EnvSavedEnvironment: {},
  EnvDeletedEnvironment: { envId: Schema.String },
  EnvMutationSettled: {
    ok: Schema.Boolean,
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
    selectEnvId: Schema.optional(Schema.String)
  },
  EnvMintConnectCommand: {},
  EnvConnectCommandSettled: {
    ok: Schema.Boolean,
    command: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  EnvRevokedHost: { hostId: Schema.String },
  EnvRevokeHostSettled: {
    ok: Schema.Boolean,
    hostId: Schema.String,
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },

  // Cloud Voice (Sarah · Sulafat via @openagentsinc/voice)
  ToggledVoiceView: {},
  VoiceSnapshotReceived: {
    status: VoiceConnectionStatus,
    activity: VoiceActivityState,
    model: Schema.String,
    voiceName: Schema.String,
    thinkingLevel: VoiceThinkingLevel,
    muted: Schema.Boolean,
    micActive: Schema.Boolean,
    micNotice: Schema.NullOr(Schema.String),
    inputLevel: Schema.Number,
    outputLevel: Schema.Number,
    ttfaMs: Schema.NullOr(Schema.Number),
    connectedAtMs: Schema.NullOr(Schema.Number),
    error: Schema.NullOr(Schema.String),
    transcripts: Schema.Array(VoiceTranscriptEntry),
    actions: Schema.Array(VoiceActionRecord),
    voiceConversationId: Schema.NullOr(Schema.String),
    savedTurnCount: Schema.Number
  },
  VoiceConfigLoaded: {
    configured: Schema.Boolean,
    source: VoiceKeySource,
    model: Schema.String,
    voiceName: Schema.String,
    micPermission: Schema.Literals(["granted", "denied", "not-determined", "unknown"])
  },
  VoiceConnectRequested: {},
  VoiceConnectSettled: {
    ok: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    configured: Schema.Boolean,
    source: VoiceKeySource,
    micPermission: Schema.Literals(["granted", "denied", "not-determined", "unknown"])
  },
  VoiceDisconnectRequested: {},
  VoiceDisconnectSettled: {},
  VoiceToggledMute: {},
  VoiceInterrupted: {},
  VoicePresetSelected: { voiceName: Schema.String },
  VoiceThinkingLevelSelected: { thinkingLevel: VoiceThinkingLevel },
  VoicePromptDraftChanged: { value: Schema.String },
  VoicePromptSent: {},
  VoiceQuickPromptSent: { text: Schema.String },
  VoiceKeyPanelToggled: {},
  VoiceApiKeyDraftChanged: { value: Schema.String },
  VoiceApiKeySaveRequested: {},
  VoiceApiKeyClearRequested: {},
  VoiceKeyActionSettled: {
    configured: Schema.Boolean,
    source: VoiceKeySource,
    micPermission: Schema.Literals(["granted", "denied", "not-determined", "unknown"]),
    autoConnect: Schema.Boolean,
    error: Schema.NullOr(Schema.String)
  },
  VoiceOpenTargetRequested: {
    view: Schema.NullOr(Schema.String),
    projectId: Schema.NullOr(Schema.String),
    conversationId: Schema.NullOr(Schema.String)
  },
  VoiceStartedCodingChat: {
    conversationId: Schema.String,
    turnId: Schema.String,
    prompt: Schema.String,
    openOnScreen: Schema.Boolean
  },
  TpToggledProjectsGroup: {},
  TpPickedTeamContext: { value: Schema.String },
  TpRefreshedAll: {},
  TpWorkspaceDataLoaded: {
    teams: Schema.Array(BareTeamItem),
    pendingInvitations: Schema.Array(BareTeamInvitationItem),
    projects: Schema.Array(BareProjectItem),
    cachedRepos: Schema.Array(Schema.String),
    activeTeamId: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  TpTeamsTabSelected: { tab: Schema.Literals(["teams", "members", "invitations"]) },
  TpInspectedTeam: { teamId: Schema.String },
  TpTeamDetailsLoaded: {
    details: Schema.NullOr(BareTeamDetails),
    error: Schema.NullOr(Schema.String)
  },
  TpStartedCreateTeam: {},
  TpStartedEditTeam: { teamId: Schema.String },
  TpCancelledTeamForm: {},
  TpTeamDraftChanged: {
    field: Schema.Literals(["name", "description", "plan"]),
    value: Schema.String
  },
  TpSubmittedTeamForm: {},
  TpArchivedTeam: { teamId: Schema.String },
  TpInviteFieldChanged: {
    field: Schema.Literals(["email", "role"]),
    value: Schema.String
  },
  TpSentTeamInvite: {},
  TpChangedMemberRole: { memberAccountId: Schema.String, role: Schema.String },
  TpRemovedMember: { memberAccountId: Schema.String },
  TpAcceptedInvite: { inviteId: Schema.String },
  TpRevokedInvite: { inviteId: Schema.String },
  TpTeamMutationSettled: {
    ok: Schema.Boolean,
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
    selectTeamId: Schema.optional(Schema.NullOr(Schema.String)),
    reloadTeamId: Schema.optional(Schema.String)
  },
  TpProjectSearchChanged: { value: Schema.String },
  TpToggledShowArchived: { checked: Schema.Boolean },
  TpStartedNewProject: {},
  TpStartedEditProject: { projectId: Schema.String },
  TpCancelledProjectForm: {},
  TpProjectDraftChanged: {
    field: Schema.Literals([
      "name",
      "goal",
      "description",
      "instructions",
      "repoInput",
      "visibility"
    ]),
    value: Schema.String
  },
  TpProjectPinnedToggled: { checked: Schema.Boolean },
  TpProjectRepoAdded: { slug: Schema.optional(Schema.String) },
  TpProjectRepoRemoved: { slug: Schema.String },
  TpSavedProject: {},
  TpToggledArchiveProject: { projectId: Schema.String, archived: Schema.Boolean },
  TpDeletedProject: { projectId: Schema.String },
  TpProjectMutationSettled: {
    ok: Schema.Boolean,
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
    openProjectId: Schema.optional(Schema.String),
    closedProject: Schema.optional(Schema.Boolean)
  },
  TpWorkspaceTabSelected: { tab: Schema.Literals(["coordinator", "threads", "settings"]) },
  TpRefreshedProjectWorkspace: {},
  TpProjectWorkspaceLoaded: {
    workspace: Schema.NullOr(BareProjectWorkspaceData),
    error: Schema.NullOr(Schema.String)
  },
  TpCoordinatorDraftChanged: { value: Schema.String },
  TpSentCoordinatorMessage: {},
  TpCoordinatorMessageSettled: {
    ok: Schema.Boolean,
    summary: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
    openConversationId: Schema.optional(Schema.String)
  },
  TpThreadDraftChanged: {
    field: Schema.Literals(["title", "prompt"]),
    value: Schema.String
  },
  TpSpawnedProjectThread: {},
  TpSpawnedThreadSettled: {
    ok: Schema.Boolean,
    conversationId: Schema.optional(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  OpenedSubagent: { id: Schema.String },
  ClosedSubagentPane: {},
  ToggledSubagentPane: {},
  ToggledSubagentsStrip: {},
  SubagentDetailLoaded: { subagent: Schema.NullOr(BareSubagentState) },
  RequestedStopSubagent: { id: Schema.String },
  StopSubagentSettled: { id: Schema.String, ok: Schema.Boolean },
  SubagentDraftChanged: { value: Schema.String },
  SubmittedSubagentMessage: {},
  SubagentMessageSettled: { id: Schema.String, ok: Schema.Boolean },
  SubagentClockTick: { now: Schema.Number },

  // Background jobs (shell, image, video, codemode)
  OpenedJob: { id: Schema.String },
  ClosedJobPane: {},
  ToggledJobPane: {},
  ToggledJobsStrip: {},
  RefreshedJobDetail: { id: Schema.String },
  JobDetailLoaded: {
    job: Schema.NullOr(BareBackgroundJobState),
    requestedId: Schema.String
  },
  RequestedStopJob: { id: Schema.String },
  StopJobSettled: { id: Schema.String, ok: Schema.Boolean },
  JobPollTick: { jobId: Schema.String },

  // Electron-only Psionic Local Models management
  LocalModelSnapshotReceived: { snapshot: BareLocalModelSnapshot },
  LocalModelActionSettled: {
    ok: Schema.Boolean,
    snapshot: Schema.NullOr(BareLocalModelSnapshot),
    error: Schema.NullOr(Schema.String),
    clearHfDraft: Schema.optional(Schema.Boolean)
  },
  LocalModelSelectedVariant: { variantId: Schema.String },
  LocalModelClickedDownload: { variantId: Schema.optional(Schema.String) },
  LocalModelClickedPause: {},
  LocalModelClickedResume: { variantId: Schema.optional(Schema.String) },
  LocalModelClickedCancel: {},
  LocalModelClickedVerify: { variantId: Schema.optional(Schema.String) },
  LocalModelClickedDelete: { variantId: Schema.String },
  LocalModelClickedImportGguf: {},
  LocalModelClickedServerStart: {},
  LocalModelClickedServerStop: {},
  LocalModelClickedServerRestart: {},
  LocalModelClickedRevealDir: {},
  LocalModelClickedOpenLog: {},
  LocalModelToggledAdvanced: {},
  LocalModelSelectedContext: { value: Schema.String },
  LocalModelSelectedReasoningEffort: { value: Schema.String },
  LocalModelToggledPrewarm: { enabled: Schema.Boolean },
  LocalModelToggledDspark: { enabled: Schema.Boolean },
  LocalModelClickedInstallDspark: {},
  LocalModelClickedRemoveDspark: {},
  LocalModelHfTokenDraftChanged: { value: Schema.String },
  LocalModelClickedSaveHfToken: {},
  LocalModelClickedClearHfToken: {},
  LocalModelDismissedError: {},

  // Unified right split pane
  SwitchedRightPaneMode: { mode: Schema.Literals(["subagent", "jobs"]) },
  ToggledRightPaneExpanded: {},
  RightPaneResized: { widthPx: Schema.Number, commit: Schema.Boolean }
})
export type BareMsg = typeof BareMsg.Type

