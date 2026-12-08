import { UiSchema } from "effect/ui"
import { Schema } from "effect"
import { SplineGraphState } from "@openagentsinc/ui"
import { ComposerTBenchTaskOption } from "@openagentsinc/shared/composer.ts"
import {
  ContextChipRecord,
  FileAttachmentRef,
  ImageAttachment
} from "@openagentsinc/shared/wire.ts"
import {
  Qwen4FocusId,
  Qwen4InferenceTelemetryFrame,
  Qwen4ViewerAccent
} from "@openagentsinc/shared/qwen4-inference-telemetry.ts"
import { AppProjectItem, AppProjectWorkspaceData } from "../pages/appProjectData.ts"
import {
  AppTeamDetails,
  AppTeamInvitationItem,
  AppTeamItem,
  TeamsMapState
} from "./teamsProjectsState.ts"
import {
  AppDesktopHostItem,
  AppHostControlAuditItem
} from "./environmentsState.ts"
import { TopologyMapState } from "@openagentsinc/ui/workbench"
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
  AppAntigravityAuthMode,
  AppAntigravityDelegateStatus,
  AppAntigravityEffort,
  AppAntigravityExecutionMode,
  AppAntigravityPrefsSnapshot,
  AppAntigravityProfileMode,
  AppMcpStateSnapshot,
  AppMcpTransportKind
} from "./antigravityAndMcpSchemas.ts"
import {
  AppAuthRpcAck,
  AppBackgroundJobState,
  AppClaudeDelegateAuthMode,
  AppClaudeDelegatePermissionMode,
  AppClaudeDelegatePrefsSnapshot,
  AppClaudeDelegateStatus,
  AppConversationItem,
  AppConversationLoadResult,
  AppConversationSyncPayload,
  AppConvexHydrateResult,
  AppChatInfoDiffFile,
  AppCreditsSnapshot,
  AppErgoEndpointStatus,
  AppFireworksEndpointStatus,
  AppLocalModelSnapshot,
  AppModelOption,
  AppOAuthProvider,
  AppPendingQuestion,
  AppPirateFaceRepoInfo,
  AppPirateFaceSearchResult,
  AppLiveCreditsPayload,
  AppQwen4CompanionId,
  AppSubagentState,
  AppSubqEndpointStatus,
  AppSwarmFilterTab,
  AppSwarmInspectTorrentResult,
  AppSwarmInspectorTab,
  AppSwarmModalKind,
  AppSwarmSortColumn,
  AppSwarmSubmitResult,
  AppWorkerEvent
} from "./schemas.ts"

export const AppMsg = UiSchema.TaggedEnum({
  LoginEmailChanged: { value: Schema.String },
  LoginCodeChanged: { value: Schema.String },
  LoginSubmittedEmail: {},
  LoginClickedResend: {},
  LoginMagicStartSettled: { result: AppAuthRpcAck },
  LoginSubmittedCode: {},
  LoginClickedChangeEmail: {},
  LoginClickedOAuth: { provider: AppOAuthProvider },
  LoginClickedUseLocally: {},
  LoginAuthSettled: { result: AppAuthRpcAck },
  RequestedSignInFromLocalOnly: {},
  CreditsStatusLoaded: {
    credits: Schema.NullOr(AppCreditsSnapshot)
  },
  CreditsLiveSynced: {
    accountId: Schema.String,
    credits: AppLiveCreditsPayload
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
    teams: Schema.Array(AppTeamItem),
    pendingInvitations: Schema.Array(AppTeamInvitationItem)
  },
  TpTeamDetailsLiveSynced: {
    accountId: Schema.String,
    details: AppTeamDetails
  },
  TpProjectsLiveSynced: {
    accountId: Schema.String,
    teamId: Schema.NullOr(Schema.String),
    projects: Schema.Array(AppProjectItem)
  },
  TpCachedReposLiveSynced: {
    accountId: Schema.String,
    cachedRepos: Schema.Array(Schema.String)
  },
  TpProjectWorkspaceLiveSynced: {
    accountId: Schema.String,
    projectId: Schema.String,
    workspace: AppProjectWorkspaceData
  },
  CreditsClickedConnectGitHub: {},
  CreditsGitHubConnectSettled: {
    ok: Schema.Boolean,
    message: Schema.NullOr(Schema.String)
  },
  CreditsClickedRefresh: {},
  ConvexHydrated: { result: AppConvexHydrateResult },
  ConversationsSynced: {
    accountId: Schema.String,
    conversations: Schema.Array(AppConversationItem)
  },
  ConversationSynced: { snapshot: AppConversationSyncPayload },
  SelectedConversation: { id: Schema.String },
  ConversationLoaded: { result: AppConversationLoadResult },
  StartedNewConversation: {},
  StartedNewProjectConversation: { projectId: Schema.String },
  ToggledSidebar: {},
  ClosedSidebar: {},
  ToggledSidebarSearch: {},
  FocusedSidebarSearch: {},
  UpdatedSidebarSearch: { value: Schema.String },
  ToggledProjectFolder: { projectId: Schema.String },
  ToggledPinConversation: { id: Schema.String },
  StartedRenameConversation: { id: Schema.String, title: Schema.String },
  UpdatedRenameConversationDraft: { value: Schema.String },
  SubmittedRenameConversation: {},
  CancelledRenameConversation: {},
  ArchivedConversation: { id: Schema.String },
  SidebarMetaSettled: { id: Schema.String, ok: Schema.Boolean },
  ToggledFocusMode: {},
  ToggledChatInfoSidebar: {},
  ClosedChatInfoSidebar: {},
  ChatInfoToggledConnectors: {},
  ChatInfoToggledFilesExpanded: {},
  ChatInfoDiffLoaded: {
    branch: Schema.NullOr(Schema.String),
    files: Schema.Array(AppChatInfoDiffFile)
  },
  ChatInfoSelectedFile: {
    path: Schema.String,
    name: Schema.String,
    source: Schema.Literals(["diff", "message"])
  },
  ChatInfoSwitchedPreviewMode: { mode: Schema.Literals(["diff", "file"]) },
  ChatInfoClosedPreview: {},
  ChatInfoFilePreviewLoaded: {
    path: Schema.String,
    ok: Schema.Boolean,
    content: Schema.NullOr(Schema.String),
    truncated: Schema.Boolean,
    error: Schema.NullOr(Schema.String)
  },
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
    action: Schema.optional(Schema.Literals(["steer", "queue"])),
    model: Schema.optional(Schema.String)
  },
  ChangedComposerDispatchMode: { mode: Schema.Literals(["steer", "queue"]) },
  RequestedSendQueuedNow: { id: Schema.String },
  RequestedRemoveQueued: { id: Schema.String },
  SavedQueuedEdit: { id: Schema.String, text: Schema.String },
  SubmitAck: { accepted: Schema.Boolean, conversationId: Schema.optional(Schema.String) },
  Interrupt: {},
  WorkerEvent: { event: AppWorkerEvent, at: Schema.Number },
  IdleFlushElapsed: { gen: Schema.Number, at: Schema.Number },
  FadeSettled: { messageId: Schema.String },
  RequestedPickCwd: {},
  SelectedCwd: { path: Schema.String },
  RequestedCheckForUpdate: {},
  RequestedApplyUpdate: {},
  RequestedOpenSettings: {},
  RequestedOpenCredits: {},
  RequestedOpenLocalModelsSettings: {},
  OpenedRecoveryModal: {},
  ClosedRecoveryModal: {},
  ToggledSettings: {},
  ClosedSettings: {},
  OpenedModelPicker: {},
  ClosedModelPicker: {},
  ToggledFavoriteModel: { modelId: Schema.String },
  ModelPickerRequestedDownloadLocal: { modelId: Schema.optional(Schema.String) },
  SettingsSelectedModel: { model: Schema.String },
  SettingsToggledApprovals: { enabled: Schema.Boolean },
  SettingsToggledAdvanced: { id: Schema.String, open: Schema.Boolean },
  IdePreferencesSynced: {
    selectedModel: Schema.String,
    interactiveApprovals: Schema.Boolean,
    models: Schema.Array(AppModelOption)
  },
  ErgoStatusReceived: {
    status: AppErgoEndpointStatus,
    models: Schema.optional(Schema.Array(AppModelOption))
  },
  ErgoUrlDraftChanged: { value: Schema.String },
  ErgoApiKeyDraftChanged: { value: Schema.String },
  ErgoClickedSaveAndTest: {},
  ErgoClickedTest: {},
  ErgoActionSettled: {
    ok: Schema.Boolean,
    status: Schema.NullOr(AppErgoEndpointStatus),
    models: Schema.optional(Schema.Array(AppModelOption)),
    error: Schema.NullOr(Schema.String)
  },
  RequestedOpenErgoSettings: {},
  SubqStatusReceived: {
    status: AppSubqEndpointStatus,
    models: Schema.optional(Schema.Array(AppModelOption))
  },
  SubqApiKeyDraftChanged: { value: Schema.String },
  SubqClickedSaveAndTest: {},
  SubqClickedClearKey: {},
  SubqClickedTest: {},
  SubqActionSettled: {
    ok: Schema.Boolean,
    status: Schema.NullOr(AppSubqEndpointStatus),
    models: Schema.optional(Schema.Array(AppModelOption)),
    error: Schema.NullOr(Schema.String),
    clearDraft: Schema.optional(Schema.Boolean)
  },
  RequestedOpenSubqSettings: {},
  FireworksStatusReceived: {
    status: AppFireworksEndpointStatus,
    models: Schema.optional(Schema.Array(AppModelOption))
  },
  FireworksApiKeyDraftChanged: { value: Schema.String },
  FireworksClickedSaveAndTest: {},
  FireworksClickedTest: {},
  FireworksClickedClearApiKey: {},
  FireworksActionSettled: {
    ok: Schema.Boolean,
    status: Schema.NullOr(AppFireworksEndpointStatus),
    models: Schema.optional(Schema.Array(AppModelOption)),
    clearDraft: Schema.optional(Schema.Boolean),
    error: Schema.NullOr(Schema.String)
  },
  RequestedOpenFireworksSettings: {},
  ClaudeDelegateStatusReceived: {
    status: AppClaudeDelegateStatus,
    prefs: Schema.optional(Schema.NullOr(AppClaudeDelegatePrefsSnapshot))
  },
  TBenchCatalogReceived: {
    tasks: Schema.Array(ComposerTBenchTaskOption)
  },
  ClaudeDelegateToggledEnabled: { enabled: Schema.Boolean },
  ClaudeDelegateAuthModeSelected: { authMode: AppClaudeDelegateAuthMode },
  ClaudeDelegatePermissionModeSelected: { permissionMode: AppClaudeDelegatePermissionMode },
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
    status: Schema.NullOr(AppClaudeDelegateStatus),
    prefs: Schema.optional(Schema.NullOr(AppClaudeDelegatePrefsSnapshot)),
    clearApiKeyDraft: Schema.optional(Schema.Boolean),
    error: Schema.NullOr(Schema.String)
  },
  RequestedOpenClaudeDelegateSettings: {},

  // Google Antigravity (`agy`) External Delegate & Primary ACP Runtime (#14345)
  AntigravityStatusReceived: {
    status: AppAntigravityDelegateStatus,
    prefs: Schema.optional(Schema.NullOr(AppAntigravityPrefsSnapshot))
  },
  AntigravityToggledEnabled: { enabled: Schema.Boolean },
  AntigravityAuthModeSelected: { authMode: AppAntigravityAuthMode },
  AntigravityProfileModeSelected: { profileMode: AppAntigravityProfileMode },
  AntigravityExecutionModeSelected: { executionMode: AppAntigravityExecutionMode },
  AntigravityEffortSelected: { effort: AppAntigravityEffort },
  AntigravityToggledSandbox: { enableSandbox: Schema.Boolean },
  AntigravityToggledShareMcp: { shareMcpServers: Schema.Boolean },
  AntigravityToggledWorktreeDefault: { worktreeByDefault: Schema.Boolean },
  AntigravityToggledAutoResume: { autoResumeAfterUsageLimit: Schema.Boolean },
  AntigravityDraftChanged: {
    field: Schema.Literals([
      "binaryPath",
      "model",
      "gcpProject",
      "gcpLocation",
      "apiKey",
      "authCode"
    ]),
    value: Schema.String
  },
  AntigravityClickedInstallCli: {},
  AntigravityClickedStartLogin: {},
  AntigravityClickedSubmitLoginCode: {},
  AntigravityClickedCancelLogin: {},
  AntigravityClickedSaveConfig: {},
  AntigravityClickedSaveApiKey: {},
  AntigravityClickedClearApiKey: {},
  AntigravityClickedTest: {},
  AntigravityActionSettled: {
    ok: Schema.Boolean,
    status: Schema.NullOr(AppAntigravityDelegateStatus),
    prefs: Schema.optional(Schema.NullOr(AppAntigravityPrefsSnapshot)),
    authorizeUrl: Schema.optional(Schema.NullOr(Schema.String)),
    clearApiKeyDraft: Schema.optional(Schema.Boolean),
    clearAuthCodeDraft: Schema.optional(Schema.Boolean),
    error: Schema.NullOr(Schema.String)
  },
  RequestedOpenAntigravitySettings: {},

  // Centralized Local & OAuth MCP Server Manager (#14345)
  McpStateReceived: { snapshot: AppMcpStateSnapshot },
  McpClickedAddCatalog: { catalogId: Schema.String },
  McpCustomTransportSelected: { transport: AppMcpTransportKind },
  McpCustomDraftChanged: {
    field: Schema.Literals(["name", "target", "token"]),
    value: Schema.String
  },
  McpClickedAddCustom: {},
  McpClickedRemoveServer: { serverId: Schema.String },
  McpToggledRepoServer: { serverId: Schema.String, enabled: Schema.Boolean },
  McpClickedStartOAuth: { serverId: Schema.String },
  McpActionSettled: {
    ok: Schema.Boolean,
    snapshot: Schema.NullOr(AppMcpStateSnapshot),
    clearCustomForm: Schema.optional(Schema.Boolean),
    error: Schema.NullOr(Schema.String)
  },
  RequestedLogout: {},
  InsertedMentionText: { text: Schema.String },

  // Teams & Projects navigation and CRUD
  TpOpenedTeams: {},

  // Docs: a team's pages
  /** Opens the active team's docs: the list, or one doc. */
  DocsOpened: { docId: Schema.NullOr(Schema.String) },
  DocsChangedHeader: {
    title: Schema.String,
    sync: Schema.Literals(["idle", "saving", "offline", "rejected"])
  },
  DocsSetShare: { open: Schema.Boolean },
  DocsCopiedLink: {},
  DocsArchived: {},
  TpOpenedProjects: {},
  TpOpenedProject: { projectId: Schema.String },
  TpBackToChat: {},

  // Environments & Machines navigation and CRUD
  EnvOpenedEnvironments: {},
  EnvRefreshedAll: {},
  EnvDataLoaded: {
    environments: Schema.Array(SandboxEnvironment),
    hosts: Schema.Array(AppDesktopHostItem),
    cachedRepos: Schema.Array(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  DesktopHostsLiveSynced: {
    accountId: Schema.String,
    hosts: Schema.Array(AppDesktopHostItem)
  },
  EnvMapChanged: { map: TopologyMapState },
  EnvConnectCommandDismissed: {},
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
  EnvSharedConnectCommand: {},
  EnvOpenedPairSheet: {
    mode: Schema.optional(Schema.Literals(["code", "local"])),
    code: Schema.optional(Schema.String),
    localOrigin: Schema.optional(Schema.String)
  },
  EnvClosedPairSheet: {},
  EnvPairDraftChanged: {
    field: Schema.Literals(["mode", "code", "origin", "token"]),
    value: Schema.String
  },
  EnvSubmittedPairCode: {},
  EnvRequestedScanPairQr: {},
  EnvScanPairQrSettled: {
    ok: Schema.Boolean,
    value: Schema.NullOr(Schema.String),
    cancelled: Schema.Boolean,
    error: Schema.NullOr(Schema.String)
  },
  EnvPairCodeSettled: {
    ok: Schema.Boolean,
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  EnvSubmittedLocalPair: {},
  EnvLocalPairSettled: {
    ok: Schema.Boolean,
    origin: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  EnvClearedLocalPair: {},
  EnvOpenedTargetSheet: {},
  EnvClosedTargetSheet: {},
  EnvPresenceRefreshRequested: {},
  EnvLocalHostProbed: {
    origin: Schema.String,
    reachable: Schema.Boolean
  },
  EnvSelectedDesktopCwd: {
    hostId: Schema.String,
    cwd: Schema.String
  },
  EnvOpenedManageHost: { hostId: Schema.String },
  EnvClosedManageHost: {},
  EnvHostAuditLoaded: {
    hostId: Schema.String,
    entries: Schema.Array(AppHostControlAuditItem)
  },
  EnvRequestedRenewGrant: { hostId: Schema.String },
  EnvRequestedHostControl: {
    hostId: Schema.String,
    action: Schema.Literals(["drain", "resume", "logs"])
  },
  EnvHostManageActionSettled: {
    ok: Schema.Boolean,
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  EnvConfirmedTargetHandoff: {
    mode: Schema.Literals(["handoff_chat", "future_chats"])
  },
  EnvDismissedTargetHandoff: {},
  EnvTargetHandoffSettled: {
    ok: Schema.Boolean,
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
  FastPathEscalateRequested: { prompt: Schema.String, ruleId: Schema.String },
  VoiceMoreToggled: {},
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
  // Local Dictation (Psionic Cohere Transcribe 2 #14455)
  LocalDictationToggled: {},
  LocalDictationStopped: {},
  LocalDictationCancelled: {},
  LocalDictationLevelChanged: { level: Schema.Number },
  LocalDictationPartialReceived: { text: Schema.String },
  LocalDictationDownloadProgress: { percent: Schema.Number },
  LocalDictationStatusReceived: {
    binaryReady: Schema.Boolean,
    nanoInstalled: Schema.Boolean,
    bigInstalled: Schema.Boolean,
    mode: Schema.Literals(["clean", "verbatim"]),
    language: Schema.String,
    modelId: Schema.String
  },
  LocalDictationStarted: {
    ok: Schema.Boolean,
    needsDownload: Schema.Boolean,
    error: Schema.NullOr(Schema.String)
  },
  LocalDictationSettled: {
    ok: Schema.Boolean,
    text: Schema.String,
    error: Schema.NullOr(Schema.String)
  },
  LocalDictationDownloadRequested: { modelId: Schema.String },
  LocalDictationDownloadSettled: {
    ok: Schema.Boolean,
    error: Schema.NullOr(Schema.String)
  },
  LocalDictationConfigChanged: {
    mode: Schema.optional(Schema.Literals(["clean", "verbatim"])),
    language: Schema.optional(Schema.String),
    modelId: Schema.optional(Schema.String)
  },
  TpToggledProjectsGroup: {},
  TpPickedTeamContext: { value: Schema.String },
  TpRefreshedAll: {},
  TpWorkspaceDataLoaded: {
    teams: Schema.Array(AppTeamItem),
    pendingInvitations: Schema.Array(AppTeamInvitationItem),
    projects: Schema.Array(AppProjectItem),
    cachedRepos: Schema.Array(Schema.String),
    activeTeamId: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  TpTeamsMapChanged: { map: TeamsMapState },
  TpStartedInvite: { teamId: Schema.String },
  TpInspectedTeam: { teamId: Schema.String },
  TpTeamDetailsLoaded: {
    details: Schema.NullOr(AppTeamDetails),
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
  TpProjectAdvancedToggled: { open: Schema.Boolean },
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
    workspace: Schema.NullOr(AppProjectWorkspaceData),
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
  TpThreadFormToggled: { open: Schema.Boolean },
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
  SubagentDetailLoaded: { subagent: Schema.NullOr(AppSubagentState) },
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
  ToggledApprovalsDrawer: {},
  RequestedForkFromTurn: {
    sessionId: Schema.String,
    replySeq: Schema.Number,
    turnId: Schema.String
  },
  SettledForkFromTurn: {
    ok: Schema.Boolean,
    forkedSessionId: Schema.String,
    forkedTitle: Schema.String,
    copiedTurns: Schema.Number,
    error: Schema.NullOr(Schema.String)
  },
  ToggledJobsStrip: {},
  RefreshedJobDetail: { id: Schema.String },
  JobDetailLoaded: {
    job: Schema.NullOr(AppBackgroundJobState),
    requestedId: Schema.String
  },
  RequestedStopJob: { id: Schema.String },
  StopJobSettled: { id: Schema.String, ok: Schema.Boolean },
  JobPollTick: { jobId: Schema.String },

  // Electron-only Psionic Local Models management
  LocalModelSnapshotReceived: { snapshot: AppLocalModelSnapshot },
  LocalModelActionSettled: {
    ok: Schema.Boolean,
    snapshot: Schema.NullOr(AppLocalModelSnapshot),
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
  LocalModelClickedImportCustomVariant: { customVariantId: Schema.String },
  LocalModelClickedServerStart: {},
  LocalModelClickedServerStop: {},
  LocalModelClickedServerRestart: {},
  LocalModelClickedRevealDir: {},
  LocalModelClickedOpenLog: {},
  LocalModelSelectedContext: { value: Schema.String },
  LocalModelSelectedQwen4Context: { value: Schema.String },
  LocalModelSelectedReasoningEffort: { value: Schema.String },
  LocalModelToggledPrewarm: { enabled: Schema.Boolean },
  LocalModelToggledDspark: { enabled: Schema.Boolean },
  LocalModelClickedInstallDspark: {},
  LocalModelClickedRemoveDspark: {},
  LocalModelToggledQwen4Companion: {
    companionId: AppQwen4CompanionId,
    enabled: Schema.Boolean
  },
  LocalModelClickedInstallQwen4Companion: { companionId: AppQwen4CompanionId },
  LocalModelClickedRemoveQwen4Companion: { companionId: AppQwen4CompanionId },
  LocalModelHfTokenDraftChanged: { value: Schema.String },
  LocalModelClickedSaveHfToken: {},
  LocalModelClickedClearHfToken: {},
  LocalModelToggledSwarmSeed: { enabled: Schema.Boolean },
  LocalModelSelectedSwarmUploadLimit: { value: Schema.String },
  LocalModelToggledSwarmHfFirst: { enabled: Schema.Boolean },
  LocalModelPiratefaceKeyDraftChanged: { value: Schema.String },
  LocalModelClickedSavePiratefaceKey: {},
  LocalModelClickedClearPiratefaceKey: {},
  LocalModelClickedReprobeHardware: {},
  LocalModelClickedQualify: { variantId: Schema.optional(Schema.String) },
  LocalModelClickedStartBootstrap: { targetVariantId: Schema.optional(Schema.String) },
  LocalModelToggledBootstrap: { enabled: Schema.Boolean },
  LocalModelDismissedError: {},

  // Unified right split pane & Qwen4-35B-A3B Effect 3D Inference Visualizer
  SwitchedRightPaneMode: { mode: Schema.Literals(["subagent", "jobs", "qwen4_inference"]) },
  ToggledRightPaneExpanded: {},
  RightPaneResized: { widthPx: Schema.Number, commit: Schema.Boolean },
  ToggledQwen4InferenceViz: {},
  ClosedQwen4InferenceViz: {},
  Qwen4VizSelectedFocus: {
    focusId: Qwen4FocusId,
    layerIndex: Schema.optional(Schema.Number)
  },
  Qwen4VizSelectedLayer: { layerIndex: Schema.Number },
  Qwen4VizToggledFreeze: {},
  Qwen4VizToggledDetails: { open: Schema.Boolean },
  Qwen4VizToggledAccent: {},
  Qwen4VizRequestedPopout: { poppedOut: Schema.Boolean },
  Qwen4VizPopoutSettled: { poppedOut: Schema.Boolean },
  Qwen4VizTelemetryReceived: { frame: Qwen4InferenceTelemetryFrame },
  Qwen4VizPrefsSynced: {
    accentMode: Schema.optional(Qwen4ViewerAccent),
    defaultFocus: Schema.optional(Qwen4FocusId),
    widthPx: Schema.optional(Schema.Number)
  },

  // Interactive question_asked forms (`forms.ask` / `question` tool / MCP elicitations / delegates)
  QuestionAskedReceived: { question: AppPendingQuestion },
  QuestionResolvedReceived: {
    id: Schema.String,
    status: Schema.Literals(["replied", "cancelled"])
  },
  PendingQuestionsHydrated: { questions: Schema.Array(AppPendingQuestion) },
  QuestionSubmitted: {
    id: Schema.String,
    sessionId: Schema.String,
    answerJson: Schema.String
  },
  QuestionCancelled: {
    id: Schema.String,
    sessionId: Schema.String
  },
  QuestionReplySettled: {
    id: Schema.String,
    ok: Schema.Boolean,
    error: Schema.NullOr(Schema.String)
  },

  // Desktop BitTorrent v1+v2 (BEP 52) Swarm & Torrent Client UI (#14371) + Read-Only Monitor (#14372)
  SwarmOpenedView: { hostId: Schema.optional(Schema.String) },
  SwarmReadOnlySelectedHost: { hostId: Schema.String },
  SwarmReadOnlyToggledRow: { torrentId: Schema.String },
  SwarmToggledBundle: { bundleKey: Schema.String },
  SwarmFilterTabSelected: { tab: AppSwarmFilterTab },
  SwarmSearchFilterChanged: { value: Schema.String },
  SwarmSortColumnClicked: { column: AppSwarmSortColumn },
  SwarmSelectedTorrent: { torrentId: Schema.String },
  SwarmClosedInspector: {},
  SwarmToggledDetails: { open: Schema.Boolean },
  SwarmToggledAdvanced: { open: Schema.Boolean },
  SwarmRewardsSelected: { open: Schema.Boolean },
  SwarmToggledSheetAdvanced: { open: Schema.Boolean },
  SwarmGraphChanged: { state: SplineGraphState },
  SwarmGraphOpenedTransfer: { torrentId: Schema.String },
  SwarmInspectorTabSelected: { tab: AppSwarmInspectorTab },
  SwarmSelectedDownloadLimit: { value: Schema.String },
  SwarmCopiedValue: { key: Schema.String, text: Schema.String },
  SwarmCopiedReset: { key: Schema.String },
  SwarmDismissedBanner: {},
  SwarmClickedAction: {
    action: Schema.Literals([
      "pause",
      "resume",
      "pauseAll",
      "resumeAll",
      "verify",
      "reannounce",
      "reannounceAll",
      "detach",
      "revealInFinder"
    ]),
    torrentId: Schema.optional(Schema.String),
    filePath: Schema.optional(Schema.String)
  },
  SwarmActionSettled: {
    ok: Schema.Boolean,
    snapshot: Schema.NullOr(AppLocalModelSnapshot),
    notice: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String)
  },
  SwarmOpenedModal: { modal: AppSwarmModalKind },
  SwarmClosedModal: {},
  SwarmPfQueryChanged: { value: Schema.String },
  SwarmPfToggledOffline: { checked: Schema.Boolean },
  SwarmPfSubmittedSearch: { syncIndex: Schema.optional(Schema.Boolean) },
  SwarmPfSearchSettled: { result: AppPirateFaceSearchResult },
  SwarmPfClickedInspectRepo: { repoId: Schema.String },
  SwarmPfRepoInfoSettled: { info: AppPirateFaceRepoInfo },
  SwarmPfClickedDownload: {
    repoId: Schema.String,
    magnet: Schema.optional(Schema.String),
    webseedUrl: Schema.optional(Schema.String),
    pathInRepo: Schema.optional(Schema.String),
    sha256: Schema.optional(Schema.String),
    displayName: Schema.optional(Schema.String)
  },
  SwarmAddDraftChanged: {
    field: Schema.Literals(["magnet", "webseed", "displayName", "selectedFilePath"]),
    value: Schema.String
  },
  SwarmAddClickedPickTorrent: {},
  SwarmAddPickedTorrentSettled: {
    ok: Schema.Boolean,
    canceled: Schema.Boolean,
    inspected: Schema.NullOr(AppSwarmInspectTorrentResult),
    error: Schema.NullOr(Schema.String)
  },
  SwarmAddSubmittedTransfer: {},
  SwarmAddTransferSettled: {
    ok: Schema.Boolean,
    id: Schema.NullOr(Schema.String),
    snapshot: Schema.NullOr(AppLocalModelSnapshot),
    error: Schema.NullOr(Schema.String)
  },
  SwarmPublishDraftChanged: {
    field: Schema.Literals(["repo", "quant", "revision", "license"]),
    value: Schema.String
  },
  SwarmPublishToggledDirect: { checked: Schema.Boolean },
  SwarmPublishToggledSeededFile: { filePath: Schema.String },
  SwarmPublishClickedPickFiles: {},
  SwarmPublishPickedFilesSettled: { filePaths: Schema.Array(Schema.String) },
  SwarmPublishClickedDryRun: {},
  SwarmPublishClickedSubmitLive: {},
  SwarmPublishSettled: {
    dryRun: Schema.Boolean,
    result: Schema.NullOr(AppSwarmSubmitResult),
    snapshot: Schema.NullOr(AppLocalModelSnapshot),
    error: Schema.NullOr(Schema.String)
  }
})
export type AppMsg = typeof AppMsg.Type

