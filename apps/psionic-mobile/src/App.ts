import { Effect, Queue, Schema, Stream } from "effect"
import { Command, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import {
  ArcadeActivityIndicator,
  ArcadeArwesButton,
  ArcadeButton,
  ArcadeCopyButton,
  ArcadeFrame,
  ArcadeSpotlight,
  CodeBlock,
  DiffView,
  Drawer,
  DrawerProvider,
  InlinePair,
  MarkdownView,
  RingGlyph,
  Row,
  RowList,
  SciFiFrame,
  UiColorThemeId,
  WordSwitcher
} from "@openagentsinc/ui"
import {
  coerceMobileOnboardingState,
  controlRemoteHostQuickstartJob,
  ejectRemoteHostModel,
  fetchRemoteHostQuickstartView,
  type MobileOnboardingPath,
  renderCoalesceMobileOnboardingSheet,
  renderRemoteHostQuickstartRail,
  triggerRemoteHostQuickstart
} from "./coalesceMobileOnboarding.ts"
import {
  type DiscoveredLanHost,
  type HostDoctorReport,
  invokeMobileBridgeRpc,
  isNativeIosBridgeAvailable,
  isSessionDeepLinkUri,
  mobileBridge,
  type MobileOtaStatus,
  type MobilePendingShareItem,
  type MobilePickedAttachment,
  type MobileRecentPhotoThumb,
  type MobileSseFrameEvent,
  type MobileVoiceDictationResult,
  type MobileVoiceStatus,
  type MobileVoiceStyle,
  type PairedHostSummary,
  parseSessionDeepLinkUri,
  type PendingPairPreview,
  PSIONIC_MOBILE_PMU1_SCHEMA_V1,
  rankFuzzyCandidates,
  readMobileInitSnapshot,
  requestHostJson,
  subscribeIncomingPairUris,
  subscribeIncomingSessionUris,
  subscribeMobileNetworkChanges,
  subscribeMobileSseFrames,
  subscribeMobileVoiceEvents,
  subscribeMobileZealotProgress,
  subscribePendingSharesAvailable,
  type MobileZealotBenchReceipt,
  type MobileZealotDownloadProgressEvent,
  type MobileZealotProbeResult,
  type MobileZealotStatus
} from "./bridge.ts"
import { syncCoalescePairBackdrop } from "./coalesceBackdrop.ts"
import {
  LiveActivityThrottleController,
  MobileClientMcpConsentCoordinator,
  MobileVoiceDuplexController,
  type MobileVoiceDuplexState,
  parseClientMcpSseFrame,
  type PendingClientMcpConsentItem,
  renderClientMcpConsentSheet,
  renderMobileVoiceDuplexSheet
} from "./voiceAndMcpSheet.ts"
import {
  FocusAwareEventBatcher,
  mintClientSortableId,
  PromptOutboxQueue,
  ScrollIntentTracker,
  scrubOutboundTextBeforeNetwork,
  ThreadTailAutoScroller,
  type UploadedOutboxAttachment,
  withHostSwitchDeadline
} from "./outboxAndBatcher.ts"
import {
  extractPsf1PreviewUrlsFromText,
  renderAttachmentSourceSheet,
  renderComposerAttachmentChips,
  renderTranscriptAttachmentsRow,
  type TranscriptAttachmentBadge
} from "./attachmentHelpers.ts"
import {
  buildLanDiscoveryConnectUrl,
  LAN_PAIR_CODE_INPUT_ID,
  renderLanDiscoverySection
} from "./lanDiscoveryRow.ts"
import {
  extractLocalhostPreviewTargets,
  mintAndOpenSessionPreview,
  type PreviewRuntimeErrorEntry,
  renderPreviewErrorBar,
  renderPreviewTriggerBar
} from "./previewTrigger.ts"
import {
  type ApprovalCardKind,
  buildPlanMarkdownDownloadMeta,
  buildQuestionAnswersPayload,
  copyCodeBlockFromClickTargetSync,
  engineFileDiffToUnifiedPatch,
  evaluateIncomingApprovalGateBadge,
  extractAntigravityToolDurationMs,
  extractMobileFileDiffFromEvent,
  formatMessageClockTime,
  isSyntheticImportedContextMessage,
  mendStreamingMarkdown,
  type MobileFileDiff,
  OTHER_OPTION_SENTINEL,
  parsePlanApprovalMarkdown,
  parseQuestionApprovalSpec,
  previewApprovalFileDiff,
  renderPermissionArgsScrollbox,
  renderPlanCardActions,
  renderQuestionCardHeader,
  resolveApprovalCardKind,
  summarizeThinkingItem,
  summarizeToolItem,
  toggleQuestionSelection,
  truncateToolOutputMiddle
} from "./workbenchHelpers.ts"
import {
  cancelDiffReviewDraft,
  clearDiffReviewComments,
  countHiddenTestFiles,
  createDiffReviewDraftState,
  deleteDiffReviewComment,
  type DiffReviewDraftState,
  editDiffReviewComment,
  filterDiffFilesByTests,
  renderChangesToolbar,
  renderDiffReviewChips,
  renderInlineCommentComposer,
  saveDiffReviewComment,
  selectDiffReviewLine,
  serializeDiffReviewForPrompt,
  stepFileJumpIndex,
  toDiffLineComments,
  updateDiffReviewDraftText
} from "./diffReviewComments.ts"
import {
  routeOfflineIntentWithZealotSelect,
  scoreApprovalCardWithZealotGate,
  scoreSessionTrajectoryWithZealotWatchdog,
  scrubWithZealotRedact,
  summarizeDiffWithOfflineEdgeDecoder,
  summarizeThreadWithAppleFm
} from "./zealotWorkflows.ts"
import {
  formatBatchElapsed,
  formatLiveElapsedFromStart,
  groupTurnWorkLog,
  isToolBatchExpanded,
  renderToolCallBatch,
  tickLiveElapsedElements,
  toggleToolBatchExpanded
} from "./toolBatching.ts"
import {
  computeComposerTextareaHeightPx,
  renderMobileComposerBar
} from "./workspaceControls.ts"
import {
  DEFAULT_SNOOZE_DURATION_MS,
  filterInboxRowsByHarness,
  filterInboxRowsByQuery,
  filterLocalHarnessesByHarness,
  getSwipeTriageActions,
  type InboxApprovalSummary,
  type InboxHarnessFilter,
  type InboxRowTelemetry,
  type InboxSearchHit,
  type InboxTriageState,
  isShelfCollapsed,
  isUndoBannerVisible,
  partitionInboxShelves,
  renderActiveInboxCard,
  renderArchivedBulkBar,
  renderCompactSettledRow,
  renderCompactSnoozedRow,
  renderInboxHarnessFilterStrip,
  renderInboxSearchBar,
  renderInboxShelfHeader,
  renderSettledShowMoreButton,
  renderSwipeableInboxRow,
  renderUndoTriageBanner,
  rowStableKey,
  SETTLED_INITIAL_PAGE_SIZE,
  SETTLED_PAGE_INCREMENT,
  ShiftGuard,
  toggleArchivedSelection,
  type UndoTriageState
} from "./inboxShelves.ts"
import {
  applyVtChunk,
  clampPtyFontPx,
  createVtScreenBuffer,
  PTY_DEFAULT_FONT_PX,
  renderTerminalVtSheet,
  type VtTabViewModel
} from "./terminalVtSheet.ts"
import {
  type MobileGitPrView,
  renderGitWritebackPanel
} from "./gitWritebackPanel.ts"
import {
  makePendingSteerRequest,
  renderQueuedFollowUpsStrip,
  renderSubagentInspectorDrawer,
  renderSubagentStatusBar,
  resolvePendingSteerRequest,
  type SubagentTaskSummary
} from "./subagentsAndQueue.ts"
import {
  type HostResourcesView,
  renderHostHealthPanel,
  renderHostPressureWarningPill,
  type ScheduledTaskItemView
} from "./hostHealthPanel.ts"
import {
  buildCatchUpQueue,
  estimateThreadContextUsage,
  renderActionableErrorCard,
  renderCatchUpDeckModal,
  renderContextBreakdownDrawer,
  renderOnePickerSheet,
  renderSessionContextRing,
  renderThreadActionsDrawer
} from "./productionUx.ts"
import {
  appendCatalogDeltaEvents,
  type ExternalControlMode,
  normalizeExternalControlMode,
  parseCatalogUpdatedSsePayload
} from "./externalSessionBanner.ts"
import {
  CloudAccountSource,
  type CloudAccountSummaryView,
  type CloudMirrorTranscriptItem,
  type CloudSandboxSessionInput,
  DEFAULT_CLOUD_MODEL,
  type DecryptedMirroredSessionView,
  mergeHybridWorkspaceInbox
} from "./cloudSource.ts"
import { renderCloudAccountSection } from "./cloudSyncUi.ts"
import {
  applyAutocompleteToTextareaSync,
  buildCloudPq4aFallbackBody,
  buildMobileModelOptions,
  type ComposerAutocompleteItem,
  DEFAULT_MOBILE_MODEL_ID,
  extractComposerTrigger,
  insertFileMentionIntoComposerSync,
  isLocalOrZeratulModel,
  MOBILE_SLASH_COMMANDS,
  type MobileFileReadPreview,
  type MobileFsItem,
  type MobileGitStatusView,
  type MobileReasoningEffort,
  type MobileThreadPanel,
  type MobileUiPermissionMode,
  type MobileWorkspaceSummary,
  normalizeReasoningEffort,
  OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID,
  PSIONIC_ZERATUL_MODEL_ID,
  renderComposerAutocompletePopover,
  renderNewThreadDrawer,
  renderThreadControlsDrawer,
  shouldFallbackLocalToCloudPq4a,
  uiPermissionToWire,
  wirePermissionToUi
} from "./workspaceControls.ts"
import {
  asZealotGymState,
  computeCandidateShuffleDelta,
  computeMaxSpeedReceipt,
  createInitialZealotGymState,
  permuteCandidateOptions,
  renderZealotGymPane,
  ZEALOT_MAX_SPEED_BURST_MS,
  ZEALOT_MAX_SPEED_MAX_RUNS,
  ZEALOT_MAX_SPEED_MIN_RUNS,
  ZEALOT_MAX_SPEED_PAYLOAD,
  ZEALOT_PLAYGROUND_INPUT_ID,
  ZEALOT_PLAYGROUND_PRESETS,
  ZEALOT_REDACT_INPUT_ID,
  ZEALOT_REDACT_PRESETS,
  type MobileZealotMaxSpeedReceipt,
  type ZealotBenchProgress,
  type ZealotBenchStepView,
  type ZealotGymSubView,
  type ZealotLayer1Override,
  type ZeratulTabMode
} from "./zealotGym.ts"
import { buildBrowserZealotProbe } from "./zealotBrowserFallback.ts"
import {
  buildLiveRepoCodebaseFiles,
  buildZeratulActionPlan,
  evaluateZeratulFileWithProbe,
  findZeratulCodebasePack,
  LIVE_REPO_PACK_ID,
  ZERATUL_ROUTE_CANDIDATES,
  type ZeratulBurstRun,
  type ZeratulCartridgeFileSignals,
  type ZeratulCodebaseFile,
  type ZeratulFileDecisions
} from "./zeratulBurst.ts"
import {
  buildRealRankedFile,
  classifyTargetModels,
  compileRealZeratulHandoffBrief,
  deriveFlagSecLabel,
  estimateTokenCount,
  extractCandidateScores,
  extractLineLabels,
  findZeratulIssuePreset,
  isNativeMobileShell,
  mobileFileDiffsToHunks,
  selectRealRepoFiles,
  ZERATUL_ISSUE_INPUT_ID,
  ZERATUL_OFFLINE_SAMPLE_FILES,
  type ZeratulCartridgeRequest,
  type ZeratulCartridgeResponse,
  type ZeratulDemoAuditResult,
  type ZeratulDemoDiffHunk,
  type ZeratulDemoRankedFile,
  type ZeratulDemoRun,
  type ZeratulExecutionSource,
  type ZeratulSourceFileInput
} from "./zeratulDemo.ts"
import {
  DEFAULT_MOBILE_UI_MODE,
  formatZeratulWorkingLabel,
  loadPersistedUiMode,
  type MobileUiMode,
  normalizeMobileUiMode,
  pickMostRecentZeratulSession,
  renderZeratulComposer,
  renderZeratulHeader,
  renderZeratulMenuDrawer,
  renderZeratulVoiceSheet,
  savePersistedUiMode,
  ZERATUL_EMPTY_STATE_COPY,
  ZERATUL_MODE_MODEL_ID,
  ZERATUL_MODE_PERMISSION_UI,
  ZERATUL_MODE_PERMISSION_WIRE,
  ZERATUL_MODE_REASONING_EFFORT
} from "./zeratulMode.ts"
import {
  collectVoiceWorkspaceVocabulary,
  type DictationCorrectionLearner,
  VoiceDictationController,
  type VoiceDictationViewSnapshot,
  type VoiceLanguageCode,
  type VoiceRemoteAsrRouter,
  type ZeratulVoiceCallController
} from "./voiceDictationController.ts"

export type MobileTab = "inbox" | "thread" | "hosts" | "gym"
export type MobileDiffScope = "all" | "uncommitted" | "turn"

export interface LiveApprovalView {
  readonly approvalID: string
  readonly sessionID: string
  readonly toolName: string
  readonly summary: string
  readonly rawArgs: string
  readonly reason?: string | undefined
  readonly kind?: ApprovalCardKind | undefined
}

export interface LiveSessionRowView {
  readonly hostId: string
  readonly hostName: string
  readonly sessionId: string
  readonly title: string
  readonly status: "idle" | "running" | "waiting_approval" | "stopped" | "error"
  readonly model: string
  readonly cwd: string
  readonly updatedAt: string
  readonly createdAt?: string | undefined
  readonly turns: number
  readonly latestSeq: number
  readonly pendingApprovals: ReadonlyArray<LiveApprovalView>
  readonly gitBranch?: string | undefined
  readonly isWorktree?: boolean | undefined
  readonly harness?: string | undefined
  readonly diffAdditions?: number | undefined
  readonly diffDeletions?: number | undefined
  readonly runStartedAtMs?: number | undefined
  readonly triageState?: InboxTriageState | undefined
  readonly snoozedUntilMs?: number | undefined
}

export interface CatalogSessionRowView {
  readonly hostId: string
  readonly hostName: string
  readonly catalogId: string
  readonly harness: string
  readonly title: string
  readonly cwd: string
  readonly model: string
  readonly updatedAt: string
  readonly updatedAtMs: number
  readonly turnCount: number
  readonly messageCount: number
  readonly controlMode?: "observed_active" | "handoff_ready" | undefined
}

export interface TranscriptItemView {
  readonly id: string
  readonly kind: "user" | "assistant" | "tool" | "error" | "thinking" | "system"
  readonly text: string
  readonly createdAtMs?: number | undefined
  readonly startedAtMs?: number | undefined
  readonly durationMs?: number | undefined
  readonly streaming?: boolean | undefined
  readonly toolName?: string | undefined
  readonly toolArgs?: string | undefined
  readonly toolOutput?: string | undefined
  readonly toolStatus?: "running" | "ok" | "error" | undefined
  readonly fileDiff?: MobileFileDiff | undefined
  readonly attachments?: ReadonlyArray<TranscriptAttachmentBadge> | undefined
  readonly queued?: boolean | undefined
  readonly systemKind?: "compaction" | "notice" | undefined
  readonly detailText?: string | undefined
}

const MobileTabSchema = Schema.Literals(["inbox", "thread", "hosts", "gym"])
const MobileUiModeSchema = Schema.Literals(["zeratul", "full"])
const InboxHarnessFilterSchema = Schema.Literals(["all", "active", "antigravity", "psionic"])
const ZealotSubViewSchema = Schema.Literals(["control", "playground", "redact", "bench", "zeratul"])
const ZeratulTabModeSchema = Schema.Literals(["demo", "burst"])
const ZealotBackendModeSchema = Schema.Literals(["auto", "metal", "neon"])
const ZealotLayer1OverrideSchema = Schema.Literals(["auto", "allow", "prompt", "block"])
const MobileDiffScopeSchema = Schema.Literals(["all", "uncommitted", "turn"])
const ApprovalDecisionChoiceSchema = Schema.Literals(["allow", "allow-session", "deny"])
const ApprovalCardKindSchema = Schema.Literals(["permission", "question", "plan"])
const MobileThreadPanelSchema = Schema.Literals(["config", "files", "git", "terminal"])
const MobileReasoningEffortSchema = Schema.Literals(["low", "medium", "high"])
const MobileUiPermissionModeSchema = Schema.Literals(["allow-all", "auto-edit", "plan", "ask"])

export const MobileModel = Schema.Struct({
  uiMode: Schema.optional(MobileUiModeSchema),
  zeratulMenuOpen: Schema.optional(Schema.Boolean),
  zeratulVoiceSheetOpen: Schema.optional(Schema.Boolean),
  zeratulVoiceSnapshot: Schema.optional(Schema.Unknown),
  zeratulAddingHost: Schema.optional(Schema.Boolean),
  activeTab: MobileTabSchema,
  interactiveMarked: Schema.Boolean,
  fontsReady: Schema.Boolean,
  loadingInbox: Schema.Boolean,
  pairingBusy: Schema.Boolean,
  sendingPrompt: Schema.Boolean,
  continuingCatalog: Schema.Boolean,
  statusNotice: Schema.optional(Schema.String),
  errorNotice: Schema.optional(Schema.String),
  hosts: Schema.Array(Schema.Unknown),
  selectedHostFilter: Schema.String,
  selectedInboxFilter: Schema.optional(InboxHarnessFilterSchema),
  inspectedHostId: Schema.optional(Schema.String),
  pendingPairPreview: Schema.optional(Schema.Unknown),
  doctorReport: Schema.optional(Schema.Unknown),
  liveSessions: Schema.Array(Schema.Unknown),
  catalogSessions: Schema.Array(Schema.Unknown),
  cloudAccount: Schema.optional(Schema.Unknown),
  cloudAuthBusy: Schema.Boolean,
  cloudAdvancedOpen: Schema.Boolean,
  mirroredSessions: Schema.Array(Schema.Unknown),
  cloudSandboxSessions: Schema.Array(Schema.Unknown),
  continuingInCloud: Schema.Boolean,
  activeSelectionKind: Schema.Literals(["none", "live", "catalog", "cloud_mirror", "cloud_sandbox"]),
  activeHostId: Schema.optional(Schema.String),
  activeSessionId: Schema.optional(Schema.String),
  activeCatalogId: Schema.optional(Schema.String),
  activeOriginHostId: Schema.optional(Schema.String),
  activeOriginSessionId: Schema.optional(Schema.String),
  activeContinuedConversationId: Schema.optional(Schema.String),
  activeCloudConversationId: Schema.optional(Schema.String),
  activeCloudCwd: Schema.optional(Schema.String),
  activeCatalogControlMode: Schema.optional(Schema.Literals(["observed_active", "handoff_ready"])),
  activeCatalogHarnessLabel: Schema.optional(Schema.String),
  activeTitle: Schema.String,
  activeSubtitle: Schema.String,
  activeStatus: Schema.Literals(["idle", "running", "waiting_approval", "stopped", "error"]),
  activeLastSeq: Schema.Number,
  activeStreamId: Schema.optional(Schema.String),
  transcriptItems: Schema.Array(Schema.Unknown),
  transcriptVisibleLimit: Schema.optional(Schema.Number),
  copiedAssistantId: Schema.optional(Schema.String),
  activeApprovals: Schema.Array(Schema.Unknown),
  followingTail: Schema.Boolean,
  composerCollapsed: Schema.optional(Schema.Boolean),
  composerForceExpanded: Schema.optional(Schema.Boolean),
  outboxTick: Schema.Number,
  viewportWidth: Schema.Number,
  diffDrawerOpen: Schema.Boolean,
  diffDrawerLoading: Schema.Boolean,
  diffScope: MobileDiffScopeSchema,
  diffFocusFile: Schema.optional(Schema.String),
  diffBranch: Schema.optional(Schema.String),
  sessionDiffs: Schema.Array(Schema.Unknown),
  questionSelections: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  settlingApprovalId: Schema.optional(Schema.String),
  newThreadDrawerOpen: Schema.Boolean,
  newThreadLoading: Schema.Boolean,
  newThreadCreating: Schema.Boolean,
  newThreadHostId: Schema.String,
  newThreadWorkspaces: Schema.Array(Schema.Unknown),
  newThreadWorkspacePath: Schema.String,
  newThreadWorkspaceFilter: Schema.optional(Schema.String),
  newThreadUseWorktree: Schema.Boolean,
  newThreadModel: Schema.String,
  threadControlsOpen: Schema.Boolean,
  threadControlsPanel: MobileThreadPanelSchema,
  activeModel: Schema.String,
  availableModels: Schema.Array(Schema.String),
  favoriteModels: Schema.Array(Schema.String),
  recentModels: Schema.Array(Schema.String),
  modelPickerOpen: Schema.Boolean,
  activeReasoningEffort: MobileReasoningEffortSchema,
  activePermissionMode: MobileUiPermissionModeSchema,
  fsPath: Schema.String,
  fsLoading: Schema.Boolean,
  fsEntries: Schema.Array(Schema.Unknown),
  activeFileRead: Schema.optional(Schema.Unknown),
  workspaceFilesCache: Schema.Array(Schema.String),
  workspaceFilesSessionId: Schema.optional(Schema.String),
  gitLoading: Schema.Boolean,
  gitStatus: Schema.optional(Schema.Unknown),
  ptyRunning: Schema.Boolean,
  ptyOutput: Schema.String,
  ptyNextOffset: Schema.Number,
  ptyExitCode: Schema.optional(Schema.Number),
  autocompleteItems: Schema.Array(Schema.Unknown),
  autocompleteIndex: Schema.Number,
  draftAttachments: Schema.Array(Schema.Unknown),
  attachSourceDrawerOpen: Schema.Boolean,
  lanDiscoveredHosts: Schema.Array(Schema.Unknown),
  lanScanning: Schema.Boolean,
  lanSelectedServerId: Schema.optional(Schema.String),
  openingPreviewPort: Schema.optional(Schema.Number),
  voiceSheetOpen: Schema.Boolean,
  voiceState: Schema.Unknown,
  clientMcpPrompt: Schema.optional(Schema.Unknown),
  clientMcpBusy: Schema.Boolean,
  // GH-15060 Inline diff review
  diffReview: Schema.optional(Schema.Unknown),
  diffHideTests: Schema.optional(Schema.Boolean),
  diffFileJumpIndex: Schema.optional(Schema.Number),
  // GH-15061 Exploration tool batching
  toolBatchExpand: Schema.optional(Schema.Unknown),
  composerDraft: Schema.optional(Schema.String),
  // GH-15062 & GH-15064 Inbox shelves, search, undo triage & archived bulk actions
  shiftGuard: Schema.optional(Schema.Unknown),
  inboxSearchQuery: Schema.optional(Schema.String),
  inboxSearchHits: Schema.optional(Schema.Array(Schema.Unknown)),
  inboxShowArchived: Schema.optional(Schema.Boolean),
  selectedArchivedIds: Schema.optional(Schema.Array(Schema.String)),
  undoTriage: Schema.optional(Schema.Unknown),
  triageOverrides: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  snoozeUntilOverrides: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  settledAtOverrides: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  visitedSessionAtMs: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  collapsedShelves: Schema.optional(Schema.Array(Schema.String)),
  shelfCollapseOverrides: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
  settledVisibleCount: Schema.optional(Schema.Number),
  // GH-15063 New thread draft controls
  newThreadBaseBranch: Schema.optional(Schema.String),
  newThreadDraftPrompt: Schema.optional(Schema.String),
  // GH-15065 Terminal VT sheet
  terminalVtOpen: Schema.optional(Schema.Boolean),
  terminalVtState: Schema.optional(Schema.Unknown),
  // GH-15066 Git writeback & fuzzy file filter
  gitCommitMessage: Schema.optional(Schema.String),
  gitConfirmDefaultPush: Schema.optional(Schema.Boolean),
  gitPr: Schema.optional(Schema.Unknown),
  gitLastError: Schema.optional(Schema.String),
  filesFuzzyQuery: Schema.optional(Schema.String),
  fileJumpLineInput: Schema.optional(Schema.String),
  fileActiveLine: Schema.optional(Schema.Number),
  // GH-15067 Subagents & queued follow-ups
  subagents: Schema.optional(Schema.Array(Schema.Unknown)),
  subagentDrawerOpen: Schema.optional(Schema.Boolean),
  queuedExpanded: Schema.optional(Schema.Boolean),
  // GH-15068 Host health & scheduled tasks
  hostResources: Schema.optional(Schema.Unknown),
  hostScheduledTasks: Schema.optional(Schema.Array(Schema.Unknown)),
  hostHealthAdvancedOpen: Schema.optional(Schema.Boolean),
  hostEvictingCaches: Schema.optional(Schema.Boolean),
  // GH-15069 Question collapse & preview error bar
  collapsedQuestionIds: Schema.optional(Schema.Array(Schema.String)),
  previewErrors: Schema.optional(Schema.Array(Schema.Unknown)),
  otaStatus: Schema.optional(Schema.Unknown),
  otaChecking: Schema.optional(Schema.Boolean),
  otaApplying: Schema.optional(Schema.Boolean),
  otaLastCheckedMs: Schema.optional(Schema.Number),
  otaAutoUpdateDev: Schema.optional(Schema.Boolean),
  onePickerOpen: Schema.optional(Schema.Boolean),
  onePickerSearch: Schema.optional(Schema.String),
  contextDrawerOpen: Schema.optional(Schema.Boolean),
  catchUpOpen: Schema.optional(Schema.Boolean),
  threadActionsOpen: Schema.optional(Schema.Boolean),
  catchUpIndex: Schema.optional(Schema.Number),
  catchUpDismissedKeys: Schema.optional(Schema.Array(Schema.String)),
  unreadBelowCount: Schema.optional(Schema.Number),
  expandedErrorIds: Schema.optional(Schema.Array(Schema.String)),
  dismissedErrorIds: Schema.optional(Schema.Array(Schema.String)),
  recentPhotos: Schema.optional(Schema.Array(Schema.Unknown)),
  photoPermission: Schema.optional(Schema.Literals(["authorized", "limited", "prompt", "denied"])),
  activeZeratulStatus: Schema.optional(Schema.String),
  activeTurnActivity: Schema.optional(Schema.String),
  pendingUserPrompt: Schema.optional(Schema.String),
  colorTheme: Schema.optional(UiColorThemeId),
  coalesceOnboardingOpen: Schema.optional(Schema.Boolean),
  coalesceOnboarding: Schema.optional(Schema.Unknown),
  unpairedGymOpen: Schema.Boolean,
  zealotGym: Schema.Unknown
})
export type MobileModel = typeof MobileModel.Type

export const MobileProps = Schema.Struct({
  restoredPingSeq: Schema.optional(Schema.Number),
  presetModel: Schema.optional(MobileModel),
  initialUiMode: Schema.optional(MobileUiModeSchema)
})
export type MobileProps = typeof MobileProps.Type

export const MobileMsg = UiSchema.TaggedEnum({
  BootCompleted: {
    fontsReady: Schema.Boolean,
    hosts: Schema.Array(Schema.Unknown),
    liveSessions: Schema.Array(Schema.Unknown),
    catalogSessions: Schema.Array(Schema.Unknown),
    cloudAccount: Schema.optional(Schema.Unknown),
    mirroredSessions: Schema.optional(Schema.Array(Schema.Unknown)),
    cloudSandboxSessions: Schema.optional(Schema.Array(Schema.Unknown)),
    pendingPairPreview: Schema.optional(Schema.Unknown),
    pendingSessionUri: Schema.optional(Schema.String),
    otaStatus: Schema.optional(Schema.Unknown),
    zealotStatus: Schema.optional(Schema.Unknown),
    voiceStatus: Schema.optional(Schema.Unknown),
    restoredPsb1: Schema.optional(Schema.Unknown),
    errorNotice: Schema.optional(Schema.String)
  },
  SelectTab: { tab: MobileTabSchema },
  SetUiMode: { mode: MobileUiModeSchema },
  ZeratulNewChatRequested: {},
  OpenZeratulMenuRequested: {},
  CloseZeratulMenuRequested: {},
  OpenZeratulVoiceSheetRequested: {},
  CloseZeratulVoiceSheetRequested: {},
  ZeratulSelectVoiceModel: { modelId: Schema.String },
  ZeratulPrepareVoiceModelRequested: {
    modelId: Schema.String,
    allowCellular: Schema.optional(Schema.Boolean)
  },
  ZeratulRecoverRemoteVoiceRequested: {},
  ZeratulSelectVoiceLanguage: { language: Schema.String },
  ZeratulSelectVoiceStyle: { style: Schema.Literals(["code", "prose", "verbatim"]) },
  ZeratulToggleSendOnRelease: {},
  ZeratulMicPointerDown: { clientX: Schema.Number },
  ZeratulMicPointerMove: { clientX: Schema.Number },
  ZeratulMicPointerUp: {},
  ZeratulMicClicked: {},
  ZeratulFinishDictationRequested: {},
  ZeratulCancelDictationRequested: {},
  ZeratulUndoDictationRequested: {},
  ZeratulVoiceStatusSynced: {
    status: Schema.optional(Schema.Unknown),
    errorNotice: Schema.optional(Schema.String)
  },
  ZeratulDictationStarted: {
    epoch: Schema.Number,
    dictationMode: Schema.Literals(["hold", "tap"]),
    voiceStatus: Schema.optional(Schema.Unknown),
    errorNotice: Schema.optional(Schema.String)
  },
  ZeratulDictationFinished: {
    result: Schema.optional(Schema.Unknown),
    tapLatched: Schema.optional(Schema.Boolean),
    errorNotice: Schema.optional(Schema.String)
  },
  ZeratulVoiceBridgeSynced: {
    spontaneousResult: Schema.optional(Schema.Unknown)
  },
  OpenZeratulPairNewHostRequested: {},
  CancelZeratulPairNewHostRequested: {},
  SelectHostFilter: { hostId: Schema.String },
  SelectInboxFilter: { filter: InboxHarnessFilterSchema },
  InspectHost: { hostId: Schema.String },
  RefreshInboxRequested: {},
  SilentRefreshInboxRequested: { skipRace: Schema.optional(Schema.Boolean) },
  SilentRefreshInboxSkipped: {},
  InboxRefreshed: {
    hosts: Schema.Array(Schema.Unknown),
    liveSessions: Schema.Array(Schema.Unknown),
    catalogSessions: Schema.Array(Schema.Unknown),
    cloudAccount: Schema.optional(Schema.Unknown),
    mirroredSessions: Schema.optional(Schema.Array(Schema.Unknown)),
    cloudSandboxSessions: Schema.optional(Schema.Array(Schema.Unknown)),
    errorNotice: Schema.optional(Schema.String)
  },
  PairUriSubmitted: {},
  IncomingPairUriReceived: { uri: Schema.String },
  IncomingSessionUriReceived: { uri: Schema.String },
  ScanQrRequested: {},
  PairPreviewLoaded: { preview: Schema.Unknown },
  PairPreviewCanceled: {},
  ConfirmPairRequested: {},
  PairRedeemed: {
    host: Schema.Unknown,
    hosts: Schema.Array(Schema.Unknown),
    liveSessions: Schema.Array(Schema.Unknown),
    catalogSessions: Schema.Array(Schema.Unknown),
    cloudAccount: Schema.optional(Schema.Unknown),
    mirroredSessions: Schema.optional(Schema.Array(Schema.Unknown)),
    cloudSandboxSessions: Schema.optional(Schema.Array(Schema.Unknown))
  },
  RaceHostsRequested: { hostId: Schema.optional(Schema.String) },
  DiagnoseHostRequested: { hostId: Schema.String },
  DoctorLoaded: { doctor: Schema.Unknown },
  DiscoverLanRequested: {},
  LanHostsDiscovered: { hosts: Schema.Array(Schema.Unknown) },
  SelectDiscoveredLanHost: { serverId: Schema.String },
  CancelDiscoveredLanHost: {},
  SubmitDiscoveredLanCode: { url: Schema.String },
  OpenPreviewRequested: { port: Schema.Number, path: Schema.String },
  PreviewOpened: { port: Schema.Number },
  RemoveHostRequested: { hostId: Schema.String },
  HostRemoved: { hosts: Schema.Array(Schema.Unknown), removedHostId: Schema.String },
  NewSessionRequested: {},
  OpenLiveSession: { hostId: Schema.String, sessionId: Schema.String },
  LiveSessionLoaded: {
    hostId: Schema.String,
    sessionId: Schema.String,
    title: Schema.String,
    hostName: Schema.String,
    status: Schema.Literals(["idle", "running", "waiting_approval", "stopped", "error"]),
    lastSeq: Schema.Number,
    items: Schema.Array(Schema.Unknown),
    approvals: Schema.Array(Schema.Unknown),
    diffs: Schema.Array(Schema.Unknown),
    diffBranch: Schema.optional(Schema.String),
    model: Schema.String,
    availableModels: Schema.Array(Schema.String),
    reasoningEffort: MobileReasoningEffortSchema,
    permissionMode: MobileUiPermissionModeSchema,
    streamId: Schema.String,
    zeratulStatus: Schema.optional(Schema.String),
    turnActivity: Schema.optional(Schema.String)
  },
  OpenCatalogSession: { hostId: Schema.String, catalogId: Schema.String },
  CatalogSessionLoaded: {
    hostId: Schema.String,
    catalogId: Schema.String,
    title: Schema.String,
    subtitle: Schema.String,
    harnessLabel: Schema.String,
    controlMode: Schema.Literals(["observed_active", "handoff_ready"]),
    streamId: Schema.optional(Schema.String),
    items: Schema.Array(Schema.Unknown)
  },
  CatalogControlModePolled: {
    catalogId: Schema.String,
    controlMode: Schema.Literals(["observed_active", "handoff_ready"])
  },
  ContinueCatalogRequested: {
    prompt: Schema.optional(Schema.String),
    mode: Schema.optional(Schema.Literals(["native_resume", "psionic_fork"]))
  },
  SubmitComposerRequested: {},
  PromptQueued: {},
  AbortTurnRequested: {},
  SettleApprovalRequested: {
    hostId: Schema.String,
    sessionId: Schema.String,
    approvalId: Schema.String,
    decision: ApprovalDecisionChoiceSchema,
    cardKind: Schema.optional(ApprovalCardKindSchema)
  },
  ApprovalSettled: {
    approvalId: Schema.String,
    alreadyHandled: Schema.Boolean
  },
  ToggleQuestionOption: {
    approvalId: Schema.String,
    questionIndex: Schema.Number,
    optionValue: Schema.String,
    multiSelect: Schema.Boolean
  },
  SelectQuestionOther: {
    approvalId: Schema.String,
    questionIndex: Schema.Number,
    multiSelect: Schema.Boolean
  },
  OpenDiffDrawerRequested: {
    focusFile: Schema.optional(Schema.String),
    scope: Schema.optional(MobileDiffScopeSchema)
  },
  CloseDiffDrawerRequested: {},
  SelectDiffScopeRequested: {
    scope: MobileDiffScopeSchema
  },
  SessionDiffsLoaded: {
    sessionId: Schema.String,
    branch: Schema.optional(Schema.String),
    diffs: Schema.Array(Schema.Unknown)
  },
  ViewportResized: {
    width: Schema.Number
  },
  SseBatchArrived: { frames: Schema.Array(Schema.Unknown) },
  NetworkChanged: {},
  OutboxUpdated: {},
  ThreadScrolled: {
    scrollTop: Schema.Number,
    scrollHeight: Schema.Number,
    clientHeight: Schema.Number,
    evaluatedFollowingTail: Schema.optional(Schema.Boolean),
    evaluatedAtBottom: Schema.optional(Schema.Boolean),
    evaluatedDistanceFromBottom: Schema.optional(Schema.Number),
    evaluatedScrollDirection: Schema.optional(Schema.Literals(["up", "down", "none"]))
  },
  JumpToLatestRequested: {},
  ExpandComposerRequested: {},
  CollapseComposerRequested: {},
  CloseNewThreadDrawerRequested: {},
  SelectNewThreadHost: { hostId: Schema.String },
  RecentWorkspacesLoaded: {
    hostId: Schema.String,
    defaultCwd: Schema.String,
    workspaces: Schema.Array(Schema.Unknown)
  },
  SelectNewThreadWorkspace: { workspacePath: Schema.String },
  SetNewThreadWorkspaceFilter: { query: Schema.String },
  ToggleNewThreadWorktree: { checked: Schema.Boolean },
  SelectNewThreadModel: { modelId: Schema.String },
  ConfirmNewThreadRequested: {},
  OpenThreadControlsRequested: { panel: Schema.optional(MobileThreadPanelSchema) },
  CloseThreadControlsRequested: {},
  SelectThreadControlsPanel: { panel: MobileThreadPanelSchema },
  OpenModelPickerRequested: {},
  CloseModelPickerRequested: {},
  ToggleFavoriteModel: { modelId: Schema.String },
  ConfigureModelRequested: { modelId: Schema.String },
  ConfigureEffortRequested: { effort: MobileReasoningEffortSchema },
  ConfigurePermissionRequested: { mode: MobileUiPermissionModeSchema },
  SessionConfigUpdated: {
    sessionId: Schema.String,
    model: Schema.String,
    reasoningEffort: MobileReasoningEffortSchema,
    permissionMode: MobileUiPermissionModeSchema,
    staleSessionDetached: Schema.optional(Schema.Boolean)
  },
  BrowseFsDirectoryRequested: { path: Schema.String },
  SessionFsListLoaded: {
    sessionId: Schema.String,
    path: Schema.String,
    entries: Schema.Array(Schema.Unknown)
  },
  ReadFsFileRequested: { path: Schema.String },
  SessionFsReadLoaded: {
    sessionId: Schema.String,
    preview: Schema.Unknown
  },
  CloseFilePreviewRequested: {},
  MentionFileRequested: { path: Schema.String },
  RefreshGitStatusRequested: {},
  SessionGitStatusLoaded: {
    sessionId: Schema.String,
    status: Schema.Unknown
  },
  OpenGitFileDiffRequested: { path: Schema.String },
  RunPtyCommandRequested: {},
  SessionPtyLoaded: {
    sessionId: Schema.String,
    output: Schema.String,
    nextOffset: Schema.Number,
    exitCode: Schema.optional(Schema.Number),
    running: Schema.Boolean
  },
  ComposerInputChanged: {},
  ComposerAutocompleteUpdated: {
    items: Schema.Array(Schema.Unknown),
    workspaceFiles: Schema.optional(Schema.Array(Schema.String)),
    workspaceFilesSessionId: Schema.optional(Schema.String)
  },
  MoveAutocompleteSelection: { delta: Schema.Number },
  ApplyAutocompleteSelection: { index: Schema.Number },
  DismissAutocomplete: {},
  ComposerAutocompleteApplied: { draft: Schema.String },
  FileMentionApplied: { draft: Schema.String },
  SlashCommandCompleted: { notice: Schema.String },
  OpenAttachSheetRequested: {},
  CloseAttachSheetRequested: {},
  PickAttachmentsRequested: { source: Schema.Literals(["library", "camera", "files"]) },
  RequestRecentPhotosAccess: {},
  RecentPhotosLoaded: {
    permission: Schema.Literals(["authorized", "limited", "prompt", "denied"]),
    photos: Schema.Array(Schema.Unknown)
  },
  PickRecentPhotoRequested: { assetId: Schema.String },
  AttachmentsPicked: { items: Schema.Array(Schema.Unknown) },
  RemoveDraftAttachment: { attachmentId: Schema.String },
  DrainPendingSharesRequested: {},
  PendingSharesDrained: {
    count: Schema.Number,
    focusHostId: Schema.optional(Schema.String),
    focusSessionId: Schema.optional(Schema.String),
    deepLinkHostId: Schema.optional(Schema.String),
    deepLinkSessionId: Schema.optional(Schema.String)
  },
  CloudLoginRequested: {},
  CloudLogoutRequested: {},
  CloudAccountUpdated: {
    cloudAccount: Schema.Unknown,
    hosts: Schema.Array(Schema.Unknown),
    liveSessions: Schema.Array(Schema.Unknown),
    catalogSessions: Schema.Array(Schema.Unknown),
    mirroredSessions: Schema.Array(Schema.Unknown),
    cloudSandboxSessions: Schema.Array(Schema.Unknown)
  },
  ToggleCloudAdvanced: { open: Schema.Boolean },
  OpenMirroredSession: {
    originHostId: Schema.String,
    originSessionId: Schema.String
  },
  MirroredSessionLoaded: {
    originHostId: Schema.String,
    originSessionId: Schema.String,
    title: Schema.String,
    hostName: Schema.String,
    cwd: Schema.String,
    model: Schema.String,
    continuedConversationId: Schema.optional(Schema.String),
    items: Schema.Array(Schema.Unknown)
  },
  ContinueInCloudRequested: {
    originHostId: Schema.String,
    originSessionId: Schema.String
  },
  OpenCloudSandbox: {
    conversationId: Schema.String,
    title: Schema.String,
    cwd: Schema.String,
    model: Schema.String,
    seedItems: Schema.optional(Schema.Array(Schema.Unknown))
  },
  CloudSandboxLoaded: {
    conversationId: Schema.String,
    title: Schema.String,
    subtitle: Schema.String,
    cwd: Schema.String,
    model: Schema.String,
    items: Schema.Array(Schema.Unknown)
  },
  OpenVoiceSheetRequested: {},
  CloseVoiceSheetRequested: {},
  ToggleVoiceDuplexRequested: {},
  ToggleVoiceMuteRequested: {},
  VoiceStateSynced: { state: Schema.Unknown },
  ClientMcpQueueUpdated: {},
  ConfirmClientMcpRequested: { callId: Schema.String },
  DenyClientMcpRequested: { callId: Schema.String },
  ClientMcpSettled: {},
  // GH-15060 Inline diff review
  SelectDiffLine: { file: Schema.String, side: Schema.Literals(["old", "new"]), line: Schema.Number, extend: Schema.optional(Schema.Boolean) },
  DiffReviewDraftChanged: { text: Schema.String },
  SaveDiffReviewCommentRequested: {},
  CancelDiffReviewDraftRequested: {},
  EditDiffReviewCommentRequested: { commentId: Schema.String },
  DeleteDiffReviewCommentRequested: { commentId: Schema.String },
  ToggleDiffHideTests: {},
  StepDiffFileJump: { delta: Schema.Number },
  SelectDiffFileJump: { index: Schema.Number },
  LoadEarlierTranscriptRequested: {},
  CopyAssistantMessageRequested: { itemId: Schema.String, text: Schema.String },
  ClearCopiedAssistantBadge: { itemId: Schema.String },
  ReusePromptInComposerRequested: { text: Schema.String },
  SendDiffReviewRequested: {},
  ApprovalGateVerdictResolved: {},
  ZealotWatchdogBadgeUpdated: { label: Schema.NullOr(Schema.String) },
  RequestOfflineDiffSummary: {},
  RequestThreadRecap: {},
  OfflineWorkflowNoticeSettled: { notice: Schema.String },
  // GH-15061 Tool batching & 2-row composer
  ToggleToolBatch: { batchId: Schema.String },
  ComposerDraftUpdated: { value: Schema.String, cursorOffset: Schema.Number },
  ComposerMentionTriggered: {},
  CycleComposerPermissionMode: { nextUi: MobileUiPermissionModeSchema },
  // GH-15062 & GH-15064 Inbox shelves, search, triage & archived bulk actions
  InboxSearchChanged: { query: Schema.String },
  ClearInboxSearch: {},
  ToggleInboxShelf: { shelfId: Schema.String },
  ShowMoreSettled: {},
  ToggleInboxShowArchived: {},
  TriageInboxRow: {
    rowKey: Schema.String,
    action: Schema.Literals(["settle", "snooze", "archive", "restore"]),
    title: Schema.optional(Schema.String)
  },
  UndoTriageRequested: {},
  DismissUndoTriage: {},
  ToggleArchivedSelection: { rowKey: Schema.String },
  SelectAllArchivedRequested: {},
  ClearArchivedSelectionRequested: {},
  BulkUnarchiveRequested: {},
  BulkUnarchiveCompleted: { ids: Schema.Array(Schema.String) },
  // GH-15063 New thread draft
  NewThreadBaseBranchChanged: { branch: Schema.String },
  NewThreadDraftPromptChanged: { prompt: Schema.String },
  // GH-15065 Terminal VT sheet
  OpenTerminalVtSheet: {},
  CloseTerminalVtSheet: {},
  TerminalVtSelectTab: { ptyId: Schema.String },
  TerminalVtNewTab: {},
  TerminalVtTabCreated: {
    ptyId: Schema.String,
    cols: Schema.Number,
    rows: Schema.Number,
    label: Schema.optional(Schema.String)
  },
  TerminalVtCloseTab: { ptyId: Schema.String },
  TerminalVtTabClosed: { ptyId: Schema.String },
  TerminalVtAdjustFont: { delta: Schema.Number },
  TerminalVtSpecialKey: { key: Schema.String },
  TerminalVtSendInput: { text: Schema.String },
  TerminalVtInputResult: { ok: Schema.Boolean, message: Schema.optional(Schema.String) },
  // GH-15066 Git writeback & fuzzy file filter
  GitCommitMessageChanged: { value: Schema.String },
  GitCommitRequested: {},
  GitPushRequested: { confirmDefaultBranch: Schema.Boolean },
  GitPullRequested: {},
  GitCheckoutBranchRequested: { branch: Schema.String },
  GitWritebackSucceeded: {
    action: Schema.Literals(["commit", "push", "pull", "checkout"]),
    branch: Schema.optional(Schema.String),
    notice: Schema.String
  },
  GitWritebackFailed: {
    message: Schema.String,
    confirmDefaultBranch: Schema.optional(Schema.Boolean)
  },
  FilesFuzzyQueryChanged: { query: Schema.String },
  FileJumpLineInputChanged: { value: Schema.String },
  FileJumpToLineRequested: {},
  // GH-15067 Subagents & queued follow-ups
  OpenSubagentDrawer: {},
  CloseSubagentDrawer: {},
  StopSubagentRequested: { taskId: Schema.String },
  // Wave A production UX (OnePicker, ContextRing, CatchUp, Actionable Errors)
  CloseOnePickerRequested: {},
  OnePickerSearchChanged: { query: Schema.String },
  OpenContextDrawerRequested: {},
  CloseContextDrawerRequested: {},
  CompactContextRequested: {},
  OpenCatchUpRequested: {},
  CloseCatchUpRequested: {},
  OpenThreadActionsRequested: {},
  CloseThreadActionsRequested: {},
  CatchUpKeepItem: { rowKey: Schema.String },
  CatchUpArchiveItem: { rowKey: Schema.String, title: Schema.String },
  CatchUpOpenSession: { hostId: Schema.String, sessionId: Schema.String },
  ToggleErrorDetails: { errorId: Schema.String },
  DismissErrorItem: { errorId: Schema.String },
  DismissErrorBanner: {},
  RetryLastTurnRequested: {},
  ArchiveActiveSessionRequested: {},
  SubagentStopCompleted: { taskId: Schema.String, notice: Schema.String },
  ToggleQueuedExpanded: {},
  EditQueuedFollowUp: { clientMessageId: Schema.String },
  SteerQueuedFollowUp: { clientMessageId: Schema.String },
  RemoveQueuedFollowUp: { clientMessageId: Schema.String },
  ReorderQueuedFollowUps: { orderedIds: Schema.Array(Schema.String) },
  // GH-15068 Host health & scheduled tasks
  EvictHostIdleCachesRequested: {},
  ToggleHostHealthAdvanced: { open: Schema.Boolean },
  HostHealthLoaded: {
    hostId: Schema.String,
    resources: Schema.optional(Schema.Unknown),
    scheduledTasks: Schema.optional(Schema.Array(Schema.Unknown))
  },
  ToggleScheduledTask: { taskId: Schema.String },
  RunScheduledTask: { taskId: Schema.String },
  ApproveScheduledTask: { taskId: Schema.String },
  ScheduledTaskActionCompleted: {
    taskId: Schema.String,
    action: Schema.Literals(["toggle", "run", "approve"]),
    task: Schema.optional(Schema.Unknown),
    notice: Schema.String
  },
  // GH-15069 Question collapse, plan save & preview error bar
  ToggleQuestionCollapsed: { approvalId: Schema.String },
  SavePlanMarkdownRequested: { approvalId: Schema.String },
  SendPreviewErrorToChat: { message: Schema.String, stack: Schema.optional(Schema.String) },
  DismissPreviewErrorBar: {},
  OtaCheckRequested: { silent: Schema.Boolean },
  OtaStatusLoaded: {
    status: Schema.optional(Schema.Unknown),
    checkedAtMs: Schema.optional(Schema.Number),
    silent: Schema.Boolean
  },
  OtaApplyRequested: {},
  OtaApplyCompleted: {
    applied: Schema.Boolean,
    status: Schema.optional(Schema.Unknown),
    deferredReason: Schema.optional(Schema.String),
    errorNotice: Schema.optional(Schema.String)
  },
  ToggleDevAutoOtaRequested: {},
  OpenUnpairedGymRequested: {},
  CloseUnpairedGymRequested: {},
  ZealotRefreshStatusRequested: {},
  ZealotSelectSubView: { subView: ZealotSubViewSchema },
  ZealotSelectBackend: { backend: ZealotBackendModeSchema },
  ZealotStatusSynced: { status: Schema.Unknown },
  ZealotProgressArrived: { progress: Schema.Unknown },
  ZealotDownloadRequested: {},
  ZealotLoadRequested: {},
  ZealotUnloadRequested: {},
  ZealotDeleteRequested: {},
  ZealotLeakDrillRequested: {},
  ZealotSelectPlaygroundPreset: { presetId: Schema.String },
  ZealotSelectLayer1Override: { override: ZealotLayer1OverrideSchema },
  ZealotRunProbeRequested: { shuffleNext: Schema.optional(Schema.Boolean) },
  ZealotProbeCompleted: {
    probe: Schema.Unknown,
    candidateOrder: Schema.Array(Schema.String),
    shuffled: Schema.Boolean
  },
  ZealotSelectRedactPreset: { presetId: Schema.String },
  ZealotPasteRedactRequested: {},
  ZealotPastedRedactInput: { content: Schema.String },
  ZealotRunRedactRequested: {},
  ZealotRedactCompleted: { probe: Schema.Unknown, input: Schema.String },
  ZealotRunBenchRequested: {},
  ZealotBenchProgressUpdated: { progress: Schema.Unknown },
  ZealotBenchCompleted: {
    receipt: Schema.Unknown,
    status: Schema.optional(Schema.Unknown),
    leakOnly: Schema.Boolean
  },
  ZealotRunMaxSpeedRequested: {},
  ZealotMaxSpeedCompleted: {
    receipt: Schema.Unknown,
    status: Schema.optional(Schema.Unknown)
  },
  ZeratulSelectMode: { mode: ZeratulTabModeSchema },
  ZeratulSelectPack: { packId: Schema.String },
  ZeratulRunBurstRequested: {},
  ZeratulBurstProgressUpdated: { run: Schema.Unknown },
  ZeratulBurstCompleted: {
    run: Schema.Unknown,
    status: Schema.optional(Schema.Unknown)
  },
  ZeratulApplyGuardsRequested: {},
  ZeratulToggleMicroContextRequested: {},
  ZeratulToggleFileRequested: { fileId: Schema.String },
  ZeratulSelectIssuePreset: { presetId: Schema.String },
  ZeratulSelectHost: { hostId: Schema.String },
  ZeratulSelectModel: { modelId: Schema.String },
  ZeratulDemoRunRequested: {},
  ZeratulDemoProgressUpdated: { run: Schema.Unknown },
  ZeratulDemoCompleted: {
    run: Schema.Unknown,
    status: Schema.optional(Schema.Unknown)
  },
  ZeratulDemoToggleBriefRequested: {},
  ZeratulDemoToggleDiffRequested: {},
  ZealotExportReceiptRequested: {},
  ZealotReceiptExported: { shared: Schema.Boolean },
  ZealotOperationFailed: { message: Schema.String },
  OpenCoalesceOnboardingRequested: {},
  CloseCoalesceOnboardingRequested: {},
  OnboardingSelectedPath: { path: Schema.Literals(["cloud", "pair", "offline"]) },
  OnboardingSelectedTheme: { theme: UiColorThemeId },
  OnboardingToggledCellular: { allow: Schema.Boolean },
  OnboardingToggledAdvanced: { open: Schema.Boolean },
  RemoteQuickstartRequested: { hostId: Schema.String, hostName: Schema.String },
  RemoteQuickstartJobActionRequested: {
    hostId: Schema.String,
    hostName: Schema.String,
    jobId: Schema.String,
    action: Schema.Literals(["pause", "resume"])
  },
  RemoteQuickstartEjectRequested: { hostId: Schema.String, hostName: Schema.String },
  RemoteQuickstartSynced: { view: Schema.Unknown },
  OperationFailed: {
    message: Schema.String,
    restoredDraft: Schema.optional(Schema.String)
  }
})
export type MobileMsg = typeof MobileMsg.Type

let lastObservedPingSeq = 1
export const getLastObservedPingSeq = (): number => lastObservedPingSeq

const scrollTracker = new ScrollIntentTracker()
const threadTailScroller = new ThreadTailAutoScroller(scrollTracker)
const inboxShiftGuard = new ShiftGuard()
const voiceController = new MobileVoiceDuplexController()
const zeratulDictationController = new VoiceDictationController()
export const getZeratulVoiceDictationController = (): VoiceDictationController =>
  zeratulDictationController
export const getZeratulDictationLearner = (): DictationCorrectionLearner =>
  zeratulDictationController.learner
export const getZeratulRemoteAsrRouter = (): VoiceRemoteAsrRouter =>
  zeratulDictationController.remoteRouter
export const getZeratulVoiceCallController = (): ZeratulVoiceCallController =>
  zeratulDictationController.voiceCall
const liveActivityController = new LiveActivityThrottleController()
const clientMcpCoordinator = new MobileClientMcpConsentCoordinator({
  capturePhoto: async () => {
    const res = await invokeMobileBridgeRpc("media.pickAttachments", {
      source: "camera",
      maxItems: 1
    })
    return { attachments: res.attachments ?? [] }
  }
})
export const getMobileClientMcpCoordinator = (): MobileClientMcpConsentCoordinator =>
  clientMcpCoordinator

let cloudAccountSource = new CloudAccountSource()
export const getMobileCloudAccountSource = (): CloudAccountSource => cloudAccountSource
export const setMobileCloudAccountSourceForTest = (next: CloudAccountSource): void => {
  cloudAccountSource = next
}

function isCloudAccountLoggedIn(raw: unknown): boolean {
  return (
    typeof raw === "object" &&
    raw !== null &&
    (raw as { readonly loggedIn?: boolean }).loggedIn === true
  )
}

function mirrorItemsToTranscriptView(
  items: ReadonlyArray<CloudMirrorTranscriptItem>
): ReadonlyArray<TranscriptItemView> {
  return items.map((it) => ({
    id: it.id,
    kind: it.kind,
    text: it.text,
    toolName: it.toolName,
    toolArgs: it.toolArgs,
    toolOutput: it.toolOutput,
    toolStatus: it.toolStatus
  }))
}

function transcriptViewToMirrorItems(
  items: ReadonlyArray<TranscriptItemView>
): ReadonlyArray<CloudMirrorTranscriptItem> {
  return items
    .filter((it) => it.kind !== "thinking" && it.kind !== "system")
    .map((it) => ({
      id: it.id,
      kind: it.kind === "thinking" || it.kind === "system" ? "assistant" : it.kind,
      text: it.text,
      ...(it.toolName ? { toolName: it.toolName } : {}),
      ...(it.toolArgs ? { toolArgs: it.toolArgs } : {}),
      ...(it.toolOutput ? { toolOutput: it.toolOutput } : {}),
      ...(it.toolStatus ? { toolStatus: it.toolStatus } : {})
    }))
}

export const MAX_ATTACHMENT_BADGE_CACHE_ENTRIES = 32

const sessionAttachmentBadges = new Map<string, Array<TranscriptAttachmentBadge>>()
const deliveredAttachmentsByMessageId = new Map<string, ReadonlyArray<TranscriptAttachmentBadge>>()
const deliveredAttachmentsByPromptKey = new Map<string, ReadonlyArray<TranscriptAttachmentBadge>>()
let notifyUiFromOutbox: (() => void) | undefined
let notifyZealotBenchProgress: ((progress: ZealotBenchProgress) => void) | undefined
let notifyZeratulBurstProgress: ((run: ZeratulBurstRun) => void) | undefined
let notifyZeratulDemoProgress: ((run: ZeratulDemoRun) => void) | undefined

function stripBulkyDataUrlWhenTicketed(
  badge: TranscriptAttachmentBadge
): TranscriptAttachmentBadge {
  if (badge.previewUrl && badge.previewUrl.length > 0 && badge.dataUrl !== undefined) {
    const { dataUrl: _dropped, ...compact } = badge
    return compact
  }
  return badge
}

function setBoundedMapEntry<K, V>(
  map: Map<K, V>,
  key: K,
  value: V,
  maxEntries: number = MAX_ATTACHMENT_BADGE_CACHE_ENTRIES
): void {
  if (map.has(key)) {
    map.delete(key)
  }
  map.set(key, value)
  while (map.size > maxEntries) {
    const oldest = map.keys().next()
    if (oldest.done) break
    map.delete(oldest.value)
  }
}

function recordSessionAttachmentBadges(
  sessionId: string,
  badges: ReadonlyArray<TranscriptAttachmentBadge>
): void {
  if (!sessionId || badges.length === 0) return
  const existing = sessionAttachmentBadges.get(sessionId) ?? []
  const byId = new Map<string, TranscriptAttachmentBadge>()
  for (const b of existing) byId.set(b.id, stripBulkyDataUrlWhenTicketed(b))
  for (const b of badges) byId.set(b.id, stripBulkyDataUrlWhenTicketed(b))
  const merged = [...byId.values()].slice(-MAX_ATTACHMENT_BADGE_CACHE_ENTRIES)
  setBoundedMapEntry(sessionAttachmentBadges, sessionId, merged)
}

export function recordDeliveredAttachmentBadges(options: {
  readonly sessionId: string
  readonly clientMessageId: string
  readonly effectivePrompt: string
  readonly badges: ReadonlyArray<TranscriptAttachmentBadge>
}): void {
  const sanitized = options.badges.map(stripBulkyDataUrlWhenTicketed)
  if (sanitized.length === 0) return
  setBoundedMapEntry(deliveredAttachmentsByMessageId, options.clientMessageId, sanitized)
  setBoundedMapEntry(
    deliveredAttachmentsByPromptKey,
    `${options.sessionId}::${options.effectivePrompt}`,
    sanitized
  )
  recordSessionAttachmentBadges(options.sessionId, sanitized)
}

export function getAttachmentBadgeCacheSnapshotForTest(): {
  readonly sessionCount: number
  readonly messageCount: number
  readonly promptKeyCount: number
  readonly messageBadges: ReadonlyArray<ReadonlyArray<TranscriptAttachmentBadge>>
} {
  return {
    sessionCount: sessionAttachmentBadges.size,
    messageCount: deliveredAttachmentsByMessageId.size,
    promptKeyCount: deliveredAttachmentsByPromptKey.size,
    messageBadges: [...deliveredAttachmentsByMessageId.values()]
  }
}

export function clearAttachmentBadgeCachesForTest(): void {
  sessionAttachmentBadges.clear()
  deliveredAttachmentsByMessageId.clear()
  deliveredAttachmentsByPromptKey.clear()
}

export const getMobileOutboxQueue = (): PromptOutboxQueue => outboxQueue

const approvalZealotVerdictCache = new Map<string, "allow" | "prompt" | "block">()
const approvalZealotScoringIds = new Set<string>()

export function resolveCachedApprovalGateSummary(
  appr: {
    readonly approvalID: string
    readonly toolName: string
    readonly summary: string
    readonly rawArgs: string
  },
  onResolved?: ((verdict: "allow" | "prompt" | "block") => void) | undefined
) {
  const combinedInput = `${appr.toolName}\n${appr.summary}\n${appr.rawArgs}`
  const cachedZealot = approvalZealotVerdictCache.get(appr.approvalID) ?? "allow"
  if (!approvalZealotVerdictCache.has(appr.approvalID) && !approvalZealotScoringIds.has(appr.approvalID)) {
    approvalZealotScoringIds.add(appr.approvalID)
    void scoreApprovalCardWithZealotGate({ commandOrDiff: combinedInput })
      .then((res) => {
        if (approvalZealotVerdictCache.size >= 256) {
          const oldest = approvalZealotVerdictCache.keys().next().value
          if (oldest !== undefined) approvalZealotVerdictCache.delete(oldest)
        }
        approvalZealotVerdictCache.set(appr.approvalID, res.zealotVerdict)
        onResolved?.(res.zealotVerdict)
        if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
          window.dispatchEvent(
            new CustomEvent("oa:zealot-approval-gate-updated", {
              detail: { approvalID: appr.approvalID, verdict: res.zealotVerdict }
            })
          )
        }
      })
      .finally(() => {
        approvalZealotScoringIds.delete(appr.approvalID)
      })
  }
  return evaluateIncomingApprovalGateBadge(combinedInput, cachedZealot)
}

export async function resolveOfflineSessionIntentRoute(
  query: string,
  hosts: ReadonlyArray<PairedHostSummary>
) {
  const candidates =
    hosts.length > 0
      ? hosts.map((h) => ({
          id: h.hostId,
          label: h.displayName,
          keywords: [h.platform, h.authority]
        }))
      : [
          { id: "local-edge", label: "Offline Edge Review", keywords: ["diff", "review", "summary"] },
          { id: "outbox-queue", label: "Queued Outbox", keywords: ["send", "prompt", "later"] }
        ]
  return routeOfflineIntentWithZealotSelect({ query, candidates })
}

export async function evaluateLiveTurnWatchdog(recentSteps: ReadonlyArray<string>) {
  return scoreSessionTrajectoryWithZealotWatchdog({ recentSteps })
}

export async function generateMobileThreadRecap(transcriptSummary: string) {
  return summarizeThreadWithAppleFm({
    op: "generate",
    kind: "thread_recap",
    prompt: transcriptSummary,
    maxTokens: 96
  })
}

export async function summarizeMobileDiffOffline(diffText: string) {
  return summarizeDiffWithOfflineEdgeDecoder({ diffText })
}

async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  if (typeof globalThis.crypto?.subtle?.digest === "function") {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const digest = await globalThis.crypto.subtle.digest("SHA-256", copy)
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")
  }
  let h1 = 0x811c9dc5 >>> 0
  for (let i = 0; i < bytes.length; i++) {
    h1 = Math.imul(h1 ^ bytes[i]!, 0x01000193) >>> 0
  }
  return h1.toString(16).padStart(8, "0").repeat(8)
}

function validateCoaxsceneBytes(bytes: Uint8Array): string | null {
  if (bytes.byteLength < 8) return "Truncated .coaxscene asset"
  if (
    (bytes[0] === 0x00 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d) ||
    (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46)
  ) {
    return "Executable binary magic forbidden in .coaxscene"
  }
  if (
    (bytes[0] === 0x43 && bytes[1] === 0x53 && bytes[2] === 0x43 && bytes[3] === 0x4e) ||
    (bytes[0] === 0x43 && bytes[1] === 0x58 && bytes[2] === 0x53 && bytes[3] === 0x43)
  ) {
    return null
  }
  try {
    const txt = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim()
    const parsed = JSON.parse(txt) as unknown
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return "Invalid .coaxscene JSON root"
    }
    return null
  } catch {
    return "Malformed .coaxscene payload"
  }
}

function validateWgslWhenNoWebGpu(code: string): string | null {
  const trimmed = code.trim()
  if (trimmed.length === 0) return "Empty WGSL shader"
  if (!/@(?:vertex|fragment|compute)\b/.test(trimmed) || !/\bfn\s+[A-Za-z_][A-Za-z0-9_]*\s*\(/.test(trimmed)) {
    return "WGSL missing valid @vertex/@fragment/@compute entry point declaration"
  }
  let parens = 0
  let braces = 0
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]
    if (ch === "(") parens++
    else if (ch === ")") {
      parens--
      if (parens < 0) return "WGSL unbalanced ')'"
    } else if (ch === "{") braces++
    else if (ch === "}") {
      braces--
      if (braces < 0) return "WGSL unbalanced '}'"
    }
  }
  if (parens !== 0 || braces !== 0) {
    return "WGSL unbalanced delimiters"
  }
  return null
}

export async function probeStagedOtaShaderAndSceneAssets(
  otaStatus: { readonly bootSlot?: string | undefined } | undefined
): Promise<{
  readonly checked: boolean
  readonly ok: boolean
  readonly shaderSha256?: string | undefined
  readonly errorMessage?: string | undefined
}> {
  if (!otaStatus || otaStatus.bootSlot !== "staged_ota" || typeof globalThis.fetch !== "function") {
    return { checked: false, ok: true }
  }
  const t0 = Date.now()
  let manifestFiles: Record<string, { readonly sha256?: string }> | undefined
  try {
    const mRes = await globalThis.fetch("./manifest.json", { cache: "no-store" })
    if (mRes.ok) {
      const mJson = (await mRes.json()) as {
        readonly files?: Record<string, { readonly sha256?: string }>
      }
      if (mJson && typeof mJson.files === "object" && mJson.files !== null) {
        manifestFiles = mJson.files
      }
    }
  } catch {
    return { checked: false, ok: true }
  }
  if (!manifestFiles) return { checked: false, ok: true }

  const assetPaths = Object.keys(manifestFiles)
    .filter((p) => p.endsWith(".wgsl") || p.endsWith(".coaxscene"))
    .sort()
  if (assetPaths.length === 0) {
    return { checked: false, ok: true }
  }

  type MinimalWebGpuDevice = {
    createShaderModule: (desc: { label?: string; code: string }) => {
      getCompilationInfo?: () => Promise<{
        readonly messages: ReadonlyArray<{ readonly type: string; readonly message: string }>
      }>
    }
  }
  let gpuDevice: MinimalWebGpuDevice | null = null
  const navGpu = (
    globalThis.navigator as {
      readonly gpu?: {
        requestAdapter?: () => Promise<{ requestDevice?: () => Promise<MinimalWebGpuDevice> } | null>
      }
    }
  )?.gpu
  if (navGpu && typeof navGpu.requestAdapter === "function") {
    try {
      const adapter = await navGpu.requestAdapter()
      if (adapter && typeof adapter.requestDevice === "function") {
        gpuDevice = await adapter.requestDevice()
      }
    } catch {
      gpuDevice = null
    }
  }

  let lastVerifiedSha: string | undefined
  for (const relPath of assetPaths) {
    const declaredSha = manifestFiles[relPath]?.sha256
    let bytes: Uint8Array
    try {
      const aRes = await globalThis.fetch(`./${relPath.replace(/^\/+/, "")}`, { cache: "no-store" })
      if (!aRes.ok) {
        const errMsg = `HTTP ${aRes.status} loading staged asset ${relPath}`
        await invokeMobileBridgeRpc("boot.markInteractive", {
          wgslCompileOk: false,
          ...(declaredSha ? { shaderSha256: declaredSha } : {}),
          shaderError: errMsg,
          elapsedMs: Math.max(1, Date.now() - t0)
        }).catch(() => undefined)
        return { checked: true, ok: false, shaderSha256: declaredSha, errorMessage: errMsg }
      }
      bytes = new Uint8Array(await aRes.arrayBuffer())
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : `Failed fetching ${relPath}`
      await invokeMobileBridgeRpc("boot.markInteractive", {
        wgslCompileOk: false,
        ...(declaredSha ? { shaderSha256: declaredSha } : {}),
        shaderError: errMsg,
        elapsedMs: Math.max(1, Date.now() - t0)
      }).catch(() => undefined)
      return { checked: true, ok: false, shaderSha256: declaredSha, errorMessage: errMsg }
    }

    const computedSha = await sha256HexBytes(bytes)
    const effectiveSha = declaredSha && declaredSha.length === 64 ? declaredSha : computedSha
    lastVerifiedSha = effectiveSha

    if (relPath.endsWith(".coaxscene")) {
      const sceneErr = validateCoaxsceneBytes(bytes)
      if (sceneErr) {
        await invokeMobileBridgeRpc("boot.markInteractive", {
          wgslCompileOk: false,
          shaderSha256: effectiveSha,
          shaderError: sceneErr,
          elapsedMs: Math.max(1, Date.now() - t0)
        }).catch(() => undefined)
        return { checked: true, ok: false, shaderSha256: effectiveSha, errorMessage: sceneErr }
      }
      continue
    }

    const wgslCode = new TextDecoder("utf-8", { fatal: false }).decode(bytes)
    let compileError: string | null = null
    if (gpuDevice) {
      try {
        const mod = gpuDevice.createShaderModule({ label: relPath, code: wgslCode })
        if (typeof mod.getCompilationInfo === "function") {
          const info = await mod.getCompilationInfo()
          const firstErr = info.messages.find((m) => m.type === "error")
          if (firstErr) {
            compileError = firstErr.message || `WGSL compilation error in ${relPath}`
          }
        }
      } catch (err) {
        compileError = err instanceof Error ? err.message : `WGSL createShaderModule threw in ${relPath}`
      }
    } else {
      compileError = validateWgslWhenNoWebGpu(wgslCode)
    }

    if (compileError) {
      await invokeMobileBridgeRpc("boot.markInteractive", {
        wgslCompileOk: false,
        shaderSha256: effectiveSha,
        shaderError: compileError,
        elapsedMs: Math.max(1, Date.now() - t0)
      }).catch(() => undefined)
      return { checked: true, ok: false, shaderSha256: effectiveSha, errorMessage: compileError }
    }
  }

  await invokeMobileBridgeRpc("boot.markInteractive", {
    wgslCompileOk: true,
    ...(lastVerifiedSha ? { shaderSha256: lastVerifiedSha } : {}),
    elapsedMs: Math.max(1, Date.now() - t0)
  }).catch(() => undefined)
  return { checked: true, ok: true, shaderSha256: lastVerifiedSha }
}

function readLiveComposerDraft(fallbackDraft: string | undefined): string {
  if (typeof document !== "undefined") {
    const ta = document.getElementById("pm-composer-input") as HTMLTextAreaElement | null
    if (ta && typeof ta.value === "string") {
      return ta.value
    }
  }
  return fallbackDraft ?? ""
}

function writeLiveComposerDraft(nextValue: string, focusTextarea: boolean = false): void {
  if (typeof document === "undefined") return
  const ta = document.getElementById("pm-composer-input") as HTMLTextAreaElement | null
  if (!ta) return
  ta.value = nextValue
  if (ta.style) {
    ta.style.height = `${computeComposerTextareaHeightPx(nextValue)}px`
  }
  if (focusTextarea && typeof ta.focus === "function") {
    ta.focus()
    try {
      ta.setSelectionRange?.(nextValue.length, nextValue.length)
    } catch {
      // Ignore synthetic environments without selection range support
    }
  }
}

const postSessionWithCloudPq4aFallback = async <
  T extends { id?: string; error?: string; message?: string }
>(
  hostId: string,
  body: Record<string, unknown>,
  requestedModel: string | undefined,
  timeoutMs: number
) => {
  const first = await requestHostJson<T>(hostId, "POST", "/api/session", {
    body,
    timeoutMs
  })
  if (first.status >= 200 && first.status < 300) {
    return { res: first, fellBackToCloudPq4a: false }
  }
  const detail =
    (typeof first.data?.message === "string" && first.data.message.trim()) ||
    (typeof first.data?.error === "string" && first.data.error.trim()) ||
    first.rawBody
  if (!shouldFallbackLocalToCloudPq4a(requestedModel, first.status, detail)) {
    return { res: first, fellBackToCloudPq4a: false }
  }
  const fallbackRes = await requestHostJson<T>(hostId, "POST", "/api/session", {
    body: buildCloudPq4aFallbackBody(body, requestedModel),
    timeoutMs: 15_000
  }).catch(() => undefined)
  if (fallbackRes && fallbackRes.status >= 200 && fallbackRes.status < 300) {
    return { res: fallbackRes, fellBackToCloudPq4a: true }
  }
  return { res: first, fellBackToCloudPq4a: false }
}

const outboxQueue = new PromptOutboxQueue(
  async (item) => {
    let activeItemModel = item.model
    if (item.isNewSession && !item.sessionEnsured) {
      const { res: createRes, fellBackToCloudPq4a } = await postSessionWithCloudPq4aFallback<{
        id?: string
        message?: string
      }>(
        item.hostId,
        {
          sessionID: item.sessionId,
          title: item.sessionTitle ?? (item.prompt.slice(0, 48) || "Shared item"),
          ...(activeItemModel ? { model: activeItemModel } : {}),
          ...(item.permissionMode ? { permissionMode: item.permissionMode } : {}),
          ...(item.reasoningEffort ? { reasoningEffort: item.reasoningEffort } : {})
        },
        activeItemModel,
        8_000
      )
      if (fellBackToCloudPq4a) {
        activeItemModel = OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID
      }
      const alreadyExists =
        createRes.status === 409 ||
        (createRes.status === 400 &&
          (createRes.rawBody.includes("already exists") ||
            String(createRes.data?.message ?? "").includes("already exists")))
      if ((createRes.status >= 200 && createRes.status < 300) || alreadyExists) {
        item.sessionEnsured = true
      } else {
        return false
      }
    }

    for (const att of item.attachments) {
      if (item.uploadedById[att.id]) continue
      const upRes = await requestHostJson<{
        ok?: boolean
        attachment?: Record<string, unknown>
        previewUrl?: string
      }>(
        item.hostId,
        "POST",
        `/api/session/${encodeURIComponent(item.sessionId)}/upload`,
        {
          body: {
            fileName: att.fileName,
            mediaType: att.mediaType,
            base64Data: att.base64Data,
            ...(typeof att.width === "number" ? { width: att.width } : {}),
            ...(typeof att.height === "number" ? { height: att.height } : {})
          },
          timeoutMs: 25_000
        }
      )
      const rawAtt =
        upRes.data && typeof upRes.data.attachment === "object" && upRes.data.attachment !== null
          ? upRes.data.attachment
          : undefined
      if (upRes.status !== 200 || !rawAtt || typeof upRes.data?.previewUrl !== "string") {
        return false
      }
      const rawImage =
        typeof rawAtt["image"] === "object" && rawAtt["image"] !== null
          ? (rawAtt["image"] as UploadedOutboxAttachment["image"])
          : undefined
      item.uploadedById[att.id] = {
        kind: rawAtt["kind"] === "image" ? "image" : "file",
        sha256: String(rawAtt["sha256"] ?? att.id),
        fileName: String(rawAtt["fileName"] ?? att.fileName),
        mediaType: String(rawAtt["mediaType"] ?? att.mediaType),
        byteLength:
          typeof rawAtt["byteLength"] === "number" ? rawAtt["byteLength"] : att.byteLength,
        storedPath: String(rawAtt["storedPath"] ?? ""),
        previewUrl: upRes.data.previewUrl,
        ...(rawImage ? { image: rawImage } : {})
      }
    }

    const uploadedList = item.attachments
      .map((att) => item.uploadedById[att.id])
      .filter((u): u is UploadedOutboxAttachment => u !== undefined)

    const images = uploadedList
      .map((u) => u.image)
      .filter((img): img is NonNullable<UploadedOutboxAttachment["image"]> => img !== undefined)

    const fileNotes = uploadedList
      .filter((u) => u.kind === "file" && u.storedPath.length > 0)
      .map((u) => `[Attached file: ${u.fileName} (${u.mediaType}) at ${u.storedPath}]`)

    const basePrompt =
      item.prompt.trim().length > 0
        ? item.prompt
        : images.length > 0
          ? "Inspect attached image."
          : uploadedList.length > 0
            ? "Inspect attached file."
            : item.prompt
    const effectivePrompt =
      fileNotes.length > 0 ? `${basePrompt}\n\n${fileNotes.join("\n")}` : basePrompt

    if (uploadedList.length > 0) {
      const preBadges: Array<TranscriptAttachmentBadge> = item.attachments
        .map((att): TranscriptAttachmentBadge | undefined => {
          const up = item.uploadedById[att.id]
          if (!up) return undefined
          return {
            id: up.sha256,
            kind: up.kind,
            fileName: up.fileName,
            mediaType: up.mediaType,
            previewUrl: up.previewUrl,
            ...(att.mediaType.startsWith("image/") && !up.previewUrl
              ? { dataUrl: `data:${att.mediaType};base64,${att.base64Data}` }
              : {})
          }
        })
        .filter((b): b is TranscriptAttachmentBadge => b !== undefined)
      recordDeliveredAttachmentBadges({
        sessionId: item.sessionId,
        clientMessageId: item.clientMessageId,
        effectivePrompt,
        badges: preBadges
      })
    }

    const redactedOutbound = await scrubWithZealotRedact(effectivePrompt)
    const scrubbedEffectivePrompt = redactedOutbound.scrubbedText

    const postPrompt = () =>
      requestHostJson<{ accepted?: boolean }>(
        item.hostId,
        "POST",
        `/api/session/${encodeURIComponent(item.sessionId)}/prompt`,
        {
          body: {
            prompt: scrubbedEffectivePrompt,
            clientMessageId: item.clientMessageId,
            ...(item.permissionMode ? { permissionMode: item.permissionMode } : {}),
            ...(images.length > 0 ? { images } : {}),
            metadata: {
              clientMessageId: item.clientMessageId,
              source: "psionic-mobile",
              ...(activeItemModel ? { model: activeItemModel } : {}),
              ...(item.permissionMode ? { permissionMode: item.permissionMode } : {})
            }
          },
          timeoutMs: 12_000
        }
      )

    let res = await postPrompt()
    if (res.status === 404 || res.status === 410) {
      // Session vanished on the daemon (e.g. deleted or daemon restarted) — auto-recreate once
      // with the armed model/settings and deliver the prompt instead of silently dropping it.
      const recreated = await postSessionWithCloudPq4aFallback<{ id?: string }>(
        item.hostId,
        {
          sessionID: item.sessionId,
          title: item.sessionTitle ?? (item.prompt.slice(0, 48) || "Mobile thread"),
          ...(activeItemModel ? { model: activeItemModel } : {}),
          ...(item.permissionMode ? { permissionMode: item.permissionMode } : {}),
          ...(item.reasoningEffort ? { reasoningEffort: item.reasoningEffort } : {})
        },
        activeItemModel,
        isLocalOrZeratulModel(activeItemModel) ? 60_000 : 12_000
      ).catch(() => ({
        res: { status: 0, data: undefined, rawBody: "" },
        fellBackToCloudPq4a: false
      }))
      const recreateRes = recreated.res
      if (recreated.fellBackToCloudPq4a) {
        activeItemModel = OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID
      }
      if (recreateRes.status >= 200 && recreateRes.status < 300) {
        item.sessionEnsured = true
        res = await postPrompt()
      }
      if (res.status === 404 || res.status === 410) {
        return true
      }
    }
    return res.status >= 200 && res.status < 300
  },
  () => {
    notifyUiFromOutbox?.()
  },
  () => {
    notifyUiFromOutbox?.()
  }
)

function formatHarnessLabel(harness: string): string {
  switch (harness) {
    case "claude-code":
      return "Claude Code"
    case "codex":
      return "Codex"
    case "cursor":
      return "Cursor"
    case "gemini-cli":
      return "Gemini CLI"
    case "antigravity":
      return "Antigravity"
    case "opencode":
      return "OpenCode"
    case "hermes":
      return "Hermes"
    default:
      return "Psionic"
  }
}

function formatRouteKind(kind: string | undefined): string {
  switch (kind) {
    case "lan":
      return "LAN"
    case "tailscale":
      return "Tailscale"
    case "blind_tunnel":
      return "Tunnel"
    case "custom":
      return "Custom"
    default:
      return "Offline"
  }
}

function formatHostRouteSummary(host: PairedHostSummary): string {
  if (host.reachability === "offline") return "Offline"
  if (host.reachability === "auth_expired") return "Token expired"
  const route = formatRouteKind(host.activeRouteKind)
  return typeof host.rttMs === "number" ? `${route} ${host.rttMs}ms` : route
}

function parseSseEntriesFromBody(rawSse: string): ReadonlyArray<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  for (const block of rawSse.split("\n\n")) {
    const dataLines: Array<string> = []
    for (const rawLine of block.split("\n")) {
      const line = rawLine.replace(/\r$/, "")
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).replace(/^ /, ""))
      }
    }
    if (dataLines.length > 0) {
      try {
        const parsed = JSON.parse(dataLines.join("\n")) as Record<string, unknown>
        out.push(parsed)
      } catch {
        // skip malformed line
      }
    }
  }
  return out
}

export function foldLogEntriesIntoTranscript(
  existingItems: ReadonlyArray<TranscriptItemView>,
  existingApprovals: ReadonlyArray<LiveApprovalView>,
  existingLastSeq: number,
  entries: ReadonlyArray<Record<string, unknown>>,
  sessionId?: string
): {
  readonly items: ReadonlyArray<TranscriptItemView>
  readonly approvals: ReadonlyArray<LiveApprovalView>
  readonly lastSeq: number
  readonly latestStatus?: "idle" | "running" | "waiting_approval" | "stopped" | "error" | undefined
  readonly latestZeratulStatus?: string | undefined
  readonly latestTurnActivity?: string | undefined
} {
  const items: Array<TranscriptItemView> = [...existingItems]
  const approvalMap = new Map<string, LiveApprovalView>()
  for (const a of existingApprovals) approvalMap.set(a.approvalID, a)

  let lastSeq = existingLastSeq
  let latestStatus: "idle" | "running" | "waiting_approval" | "stopped" | "error" | undefined
  let latestZeratulStatus: string | undefined
  let latestTurnActivity: string | undefined

  const findActiveAssistantIndex = (turnKey: string, turnNum: string): number => {
    const idByKey = `asst_${turnKey}`
    const exactIdx = items.findIndex((it) => it.id === idByKey)
    if (exactIdx >= 0) return exactIdx
    if (turnNum && turnNum !== turnKey) {
      const idByNum = `asst_${turnNum}`
      const numIdx = items.findIndex((it) => it.id === idByNum)
      if (numIdx >= 0) return numIdx
    }
    // Delta events omit turnId while Done events include turnId: match the active streaming
    // assistant bubble after the most recent user message so Done never duplicates Delta.
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const cur = items[i]!
      if (cur.kind === "user") break
      if (cur.kind === "assistant" && cur.streaming === true) {
        return i
      }
    }
    return -1
  }

  const upsertAssistantTurn = (
    turnKey: string,
    turnNum: string,
    appendDelta: string,
    fullText?: string,
    streaming?: boolean
  ): void => {
    const canonicalKey = turnNum && turnNum !== "0" ? turnNum : turnKey
    const id = `asst_${canonicalKey}`
    const idx = findActiveAssistantIndex(turnKey, canonicalKey)
    if (idx >= 0) {
      const cur = items[idx]!
      items[idx] = {
        ...cur,
        text: fullText !== undefined && fullText.length > 0 ? fullText : `${cur.text}${appendDelta}`,
        streaming: streaming ?? cur.streaming
      }
    } else {
      const text = fullText ?? appendDelta
      if (text.length > 0) {
        // Also guard against a duplicate Done whose exact text already settled as the latest assistant item
        if (fullText !== undefined && streaming === false) {
          for (let i = items.length - 1; i >= 0; i -= 1) {
            const cur = items[i]!
            if (cur.kind === "user") break
            if (cur.kind === "assistant" && cur.text.trim() === text.trim()) {
              items[i] = { ...cur, streaming: false }
              return
            }
          }
        }
        items.push({ id, kind: "assistant", text, streaming })
      }
    }
  }

  const settleStreamingTurns = (): void => {
    for (let idx = 0; idx < items.length; idx += 1) {
      const cur = items[idx]!
      if (cur.kind === "assistant" && cur.streaming) {
        items[idx] = { ...cur, streaming: false }
      }
    }
  }

  const upsertToolBlock = (
    toolCallId: string,
    patch: Partial<TranscriptItemView> & { readonly toolName: string }
  ): void => {
    const id = `tool_${toolCallId}`
    const idx = items.findIndex((it) => it.id === id)
    if (idx >= 0) {
      const cur = items[idx]!
      const nextStatus = patch.toolStatus ?? cur.toolStatus
      const resolvedStartedAtMs = cur.startedAtMs ?? patch.startedAtMs
      const computedDur =
        patch.durationMs ??
        cur.durationMs ??
        (nextStatus !== "running" && resolvedStartedAtMs !== undefined
          ? Math.max(0, Date.now() - resolvedStartedAtMs)
          : undefined)
      items[idx] = {
        ...cur,
        text: patch.text ?? cur.text,
        toolName: patch.toolName,
        toolArgs: patch.toolArgs ?? cur.toolArgs,
        toolOutput: patch.toolOutput ?? cur.toolOutput,
        toolStatus: nextStatus,
        startedAtMs: resolvedStartedAtMs,
        durationMs: computedDur,
        fileDiff: patch.fileDiff ?? cur.fileDiff,
        attachments: patch.attachments ?? cur.attachments
      }
    } else {
      items.push({
        id,
        kind: "tool",
        text: patch.text ?? patch.toolName,
        toolName: patch.toolName,
        toolArgs: patch.toolArgs,
        toolOutput: patch.toolOutput,
        toolStatus: patch.toolStatus ?? "running",
        startedAtMs: patch.startedAtMs,
        durationMs: patch.durationMs,
        fileDiff: patch.fileDiff,
        attachments: patch.attachments
      })
    }
  }

  const resolveEventTimestampMs = (
    entryObj: Record<string, unknown>,
    innerObj?: Record<string, unknown>
  ): number => {
    const candidates = [
      innerObj?.["startedAtMs"],
      innerObj?.["timestampMs"],
      entryObj["timestampMs"],
      entryObj["createdAtMs"]
    ]
    for (const c of candidates) {
      if (typeof c === "number" && Number.isFinite(c) && c > 0) return c
    }
    const isoCandidates = [innerObj?.["timestamp"], entryObj["timestamp"], entryObj["createdAt"]]
    for (const iso of isoCandidates) {
      if (typeof iso === "string" && iso.trim().length > 0) {
        const parsed = Date.parse(iso)
        if (Number.isFinite(parsed) && parsed > 0) return parsed
      }
    }
    return Date.now()
  }

  const pushCompactionDivider = (
    idSuffix: string,
    rawLabel: string,
    detail?: string,
    createdAtMs?: number
  ): void => {
    const cleanLabel = rawLabel.trim() || "Context compacted"
    const cleanDetail = detail && detail.trim().length > 0 && detail.trim() !== cleanLabel
      ? detail.trim()
      : undefined
    items.push({
      id: `sys_${idSuffix}`,
      kind: "system",
      systemKind: "compaction",
      text: cleanLabel,
      ...(cleanDetail ? { detailText: cleanDetail } : {}),
      ...(createdAtMs !== undefined ? { createdAtMs } : {})
    })
  }

  for (const entry of entries) {
    const seq = typeof entry["seq"] === "number" ? entry["seq"] : 0
    if (seq > 0 && seq <= lastSeq) continue
    if (seq > lastSeq) lastSeq = seq

    const type = typeof entry["type"] === "string" ? entry["type"] : ""
    const turnNum = typeof entry["turnNumber"] === "number" ? String(entry["turnNumber"]) : "0"

    if (type === "turn_start") {
      latestStatus = "running"
      latestTurnActivity = "Thinking…"
      settleStreamingTurns()
      const prompt = typeof entry["prompt"] === "string" ? entry["prompt"] : ""
      if (prompt.length > 0) {
        const metaObj =
          typeof entry["metadata"] === "object" && entry["metadata"] !== null
            ? (entry["metadata"] as Record<string, unknown>)
            : undefined
        const msgId =
          typeof entry["clientMessageId"] === "string"
            ? entry["clientMessageId"]
            : typeof metaObj?.["clientMessageId"] === "string"
              ? metaObj["clientMessageId"]
              : undefined
        const matchedBadges =
          (msgId ? deliveredAttachmentsByMessageId.get(msgId) : undefined) ??
          (sessionId ? deliveredAttachmentsByPromptKey.get(`${sessionId}::${prompt}`) : undefined)
        items.push({
          id: `user_${seq || Date.now()}`,
          kind: "user",
          text: prompt,
          ...(matchedBadges && matchedBadges.length > 0 ? { attachments: matchedBadges } : {})
        })
      }
    } else if (type === "turn_event") {
      const ev =
        typeof entry["event"] === "object" && entry["event"] !== null
          ? (entry["event"] as Record<string, unknown>)
          : undefined
      if (!ev) continue
      const tag = typeof ev["_tag"] === "string" ? ev["_tag"] : ""
      const turnKey = typeof ev["turnId"] === "string" ? ev["turnId"] : turnNum
      if (tag === "Delta") {
        latestStatus = "running"
        latestTurnActivity = "Streaming reply…"
        const delta = typeof ev["text"] === "string" ? ev["text"] : ""
        if (delta) upsertAssistantTurn(turnKey, turnNum, delta, undefined, true)
      } else if (tag === "ReasoningDelta") {
        latestStatus = "running"
        latestTurnActivity = latestZeratulStatus
          ? `Thinking · ${latestZeratulStatus}`
          : "Thinking…"
      } else if (tag === "Done") {
        latestTurnActivity = ""
        const text = typeof ev["text"] === "string" ? ev["text"] : ""
        if (text) {
          upsertAssistantTurn(turnKey, turnNum, "", text, false)
        } else {
          settleStreamingTurns()
        }
      } else if (tag === "ToolCallStart") {
        const callId = typeof ev["id"] === "string" ? ev["id"] : `c_${seq}`
        const name = typeof ev["name"] === "string" ? ev["name"] : "tool"
        latestStatus = "running"
        latestTurnActivity = `Running ${name}…`
        const summary =
          typeof ev["summary"] === "string" && ev["summary"].trim().length > 0
            ? ev["summary"]
            : typeof ev["preview"] === "string" && ev["preview"].trim().length > 0
              ? ev["preview"]
              : ""
        const rawArgs = typeof ev["rawArgs"] === "string" ? ev["rawArgs"] : undefined
        upsertToolBlock(callId, {
          toolName: name,
          text: summary,
          toolArgs: rawArgs,
          toolStatus: "running",
          startedAtMs: resolveEventTimestampMs(entry, ev),
          fileDiff: rawArgs ? previewApprovalFileDiff(name, rawArgs) : undefined
        })
      } else if (tag === "Compaction" || tag === "ContextCompacted" || tag === "SystemNotice") {
        const summaryText =
          typeof ev["summary"] === "string"
            ? ev["summary"]
            : typeof ev["text"] === "string"
              ? ev["text"]
              : typeof ev["message"] === "string"
                ? ev["message"]
                : "Context compacted"
        const beforeTok = typeof ev["beforeTokens"] === "number" ? ev["beforeTokens"] : undefined
        const afterTok = typeof ev["afterTokens"] === "number" ? ev["afterTokens"] : undefined
        const label =
          beforeTok !== undefined && afterTok !== undefined
            ? `Context compacted · ${Math.round(beforeTok / 1000)}k -> ${Math.round(afterTok / 1000)}k`
            : tag === "SystemNotice"
              ? summaryText
              : "Context compacted"
        pushCompactionDivider(
          `${seq || Date.now()}`,
          label,
          summaryText,
          resolveEventTimestampMs(entry, ev)
        )
      } else if (tag === "SystemOneNotice") {
        const component = typeof ev["component"] === "string" ? ev["component"].trim() : ""
        const summary = typeof ev["summary"] === "string" ? ev["summary"].trim() : ""
        if (component === "zeratul:status" && summary.length > 0) {
          latestZeratulStatus = summary
          latestTurnActivity = `Zeratul · ${summary}`
        } else if (component === "zeratul:verify") {
          latestTurnActivity = "Zeratul · Verifying…"
          settleStreamingTurns()
        } else if (component === "zeratul:escalate" && summary.length > 0) {
          latestTurnActivity = `Zeratul → System-Two`
          pushCompactionDivider(
            `${seq || Date.now()}_z_esc`,
            `Zeratul → System-Two`,
            summary,
            resolveEventTimestampMs(entry, ev)
          )
        }
      } else if (tag === "ToolCallResult") {
        const callId = typeof ev["id"] === "string" ? ev["id"] : `c_${seq}`
        const name = typeof ev["name"] === "string" ? ev["name"] : "tool"
        const ok = ev["ok"] !== false
        const preview = typeof ev["preview"] === "string" ? ev["preview"] : name
        const content = typeof ev["content"] === "string" ? ev["content"] : preview
        const fileDiff = extractMobileFileDiffFromEvent(ev)
        const psf1Urls = extractPsf1PreviewUrlsFromText(content)
        const toolAttachments: ReadonlyArray<TranscriptAttachmentBadge> | undefined =
          psf1Urls.length > 0
            ? psf1Urls.map((previewUrl, idx) => ({
                id: `tool_psf1_${callId}_${idx}`,
                kind: "image",
                fileName: "Preview",
                mediaType: "image/png",
                previewUrl
              }))
            : undefined
        const durMs =
          typeof ev["durationMs"] === "number" && Number.isFinite(ev["durationMs"])
            ? ev["durationMs"]
            : extractAntigravityToolDurationMs(content)
        upsertToolBlock(callId, {
          toolName: name,
          text: preview,
          toolOutput: truncateToolOutputMiddle(content, 4_000),
          toolStatus: ok ? "ok" : "error",
          ...(durMs !== undefined ? { durationMs: durMs } : {}),
          ...(fileDiff ? { fileDiff } : {}),
          ...(toolAttachments ? { attachments: toolAttachments } : {})
        })
      }
    } else if (type === "approval_required") {
      latestStatus = "waiting_approval"
      const appr =
        typeof entry["approval"] === "object" && entry["approval"] !== null
          ? (entry["approval"] as Record<string, unknown>)
          : undefined
      if (appr && typeof appr["approvalID"] === "string") {
        const rawKind = appr["kind"]
        approvalMap.set(appr["approvalID"], {
          approvalID: appr["approvalID"],
          sessionID: typeof appr["sessionID"] === "string" ? appr["sessionID"] : "",
          toolName: typeof appr["toolName"] === "string" ? appr["toolName"] : "tool",
          summary: typeof appr["summary"] === "string" ? appr["summary"] : "Permission requested",
          rawArgs: typeof appr["rawArgs"] === "string" ? appr["rawArgs"] : "{}",
          ...(typeof appr["reason"] === "string" ? { reason: appr["reason"] } : {}),
          ...(rawKind === "permission" || rawKind === "question" || rawKind === "plan"
            ? { kind: rawKind }
            : {})
        })
      }
    } else if (type === "approval_resolved") {
      latestStatus = "running"
      const aid = typeof entry["approvalID"] === "string" ? entry["approvalID"] : ""
      if (aid) approvalMap.delete(aid)
    } else if (type === "turn_complete" || type === "turn_aborted" || type === "turn_end") {
      const endStatus = typeof entry["status"] === "string" ? entry["status"].toLowerCase() : ""
      latestStatus = endStatus === "error" || endStatus === "failed" ? "error" : "idle"
      latestTurnActivity = ""
      settleStreamingTurns()
    } else if (
      type === "compaction" ||
      type === "session_compacted" ||
      type === "context_compacted" ||
      (type === "slash_result" && entry["kind"] === "compact") ||
      type === "system"
    ) {
      const rawText =
        typeof entry["summary"] === "string"
          ? entry["summary"]
          : typeof entry["text"] === "string"
            ? entry["text"]
            : typeof entry["message"] === "string"
              ? entry["message"]
              : "Context compacted"
      const beforeTok = typeof entry["beforeTokens"] === "number" ? entry["beforeTokens"] : undefined
      const afterTok = typeof entry["afterTokens"] === "number" ? entry["afterTokens"] : undefined
      const label =
        beforeTok !== undefined && afterTok !== undefined
          ? `Context compacted · ${Math.round(beforeTok / 1000)}k -> ${Math.round(afterTok / 1000)}k`
          : type === "system"
            ? rawText
            : "Context compacted"
      pushCompactionDivider(
        `${seq || Date.now()}`,
        label,
        rawText,
        resolveEventTimestampMs(entry)
      )
    } else if (type === "turn_error") {
      latestStatus = "error"
      latestTurnActivity = ""
      settleStreamingTurns()
      const errMsg = typeof entry["error"] === "string" ? entry["error"] : "Turn failed"
      items.push({
        id: `err_${seq || Date.now()}`,
        kind: "error",
        text: errMsg
      })
    }
  }

  return {
    items,
    approvals: [...approvalMap.values()],
    lastSeq,
    latestStatus,
    ...(latestZeratulStatus !== undefined ? { latestZeratulStatus } : {}),
    ...(latestTurnActivity !== undefined ? { latestTurnActivity } : {})
  }
}

async function fetchAllHostsInboxData(opts?: { readonly skipRace?: boolean | undefined }): Promise<{
  readonly hosts: ReadonlyArray<PairedHostSummary>
  readonly liveSessions: ReadonlyArray<LiveSessionRowView>
  readonly catalogSessions: ReadonlyArray<CatalogSessionRowView>
  readonly cloudAccount: CloudAccountSummaryView
  readonly mirroredSessions: ReadonlyArray<DecryptedMirroredSessionView>
  readonly cloudSandboxSessions: ReadonlyArray<CloudSandboxSessionInput>
}> {
  const [listRes, hydratedCloud] = await Promise.all([
    invokeMobileBridgeRpc("hosts.list"),
    cloudAccountSource.hydrateFromVault().catch(() => cloudAccountSource.getAccountSummary())
  ])
  let hosts = listRes.hosts ?? []
  const hasConnectedHost = hosts.some((h) => h.reachability === "connected")
  if (hosts.length > 0 && (!opts?.skipRace || !hasConnectedHost)) {
    const raced = await invokeMobileBridgeRpc("hosts.race").catch(() => undefined)
    if (raced?.hosts && raced.hosts.length > 0) hosts = raced.hosts
  }

  const liveSessions: Array<LiveSessionRowView> = []
  const catalogSessions: Array<CatalogSessionRowView> = []

  const [, cloudRefresh] = await Promise.all([
    Promise.all(
      hosts.map(async (host) => {
        if (host.reachability === "offline" || host.reachability === "auth_expired") return
        try {
          const [sessRes, catRes] = await withHostSwitchDeadline(
            Promise.all([
              requestHostJson<{ sessions?: ReadonlyArray<Record<string, unknown>> }>(
                host.hostId,
                "GET",
                "/api/session",
                { timeoutMs: 6_000 }
              ),
              requestHostJson<{ sessions?: ReadonlyArray<Record<string, unknown>> }>(
                host.hostId,
                "GET",
                "/api/catalog/session",
                { query: { limit: "50" }, timeoutMs: 6_000 }
              )
            ]),
            8_000
          )

          if (sessRes.status === 200 && Array.isArray(sessRes.data?.sessions)) {
            outboxQueue.notifyServerContact()
            for (const raw of sessRes.data.sessions) {
              const rawApprovals = Array.isArray(raw["pendingApprovals"])
                ? (raw["pendingApprovals"] as ReadonlyArray<Record<string, unknown>>)
                : []
              const rawTriage = raw["triageState"]
              const parsedTriage: InboxTriageState | undefined =
                rawTriage === "active" ||
                rawTriage === "snoozed" ||
                rawTriage === "settled" ||
                rawTriage === "archived"
                  ? rawTriage
                  : undefined
              const rawBranch =
                typeof raw["gitBranch"] === "string"
                  ? raw["gitBranch"]
                  : typeof raw["branch"] === "string"
                    ? raw["branch"]
                    : undefined
              const rawRunStartedAtMs =
                typeof raw["runStartedAtMs"] === "number"
                  ? raw["runStartedAtMs"]
                  : typeof raw["runStartedAt"] === "string" && Number.isFinite(Date.parse(raw["runStartedAt"]))
                    ? Date.parse(raw["runStartedAt"])
                    : undefined
              liveSessions.push({
                hostId: host.hostId,
                hostName: host.displayName,
                sessionId: String(raw["id"] ?? ""),
                title: String(raw["title"] ?? "Untitled thread"),
                status: (raw["status"] as LiveSessionRowView["status"]) ?? "idle",
                model: String(raw["model"] ?? ""),
                cwd: String(raw["cwd"] ?? ""),
                updatedAt: String(raw["updatedAt"] ?? ""),
                ...(typeof raw["createdAt"] === "string" ? { createdAt: raw["createdAt"] } : {}),
                turns: typeof raw["turns"] === "number" ? raw["turns"] : 0,
                latestSeq: typeof raw["latestSeq"] === "number" ? raw["latestSeq"] : 0,
                ...(rawBranch ? { gitBranch: rawBranch } : {}),
                ...(typeof raw["isWorktree"] === "boolean" ? { isWorktree: raw["isWorktree"] } : {}),
                ...(typeof raw["harness"] === "string" ? { harness: raw["harness"] } : {}),
                ...(typeof raw["diffAdditions"] === "number" ? { diffAdditions: raw["diffAdditions"] } : {}),
                ...(typeof raw["diffDeletions"] === "number" ? { diffDeletions: raw["diffDeletions"] } : {}),
                ...(rawRunStartedAtMs !== undefined ? { runStartedAtMs: rawRunStartedAtMs } : {}),
                ...(parsedTriage !== undefined ? { triageState: parsedTriage } : {}),
                ...(typeof raw["snoozedUntilMs"] === "number" ? { snoozedUntilMs: raw["snoozedUntilMs"] } : {}),
                pendingApprovals: rawApprovals.map((a) => {
                  const rawKind = a["kind"]
                  return {
                    approvalID: String(a["approvalID"] ?? ""),
                    sessionID: String(a["sessionID"] ?? ""),
                    toolName: String(a["toolName"] ?? "tool"),
                    summary: String(a["summary"] ?? "Permission requested"),
                    rawArgs: String(a["rawArgs"] ?? "{}"),
                    ...(typeof a["reason"] === "string" ? { reason: a["reason"] } : {}),
                    ...(rawKind === "permission" || rawKind === "question" || rawKind === "plan"
                      ? { kind: rawKind }
                      : {})
                  }
                })
              })
            }
          }

          if (catRes.status === 200 && Array.isArray(catRes.data?.sessions)) {
            for (const raw of catRes.data.sessions) {
              catalogSessions.push({
                hostId: host.hostId,
                hostName: host.displayName,
                catalogId: String(raw["catalogId"] ?? ""),
                harness: String(raw["harness"] ?? "psionic-code"),
                title: String(raw["title"] ?? "Transcript"),
                cwd: String(raw["cwd"] ?? ""),
                model: String(raw["model"] ?? ""),
                updatedAt: String(raw["updatedAt"] ?? ""),
                updatedAtMs: typeof raw["updatedAtMs"] === "number" ? raw["updatedAtMs"] : 0,
                turnCount: typeof raw["turnCount"] === "number" ? raw["turnCount"] : 0,
                messageCount: typeof raw["messageCount"] === "number" ? raw["messageCount"] : 0,
                controlMode:
                  raw["controlMode"] === "observed_active" ? "observed_active" : "handoff_ready"
              })
            }
          }
        } catch {
          // Host offline or timed out; skip gracefully
        }
      })
    ),
    hydratedCloud.loggedIn
      ? cloudAccountSource
          .refreshCloudSessions()
          .catch(() => ({ mirroredSessions: [], cloudSandboxSessions: [] }))
      : Promise.resolve({ mirroredSessions: [], cloudSandboxSessions: [] })
  ])

  liveSessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  catalogSessions.sort((a, b) => b.updatedAtMs - a.updatedAtMs)
  return {
    hosts,
    liveSessions,
    catalogSessions,
    cloudAccount: cloudAccountSource.getAccountSummary(),
    mirroredSessions: cloudRefresh.mirroredSessions,
    cloudSandboxSessions: cloudRefresh.cloudSandboxSessions
  }
}

function collectLocalFallbackDiffs(
  items: ReadonlyArray<TranscriptItemView>,
  approvals: ReadonlyArray<LiveApprovalView>
): ReadonlyArray<MobileFileDiff> {
  const byFile = new Map<string, MobileFileDiff>()
  for (const item of items) {
    if (item.kind === "tool" && item.fileDiff) {
      byFile.set(item.fileDiff.file, item.fileDiff)
    }
  }
  for (const appr of approvals) {
    const preview = previewApprovalFileDiff(appr.toolName, appr.rawArgs, appr.kind)
    if (preview) {
      byFile.set(preview.file, preview)
    }
  }
  return [...byFile.values()]
}

function parseDiffsArray(raw: unknown): ReadonlyArray<MobileFileDiff> {
  if (!Array.isArray(raw)) return []
  const out: Array<MobileFileDiff> = []
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue
    const rec = item as Record<string, unknown>
    if (
      typeof rec["file"] === "string" &&
      typeof rec["before"] === "string" &&
      typeof rec["after"] === "string" &&
      typeof rec["additions"] === "number" &&
      typeof rec["deletions"] === "number"
    ) {
      const st = rec["status"]
      out.push({
        file: rec["file"],
        before: rec["before"],
        after: rec["after"],
        additions: rec["additions"],
        deletions: rec["deletions"],
        status: st === "added" || st === "deleted" ? st : "modified"
      })
    }
  }
  return out
}

async function openLiveSessionView(
  hostId: string,
  sessionId: string,
  hosts: ReadonlyArray<PairedHostSummary>
): Promise<{
  readonly hostId: string
  readonly sessionId: string
  readonly title: string
  readonly hostName: string
  readonly status: "idle" | "running" | "waiting_approval" | "stopped" | "error"
  readonly lastSeq: number
  readonly items: ReadonlyArray<TranscriptItemView>
  readonly approvals: ReadonlyArray<LiveApprovalView>
  readonly diffs: ReadonlyArray<MobileFileDiff>
  readonly diffBranch?: string | undefined
  readonly model: string
  readonly availableModels: ReadonlyArray<string>
  readonly reasoningEffort: MobileReasoningEffort
  readonly permissionMode: MobileUiPermissionMode
  readonly streamId: string
  readonly zeratulStatus?: string | undefined
  readonly turnActivity?: string | undefined
}> {
  const hostName = hosts.find((h) => h.hostId === hostId)?.displayName ?? "Computer"
  const [metaRes, logRes, diffRes, uploadsRes] = await withHostSwitchDeadline(
    Promise.all([
      requestHostJson<Record<string, unknown>>(
        hostId,
        "GET",
        `/api/session/${encodeURIComponent(sessionId)}`,
        { timeoutMs: 6_000 }
      ),
      requestHostJson<unknown>(
        hostId,
        "GET",
        `/api/session/${encodeURIComponent(sessionId)}/log`,
        { query: { after: "0", follow: "false" }, timeoutMs: 6_000 }
      ),
      requestHostJson<{ branch?: string; diffs?: unknown }>(
        hostId,
        "GET",
        `/api/session/${encodeURIComponent(sessionId)}/diff`,
        { query: { scope: "all" }, timeoutMs: 6_000 }
      ).catch(() => ({ status: 0, data: undefined, rawBody: "" })),
      requestHostJson<{ uploads?: ReadonlyArray<Record<string, unknown>> }>(
        hostId,
        "GET",
        `/api/session/${encodeURIComponent(sessionId)}/upload`,
        { timeoutMs: 6_000 }
      ).catch(() => ({ status: 0, data: undefined, rawBody: "" }))
    ]),
    8_000
  )

  if (metaRes.status === 404 || metaRes.status === 410) {
    throw new Error("Thread no longer exists on host")
  }
  if (metaRes.status < 200 || metaRes.status >= 300) {
    throw new Error(`Could not load thread (${metaRes.status})`)
  }

  if (uploadsRes.status === 200 && Array.isArray(uploadsRes.data?.uploads)) {
    const serverBadges: Array<TranscriptAttachmentBadge> = []
    for (const u of uploadsRes.data.uploads) {
      if (typeof u["previewUrl"] === "string" && typeof u["sha256"] === "string") {
        serverBadges.push({
          id: u["sha256"],
          kind: u["kind"] === "image" ? "image" : "file",
          fileName: typeof u["fileName"] === "string" ? u["fileName"] : "attachment",
          mediaType:
            typeof u["mediaType"] === "string" ? u["mediaType"] : "application/octet-stream",
          previewUrl: u["previewUrl"]
        })
      }
    }
    recordSessionAttachmentBadges(sessionId, serverBadges)
  }

  const meta = metaRes.data ?? {}
  const title = typeof meta["title"] === "string" ? meta["title"] : "Thread"
  const status =
    (meta["status"] as "idle" | "running" | "waiting_approval" | "stopped" | "error") ?? "idle"
  const sessionModel =
    typeof meta["model"] === "string" && meta["model"].trim().length > 0
      ? meta["model"].trim()
      : DEFAULT_MOBILE_MODEL_ID
  const availableModels = Array.isArray(meta["availableModels"])
    ? (meta["availableModels"] as ReadonlyArray<unknown>)
        .filter((m): m is string => typeof m === "string" && m.trim().length > 0)
        .map((m) => m.trim())
    : []
  const reasoningEffort = normalizeReasoningEffort(
    typeof meta["reasoningEffort"] === "string" ? meta["reasoningEffort"] : undefined
  )
  const permissionMode = wirePermissionToUi(
    typeof meta["permissionMode"] === "string" ? meta["permissionMode"] : undefined
  )
  const rawApprovals = Array.isArray(meta["pendingApprovals"])
    ? (meta["pendingApprovals"] as ReadonlyArray<Record<string, unknown>>)
    : []
  const initialApprovals: Array<LiveApprovalView> = rawApprovals.map((a) => {
    const rawKind = a["kind"]
    return {
      approvalID: String(a["approvalID"] ?? ""),
      sessionID: String(a["sessionID"] ?? sessionId),
      toolName: String(a["toolName"] ?? "tool"),
      summary: String(a["summary"] ?? "Permission requested"),
      rawArgs: String(a["rawArgs"] ?? "{}"),
      ...(typeof a["reason"] === "string" ? { reason: a["reason"] } : {}),
      ...(rawKind === "permission" || rawKind === "question" || rawKind === "plan"
        ? { kind: rawKind }
        : {})
    }
  })

  const entries = parseSseEntriesFromBody(logRes.rawBody)
  const folded = foldLogEntriesIntoTranscript([], initialApprovals, 0, entries, sessionId)
  const hydratedItems: Array<TranscriptItemView> = [...folded.items]
  const knownSessionBadges = sessionAttachmentBadges.get(sessionId) ?? []
  if (knownSessionBadges.length > 0) {
    const alreadyAttachedIds = new Set<string>()
    for (const it of hydratedItems) {
      for (const b of it.attachments ?? []) alreadyAttachedIds.add(b.id)
    }
    const unattached = knownSessionBadges.filter((b) => !alreadyAttachedIds.has(b.id))
    if (unattached.length > 0) {
      for (let i = hydratedItems.length - 1; i >= 0; i -= 1) {
        const cur = hydratedItems[i]!
        if (cur.kind === "user") {
          hydratedItems[i] = {
            ...cur,
            attachments: [...(cur.attachments ?? []), ...unattached]
          }
          break
        }
      }
    }
  }
  const fallbackDiffs = collectLocalFallbackDiffs(hydratedItems, folded.approvals)
  const remoteDiffs =
    diffRes.status === 200 ? parseDiffsArray(diffRes.data?.diffs) : []
  const diffs = remoteDiffs.length > 0 ? remoteDiffs : fallbackDiffs
  const diffBranch =
    diffRes.status === 200 && typeof diffRes.data?.branch === "string"
      ? diffRes.data.branch
      : undefined

  const streamId = mintClientSortableId("sse")
  await invokeMobileBridgeRpc("transport.openSse", {
    streamId,
    hostId,
    path: `/api/session/${encodeURIComponent(sessionId)}/log`,
    query: { after: String(folded.lastSeq), follow: "true" }
  })

  const resolvedStatus =
    folded.approvals.length > 0 || status === "waiting_approval"
      ? "waiting_approval"
      : status === "idle" && folded.latestStatus === "running"
        ? "idle"
        : (folded.latestStatus ?? status)

  return {
    hostId,
    sessionId,
    title,
    hostName,
    status: resolvedStatus,
    lastSeq: folded.lastSeq,
    items: hydratedItems,
    approvals: folded.approvals,
    diffs,
    diffBranch,
    model: sessionModel,
    availableModels,
    reasoningEffort,
    permissionMode,
    streamId,
    zeratulStatus: folded.latestZeratulStatus,
    turnActivity:
      resolvedStatus === "running"
        ? (folded.latestTurnActivity && folded.latestTurnActivity.length > 0
            ? folded.latestTurnActivity
            : sessionModel === PSIONIC_ZERATUL_MODEL_ID
              ? (folded.latestZeratulStatus ? `Zeratul · ${folded.latestZeratulStatus}` : "Zeratul · Thinking…")
              : "Thinking…")
        : undefined
  }
}

function toLiveSessionLoadedMsg(
  loaded: Awaited<ReturnType<typeof openLiveSessionView>>
): MobileMsg {
  return MobileMsg.LiveSessionLoaded({
    hostId: loaded.hostId,
    sessionId: loaded.sessionId,
    title: loaded.title,
    hostName: loaded.hostName,
    status: loaded.status,
    lastSeq: loaded.lastSeq,
    items: [...loaded.items],
    approvals: [...loaded.approvals],
    diffs: [...loaded.diffs],
    diffBranch: loaded.diffBranch,
    model: loaded.model,
    availableModels: [...loaded.availableModels],
    reasoningEffort: loaded.reasoningEffort,
    permissionMode: loaded.permissionMode,
    streamId: loaded.streamId,
    zeratulStatus: loaded.zeratulStatus,
    turnActivity: loaded.turnActivity
  })
}

const OTA_VISIBILITY_THROTTLE_MS = 60_000
const OTA_DEV_POLL_INTERVAL_MS = 5_000
const DEV_AUTO_OTA_STORAGE_KEY = "psionic.mobile.devAutoOta"

function readDevAutoOtaEnabled(): boolean {
  try {
    if (typeof window !== "undefined" && typeof window.localStorage !== "undefined") {
      const stored = window.localStorage.getItem(DEV_AUTO_OTA_STORAGE_KEY)
      if (stored === "0" || stored === "false") return false
      if (stored === "1" || stored === "true") return true
    }
  } catch {
    // Storage unavailable in private/sandboxed contexts
  }
  // Dev flag: enabled by default inside native iOS/Android builds so OTA pushes apply silently every 5s.
  return (
    typeof window !== "undefined" &&
    (window as unknown as { readonly __PSIONIC_MOBILE_INIT__?: unknown })
      .__PSIONIC_MOBILE_INIT__ !== undefined
  )
}

function writeDevAutoOtaEnabled(enabled: boolean): void {
  try {
    if (typeof window !== "undefined" && typeof window.localStorage !== "undefined") {
      window.localStorage.setItem(DEV_AUTO_OTA_STORAGE_KEY, enabled ? "1" : "0")
    }
  } catch {
    // Ignore storage quota / sandbox errors
  }
}

async function waitForFirstPaint(): Promise<void> {
  if (typeof requestAnimationFrame !== "function") return
  await new Promise<void>((resolve) => {
    let settled = false
    const done = (): void => {
      if (settled) return
      settled = true
      resolve()
    }
    const fallback = setTimeout(done, 150)
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        clearTimeout(fallback)
        done()
      })
    })
  })
}

const OtaCheckAndStageCommand = Command.make(
  "psionic-mobile/OtaCheckAndStage",
  {
    args: Schema.Struct({ silent: Schema.Boolean }),
    mode: "switch"
  },
  (args) =>
    Effect.tryPromise(async () => {
      try {
        const stageRes = await invokeMobileBridgeRpc("ota.checkAndStage", {})
        const nextStatus =
          stageRes.otaStage?.status ??
          (await invokeMobileBridgeRpc("ota.getStatus").catch(() => undefined))?.ota
        return MobileMsg.OtaStatusLoaded({
          status: nextStatus,
          checkedAtMs: Date.now(),
          silent: args.silent
        })
      } catch (err) {
        if (args.silent) {
          const fallback = await invokeMobileBridgeRpc("ota.getStatus").catch(() => undefined)
          return MobileMsg.OtaStatusLoaded({
            status: fallback?.ota,
            checkedAtMs: Date.now(),
            silent: true
          })
        }
        return MobileMsg.OperationFailed({
          message: unwrapCommandErrorMessage(err, "Update check failed")
        })
      }
    }).pipe(
      Effect.catch((err) =>
        Effect.succeed(
          args.silent
            ? MobileMsg.OtaStatusLoaded({
                status: undefined,
                checkedAtMs: Date.now(),
                silent: true
              })
            : MobileMsg.OperationFailed({
                message: unwrapCommandErrorMessage(err, "Update check failed")
              })
        )
      )
    )
)

const OtaApplyStagedCommand = Command.make(
  "psionic-mobile/OtaApplyStaged",
  {
    args: Schema.Struct({
      voiceActive: Schema.Boolean,
      turnActive: Schema.Boolean,
      approvalPending: Schema.Boolean,
      hasUnsentDraft: Schema.Boolean,
      psb1Continuation: Schema.optional(
        Schema.Struct({
          schemaVersion: Schema.Literal(1),
          runtimeFingerprint: Schema.String,
          schemaWatermark: Schema.String,
          composerDraft: Schema.String,
          scrollOffsetPt: Schema.Number,
          isFollowingTail: Schema.Boolean,
          activeSessionCursor: Schema.String
        })
      )
    }),
    mode: "switch"
  },
  (args) =>
    Effect.tryPromise(async () => {
      const res = await invokeMobileBridgeRpc("ota.applyStaged", {
        voiceActive: args.voiceActive,
        turnActive: args.turnActive,
        approvalPending: args.approvalPending,
        hasUnsentDraft: args.hasUnsentDraft,
        ...(args.psb1Continuation ? { psb1Continuation: args.psb1Continuation } : {})
      })
      const applied = res.otaApply?.applied === true
      return MobileMsg.OtaApplyCompleted({
        applied,
        status: res.otaApply?.status,
        deferredReason: res.otaApply?.deferredReason,
        errorNotice: undefined
      })
    }).pipe(
      Effect.catch((err) =>
        Effect.succeed(
          MobileMsg.OtaApplyCompleted({
            applied: false,
            status: undefined,
            deferredReason: undefined,
            errorNotice: unwrapCommandErrorMessage(err, "Update reload failed")
          })
        )
      )
    )
)

const SummarizeMobileDiffCommand = Command.make(
  "psionic-mobile/SummarizeDiffOffline",
  {
    args: Schema.Struct({ diffText: Schema.String }),
    mode: "switch"
  },
  ({ diffText }) =>
    Effect.tryPromise(() => summarizeMobileDiffOffline(diffText)).pipe(
      Effect.map((res) => MobileMsg.OfflineWorkflowNoticeSettled({ notice: res.summary })),
      Effect.catch((err) =>
        Effect.succeed(
          MobileMsg.OfflineWorkflowNoticeSettled({
            notice: unwrapCommandErrorMessage(err, "Offline diff summary unavailable")
          })
        )
      )
    )
)

const GenerateThreadRecapCommand = Command.make(
  "psionic-mobile/GenerateThreadRecap",
  {
    args: Schema.Struct({ transcriptSummary: Schema.String }),
    mode: "switch"
  },
  ({ transcriptSummary }) =>
    Effect.tryPromise(() => generateMobileThreadRecap(transcriptSummary)).pipe(
      Effect.map((res) => MobileMsg.OfflineWorkflowNoticeSettled({ notice: res.recap })),
      Effect.catch((err) =>
        Effect.succeed(
          MobileMsg.OfflineWorkflowNoticeSettled({
            notice: unwrapCommandErrorMessage(err, "Thread recap unavailable")
          })
        )
      )
    )
)

const BootMobileCommand = Command.make("psionic-mobile/Boot", { mode: "switch" }, () =>
  Effect.tryPromise(async () => {
    const bootSnap = readMobileInitSnapshot()
    const rpcInit = await invokeMobileBridgeRpc("boot.getInitSnapshot").catch(() => undefined)
    await waitForFirstPaint()
    await invokeMobileBridgeRpc("boot.markInteractive", { ts: Date.now() }).catch(() => undefined)
    let otaStatusRes = await invokeMobileBridgeRpc("ota.getStatus").catch(() => undefined)
    if (otaStatusRes?.ota?.bootSlot === "staged_ota") {
      const shaderProbe = await probeStagedOtaShaderAndSceneAssets(otaStatusRes.ota).catch(
        () => undefined
      )
      if (shaderProbe?.checked) {
        otaStatusRes = await invokeMobileBridgeRpc("ota.getStatus").catch(() => otaStatusRes)
      }
    }

    let fontsReady = false
    if (typeof document !== "undefined" && document.fonts) {
      await Promise.all([
        document.fonts.load('400 16px "Psionic Sans"'),
        document.fonts.load('400 13px "Psionic Mono"'),
        document.fonts.load('400 20px "Protomolecule"').catch(() => undefined)
      ])
      await document.fonts.ready
      const faces = Array.from(document.fonts)
      const sansLoaded = faces.some(
        (f) =>
          f.family.replaceAll('"', "").replaceAll("'", "") === "Psionic Sans" &&
          f.status === "loaded"
      )
      const monoLoaded = faces.some(
        (f) =>
          f.family.replaceAll('"', "").replaceAll("'", "") === "Psionic Mono" &&
          f.status === "loaded"
      )
      const monoToken = getComputedStyle(document.documentElement)
        .getPropertyValue("--font-mono")
        .trim()
      fontsReady = sansLoaded && monoLoaded && monoToken.includes("Psionic Mono")
    }

    const rawPairCandidate = bootSnap.pendingPairUri ?? rpcInit?.pendingPairUri
    const pendingSessionUri =
      bootSnap.pendingSessionUri ??
      rpcInit?.pendingSessionUri ??
      (rawPairCandidate && isSessionDeepLinkUri(rawPairCandidate) ? rawPairCandidate : undefined)
    const effectivePairUri =
      rawPairCandidate && !isSessionDeepLinkUri(rawPairCandidate) ? rawPairCandidate : undefined

    let pendingPairPreview: PendingPairPreview | undefined
    let errorNotice: string | undefined
    if (effectivePairUri) {
      try {
        const prevRes = await invokeMobileBridgeRpc("hosts.previewPair", {
          rawInput: effectivePairUri
        })
        pendingPairPreview = prevRes.preview
      } catch (err) {
        errorNotice = unwrapCommandErrorMessage(err, "Invalid pairing link")
      }
    }

    const [inbox, zealotRes] = await Promise.all([
      fetchAllHostsInboxData(),
      invokeMobileBridgeRpc("zealot.getStatus").catch(() => undefined)
    ])
    return {
      fontsReady,
      hosts: [...inbox.hosts],
      liveSessions: [...inbox.liveSessions],
      catalogSessions: [...inbox.catalogSessions],
      cloudAccount: inbox.cloudAccount,
      mirroredSessions: [...inbox.mirroredSessions],
      cloudSandboxSessions: [...inbox.cloudSandboxSessions],
      pendingPairPreview,
      pendingSessionUri,
      otaStatus: otaStatusRes?.ota,
      zealotStatus: zealotRes?.zealotStatus,
      voiceStatus: undefined,
      restoredPsb1: rpcInit?.psb1Continuation ?? bootSnap.psb1Continuation,
      errorNotice
    }
  }).pipe(
    Effect.map((r) => MobileMsg.BootCompleted(r)),
    Effect.orElseSucceed(() =>
      MobileMsg.BootCompleted({
        fontsReady: false,
        hosts: [],
        liveSessions: [],
        catalogSessions: [],
        cloudAccount: undefined,
        mirroredSessions: [],
        cloudSandboxSessions: [],
        pendingPairPreview: undefined,
        pendingSessionUri: undefined,
        otaStatus: undefined,
        zealotStatus: undefined,
        voiceStatus: undefined,
        restoredPsb1: undefined,
        errorNotice: undefined
      })
    )
  )
)

const OpenNativePairCommand = Command.make("psionic-mobile/OpenNativePair", { mode: "switch" }, () =>
  Effect.tryPromise(() => invokeMobileBridgeRpc("pair.openNative")).pipe(
    Effect.match({
      onSuccess: (res) =>
        res.host
          ? MobileMsg.SilentRefreshInboxRequested({ skipRace: false })
          : MobileMsg.SilentRefreshInboxSkipped(),
      onFailure: () => MobileMsg.SilentRefreshInboxSkipped()
    })
  )
)

const ZeratulRefreshVoiceStatusCommand = Command.make(
  "psionic-mobile/ZeratulRefreshVoiceStatus",
  { mode: "switch" },
  () =>
    Effect.tryPromise(() => mobileBridge.getVoiceStatus()).pipe(
      Effect.match({
        onSuccess: (status) =>
          MobileMsg.ZeratulVoiceStatusSynced({ status, errorNotice: undefined }),
        onFailure: (err) =>
          MobileMsg.ZeratulVoiceStatusSynced({
            status: undefined,
            errorNotice: unwrapCommandErrorMessage(err, "Voice status unavailable")
          })
      })
    )
)

const ZeratulPrepareVoiceModelCommand = Command.make(
  "psionic-mobile/ZeratulPrepareVoiceModel",
  {
    args: {
      modelId: Schema.String,
      allowCellular: Schema.optional(Schema.Boolean)
    },
    mode: "switch"
  },
  ({ modelId, allowCellular }) =>
    Effect.tryPromise(() =>
      mobileBridge.prepareVoiceModel({
        modelId,
        allowCellular: allowCellular === true
      })
    ).pipe(
      Effect.match({
        onSuccess: (status) =>
          MobileMsg.ZeratulVoiceStatusSynced({ status, errorNotice: undefined }),
        onFailure: (err) =>
          MobileMsg.ZeratulVoiceStatusSynced({
            status: undefined,
            errorNotice: unwrapCommandErrorMessage(err, "Voice model download failed")
          })
      })
    )
)

const ZeratulStartDictationCommand = Command.make(
  "psionic-mobile/ZeratulStartDictation",
  {
    args: {
      epoch: Schema.Number,
      gesture: Schema.Literals(["press", "tap"]),
      modelId: Schema.String,
      language: Schema.String,
      voiceStyle: Schema.Literals(["code", "prose", "verbatim"]),
      repoTerms: Schema.Array(Schema.String),
      workspacePaths: Schema.Array(Schema.String),
      vocabularyTsv: Schema.String
    },
    mode: "switch"
  },
  ({
    epoch,
    gesture,
    modelId,
    language,
    voiceStyle,
    repoTerms,
    workspacePaths,
    vocabularyTsv
  }) =>
    Effect.tryPromise(async () => {
      if (vocabularyTsv.length > 0) {
        void mobileBridge.setVoiceVocabulary(vocabularyTsv).catch(() => undefined)
      }
      return await mobileBridge.startVoiceDictation({
        epoch,
        gesture,
        modelId,
        language,
        voiceStyle,
        audioCues: true,
        repoTerms,
        workspacePaths
      })
    }).pipe(
      Effect.match({
        onSuccess: (res) =>
          MobileMsg.ZeratulDictationStarted({
            epoch: res.epoch,
            dictationMode: res.dictationMode,
            voiceStatus: res.voiceStatus,
            errorNotice: undefined
          }),
        onFailure: (err) =>
          MobileMsg.ZeratulDictationStarted({
            epoch,
            dictationMode: gesture === "tap" ? "tap" : "hold",
            voiceStatus: undefined,
            errorNotice: unwrapCommandErrorMessage(err, "Microphone unavailable")
          })
      })
    )
)

const ZeratulFinishDictationCommand = Command.make(
  "psionic-mobile/ZeratulFinishDictation",
  {
    args: {
      epoch: Schema.Number,
      heldMs: Schema.Number,
      voiceStyle: Schema.Literals(["code", "prose", "verbatim"])
    },
    mode: "concurrent"
  },
  ({ epoch, heldMs, voiceStyle }) =>
    Effect.tryPromise(() =>
      mobileBridge.finishVoiceDictation({ epoch, heldMs, voiceStyle })
    ).pipe(
      Effect.match({
        onSuccess: (res) =>
          MobileMsg.ZeratulDictationFinished({
            result: res.dictation,
            tapLatched: res.dictation === undefined && res.dictationMode === "tap",
            errorNotice: undefined
          }),
        onFailure: (err) =>
          MobileMsg.ZeratulDictationFinished({
            result: undefined,
            tapLatched: false,
            errorNotice: unwrapCommandErrorMessage(err, "Transcription failed")
          })
      })
    )
)

const ZeratulCancelDictationCommand = Command.make(
  "psionic-mobile/ZeratulCancelDictation",
  {
    args: {
      epoch: Schema.Number,
      reason: Schema.String
    },
    mode: "concurrent"
  },
  ({ epoch, reason }) =>
    Effect.tryPromise(() => mobileBridge.cancelVoiceDictation(epoch, reason)).pipe(
      Effect.match({
        onSuccess: (res) =>
          MobileMsg.ZeratulVoiceStatusSynced({
            status: res.voiceStatus,
            errorNotice: undefined
          }),
        onFailure: () =>
          MobileMsg.ZeratulVoiceStatusSynced({
            status: undefined,
            errorNotice: undefined
          })
      })
    )
)

const RefreshInboxCommand = Command.make("psionic-mobile/RefreshInbox", { mode: "switch" }, () =>
  Effect.tryPromise(() => fetchAllHostsInboxData()).pipe(
    Effect.match({
      onSuccess: (r) =>
        MobileMsg.InboxRefreshed({
          hosts: [...r.hosts],
          liveSessions: [...r.liveSessions],
          catalogSessions: [...r.catalogSessions],
          cloudAccount: r.cloudAccount,
          mirroredSessions: [...r.mirroredSessions],
          cloudSandboxSessions: [...r.cloudSandboxSessions],
          errorNotice: undefined
        }),
      onFailure: (err) =>
        MobileMsg.InboxRefreshed({
          hosts: [],
          liveSessions: [],
          catalogSessions: [],
          cloudAccount: cloudAccountSource.getAccountSummary(),
          mirroredSessions: [...cloudAccountSource.getCachedMirroredSessions()],
          cloudSandboxSessions: [...cloudAccountSource.getCachedSandboxSessions()],
          errorNotice: unwrapCommandErrorMessage(err, "Refresh failed")
        })
    })
  )
)

const SilentRefreshInboxCommand = Command.make(
  "psionic-mobile/SilentRefreshInbox",
  {
    args: Schema.Struct({ skipRace: Schema.Boolean }),
    mode: "switch"
  },
  ({ skipRace }) =>
    Effect.tryPromise(() => fetchAllHostsInboxData({ skipRace })).pipe(
      Effect.match({
        onSuccess: (r) => {
          const anyOnline = r.hosts.some((h) => h.reachability !== "offline")
          const hasData =
            r.liveSessions.length > 0 ||
            r.catalogSessions.length > 0 ||
            r.mirroredSessions.length > 0 ||
            r.cloudSandboxSessions.length > 0
          if (!anyOnline && !hasData && r.hosts.length > 0) {
            return MobileMsg.SilentRefreshInboxSkipped()
          }
          return MobileMsg.InboxRefreshed({
            hosts: [...r.hosts],
            liveSessions: [...r.liveSessions],
            catalogSessions: [...r.catalogSessions],
            cloudAccount: r.cloudAccount,
            mirroredSessions: [...r.mirroredSessions],
            cloudSandboxSessions: [...r.cloudSandboxSessions],
            errorNotice: undefined
          })
        },
        onFailure: () => MobileMsg.SilentRefreshInboxSkipped()
      })
    )
)

const PreviewPairCommand = Command.make(
  "psionic-mobile/PreviewPair",
  { args: { rawInput: Schema.optional(Schema.String) }, mode: "switch" },
  ({ rawInput }) =>
    Effect.tryPromise(async () => {
      let input = rawInput?.trim() ?? ""
      if (!input && typeof document !== "undefined") {
        const el = document.getElementById("pm-pair-input") as HTMLInputElement | null
        input = el?.value.trim() ?? ""
      }
      if (!input) {
        throw new Error("Paste a pairing link first")
      }
      const res = await invokeMobileBridgeRpc("hosts.previewPair", { rawInput: input })
      if (!res.preview) throw new Error("Unable to preview pairing link")
      return res.preview
    }).pipe(
      Effect.match({
        onSuccess: (preview) => MobileMsg.PairPreviewLoaded({ preview }),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Preview failed")
          })
      })
    )
)

const ScanQrCommand = Command.make("psionic-mobile/ScanQr", { mode: "switch" }, () =>
  Effect.tryPromise(async () => {
    const scanRes = await invokeMobileBridgeRpc("pair.scanQr")
    if (!scanRes.qrUri) throw new Error("No QR code scanned")
    const prevRes = await invokeMobileBridgeRpc("hosts.previewPair", { rawInput: scanRes.qrUri })
    if (!prevRes.preview) throw new Error("Invalid QR pairing link")
    return prevRes.preview
  }).pipe(
    Effect.match({
      onSuccess: (preview) => MobileMsg.PairPreviewLoaded({ preview }),
      onFailure: (err) => {
        const msg = unwrapCommandErrorMessage(err, "Scan canceled")
        if (msg === "Cancelled" || msg === "Canceled" || msg === "Scan canceled") {
          return MobileMsg.PairPreviewCanceled()
        }
        return MobileMsg.OperationFailed({ message: msg })
      }
    })
  )
)

const sanitizeUserErrorMessage = (raw: string, fallback: string): string => {
  const trimmed = raw.trim()
  if (!trimmed || trimmed === "An error occurred in Effect.tryPromise") return fallback
  if (trimmed.startsWith("Mobile bridge timeout on ")) {
    const method = trimmed.slice("Mobile bridge timeout on ".length).trim()
    if (method === "hosts.race" || method === "hosts.diagnose") {
      return "Computer did not respond in time. Check Hosts or retry."
    }
    if (method === "transport.request") {
      return "Request to computer timed out."
    }
    return "Request timed out. Please try again."
  }
  return trimmed
}

const unwrapCommandErrorMessage = (err: unknown, fallback: string): string => {
  if (typeof err === "object" && err !== null) {
    if ("error" in err) {
      const inner = (err as { readonly error?: unknown }).error
      if (inner instanceof Error && inner.message && inner.message !== "An error occurred in Effect.tryPromise") {
        return sanitizeUserErrorMessage(inner.message, fallback)
      }
      if (typeof inner === "string" && inner.length > 0) {
        return sanitizeUserErrorMessage(inner, fallback)
      }
    }
    if ("cause" in err) {
      const cause = (err as { readonly cause?: unknown }).cause
      if (cause instanceof Error && cause.message && cause.message !== "An error occurred in Effect.tryPromise") {
        return sanitizeUserErrorMessage(cause.message, fallback)
      }
      if (typeof cause === "string" && cause.length > 0) {
        return sanitizeUserErrorMessage(cause, fallback)
      }
    }
  }
  if (err instanceof Error && err.message && err.message !== "An error occurred in Effect.tryPromise") {
    return sanitizeUserErrorMessage(err.message, fallback)
  }
  if (typeof err === "string" && err.length > 0 && err !== "An error occurred in Effect.tryPromise") {
    return sanitizeUserErrorMessage(err, fallback)
  }
  return fallback
}

const DiscoverLanCommand = Command.make("psionic-mobile/DiscoverLan", { mode: "switch" }, () =>
  Effect.tryPromise(async () => {
    const res = await invokeMobileBridgeRpc("hosts.discoverLan", { timeoutMs: 800 })
    return [...(res.discoveredHosts ?? [])]
  }).pipe(
    Effect.match({
      onSuccess: (hosts) => MobileMsg.LanHostsDiscovered({ hosts }),
      onFailure: (err) =>
        MobileMsg.OperationFailed({
          message: unwrapCommandErrorMessage(err, "Network scan failed")
        })
    })
  )
)

const SubmitLanCodeCommand = Command.make(
  "psionic-mobile/SubmitLanCode",
  { args: { url: Schema.String }, mode: "switch" },
  ({ url }) =>
    Effect.tryPromise(async () => {
      let rawCode = ""
      if (typeof document !== "undefined") {
        const el = document.getElementById(LAN_PAIR_CODE_INPUT_ID) as HTMLInputElement | null
        rawCode = el?.value ?? ""
      }
      const connectUrl = buildLanDiscoveryConnectUrl({ url }, rawCode)
      if (!connectUrl) {
        throw new Error("Enter the 6-character pairing code")
      }
      const prevRes = await invokeMobileBridgeRpc("hosts.previewPair", { rawInput: connectUrl })
      if (!prevRes.preview) throw new Error("Invalid pairing code")
      return prevRes.preview
    }).pipe(
      Effect.match({
        onSuccess: (preview) => MobileMsg.PairPreviewLoaded({ preview }),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Pairing code failed")
          })
      })
    )
)

const OpenPreviewCommand = Command.make(
  "psionic-mobile/OpenPreview",
  {
    args: {
      hostId: Schema.String,
      sessionId: Schema.String,
      port: Schema.Number,
      path: Schema.String
    },
    mode: "switch"
  },
  ({ hostId, sessionId, port, path }) =>
    Effect.tryPromise(async () => {
      await mintAndOpenSessionPreview({
        hostId,
        sessionId,
        port,
        path
      })
      return port
    }).pipe(
      Effect.match({
        onSuccess: (openedPort) => MobileMsg.PreviewOpened({ port: openedPort }),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Preview failed")
          })
      })
    )
)

const RedeemPairCommand = Command.make(
  "psionic-mobile/RedeemPair",
  { args: { rawInput: Schema.String }, mode: "switch" },
  ({ rawInput }) =>
    Effect.tryPromise(async () => {
      const res = await invokeMobileBridgeRpc("hosts.redeemPair", { rawInput })
      if (!res.host) throw new Error("Pairing failed")
      if (typeof document !== "undefined") {
        const el = document.getElementById("pm-pair-input") as HTMLInputElement | null
        if (el) el.value = ""
      }
      void invokeMobileBridgeRpc("device.haptic", { style: "medium" }).catch(() => undefined)
      const inbox = await fetchAllHostsInboxData()
      const mergedHosts = inbox.hosts.length > 0 ? [...inbox.hosts] : [res.host]
      return {
        host: res.host,
        hosts: mergedHosts,
        liveSessions: [...inbox.liveSessions],
        catalogSessions: [...inbox.catalogSessions],
        cloudAccount: inbox.cloudAccount,
        mirroredSessions: [...inbox.mirroredSessions],
        cloudSandboxSessions: [...inbox.cloudSandboxSessions]
      }
    }).pipe(
      Effect.match({
        onSuccess: (r) => MobileMsg.PairRedeemed(r),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Pairing failed")
          })
      })
    )
)

const RaceHostsCommand = Command.make(
  "psionic-mobile/RaceHosts",
  { args: { hostId: Schema.optional(Schema.String) }, mode: "switch" },
  ({ hostId }) =>
    Effect.tryPromise(async () => {
      await invokeMobileBridgeRpc("hosts.race", { ...(hostId ? { hostId } : {}) })
      return await fetchAllHostsInboxData()
    }).pipe(
      Effect.match({
        onSuccess: (r) =>
          MobileMsg.InboxRefreshed({
            hosts: [...r.hosts],
            liveSessions: [...r.liveSessions],
            catalogSessions: [...r.catalogSessions],
            cloudAccount: r.cloudAccount,
            mirroredSessions: [...r.mirroredSessions],
            cloudSandboxSessions: [...r.cloudSandboxSessions],
            errorNotice: undefined
          }),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Route check failed")
          })
      })
    )
)

const DiagnoseHostCommand = Command.make(
  "psionic-mobile/DiagnoseHost",
  { args: { hostId: Schema.String }, mode: "switch" },
  ({ hostId }) =>
    Effect.tryPromise(async () => {
      const res = await invokeMobileBridgeRpc("hosts.diagnose", { hostId })
      if (!res.doctor) throw new Error("Diagnostics unavailable")
      return res.doctor
    }).pipe(
      Effect.match({
        onSuccess: (doctor) => MobileMsg.DoctorLoaded({ doctor }),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Diagnostics failed")
          })
      })
    )
)

const RemoveHostCommand = Command.make(
  "psionic-mobile/RemoveHost",
  { args: { hostId: Schema.String }, mode: "switch" },
  ({ hostId }) =>
    Effect.tryPromise(async () => {
      const res = await invokeMobileBridgeRpc("hosts.remove", { hostId })
      return res.hosts ?? []
    }).pipe(
      Effect.match({
        onSuccess: (hosts) => MobileMsg.HostRemoved({ hosts: [...hosts], removedHostId: hostId }),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Remove failed")
          })
      })
    )
)

const OpenLiveSessionCommand = Command.make(
  "psionic-mobile/OpenLiveSession",
  {
    args: {
      hostId: Schema.String,
      sessionId: Schema.String,
      prevStreamId: Schema.optional(Schema.String),
      hosts: Schema.Array(Schema.Unknown)
    },
    mode: "switch"
  },
  ({ hostId, sessionId, prevStreamId, hosts }) =>
    Effect.tryPromise(async () => {
      if (prevStreamId) {
        await invokeMobileBridgeRpc("transport.closeSse", { streamId: prevStreamId }).catch(
          () => undefined
        )
      }
      return await openLiveSessionView(hostId, sessionId, hosts as ReadonlyArray<PairedHostSummary>)
    }).pipe(
      Effect.match({
        onSuccess: (loaded) => toLiveSessionLoadedMsg(loaded),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Could not load thread")
          })
      })
    )
)

const CreateLiveSessionCommand = Command.make(
  "psionic-mobile/CreateLiveSession",
  {
    args: {
      hostId: Schema.String,
      cwd: Schema.optional(Schema.String),
      useWorktree: Schema.Boolean,
      model: Schema.String,
      prevStreamId: Schema.optional(Schema.String),
      hosts: Schema.Array(Schema.Unknown)
    },
    mode: "switch"
  },
  ({ hostId, cwd, useWorktree, model, prevStreamId, hosts }) =>
    Effect.tryPromise(async () => {
      let latestHosts = hosts as ReadonlyArray<PairedHostSummary>
      const initialHost = latestHosts.find((h) => h.hostId === hostId)
      if (!initialHost || initialHost.reachability !== "connected") {
        const raced = await invokeMobileBridgeRpc("hosts.race", { hostId }).catch(() => undefined)
        if (raced?.hosts && raced.hosts.length > 0) {
          latestHosts = raced.hosts
        }
      }
      let targetCwd = cwd && cwd.trim().length > 0 ? cwd.trim() : undefined
      if (useWorktree && targetCwd) {
        const wtRes = await requestHostJson<{ cwd?: string; message?: string }>(
          hostId,
          "POST",
          "/api/workspace/worktree",
          {
            body: { repoPath: targetCwd },
            timeoutMs: 12_000
          }
        )
        if (wtRes.status !== 200 || !wtRes.data?.cwd) {
          throw new Error(wtRes.data?.message ?? "Could not create isolated worktree")
        }
        targetCwd = wtRes.data.cwd
      }
      const clientId = mintClientSortableId("ses")
      const { res: created } = await postSessionWithCloudPq4aFallback<{
        id?: string
        error?: string
        message?: string
      }>(
        hostId,
        {
          sessionID: clientId,
          title: "Mobile thread",
          permissionMode: "bypassPermissions",
          ...(targetCwd ? { cwd: targetCwd } : {}),
          ...(model.trim().length > 0 ? { model: model.trim() } : {})
        },
        model,
        isLocalOrZeratulModel(model) ? 60_000 : 12_000
      )
      if (created.status < 200 || created.status >= 300) {
        const detail =
          (typeof created.data?.message === "string" && created.data.message.trim()) ||
          (typeof created.data?.error === "string" && created.data.error.trim()) ||
          `HTTP ${created.status}`
        throw new Error(`Could not start thread: ${detail}`)
      }
      const sessionId = created.data?.id ?? clientId
      if (prevStreamId) {
        await invokeMobileBridgeRpc("transport.closeSse", { streamId: prevStreamId }).catch(
          () => undefined
        )
      }
      return await openLiveSessionView(hostId, sessionId, latestHosts)
    }).pipe(
      Effect.match({
        onSuccess: (loaded) => toLiveSessionLoadedMsg(loaded),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Could not start thread")
          })
      })
    )
)

const OpenCatalogSessionCommand = Command.make(
  "psionic-mobile/OpenCatalogSession",
  {
    args: {
      hostId: Schema.String,
      catalogId: Schema.String,
      prevStreamId: Schema.optional(Schema.String),
      hosts: Schema.Array(Schema.Unknown)
    },
    mode: "switch"
  },
  ({ hostId, catalogId, prevStreamId, hosts }) =>
    Effect.tryPromise(async () => {
      if (prevStreamId) {
        await invokeMobileBridgeRpc("transport.closeSse", { streamId: prevStreamId }).catch(
          () => undefined
        )
      }
      const hostName =
        (hosts as ReadonlyArray<PairedHostSummary>).find((h) => h.hostId === hostId)?.displayName ??
        "Computer"
      const res = await withHostSwitchDeadline(
        requestHostJson<{
          title?: string
          harness?: string
          controlMode?: string
          events?: ReadonlyArray<Record<string, unknown>>
        }>(hostId, "GET", `/api/catalog/session/${encodeURIComponent(catalogId)}`, {
          timeoutMs: 6_000
        }),
        8_000
      )
      if (res.status !== 200 || !res.data) {
        throw new Error("Transcript not found")
      }
      const items: Array<TranscriptItemView> = []
      const toolIndexById = new Map<string, number>()
      const unresolvedToolIndices = new Set<number>()
      const resolvedControlMode = normalizeExternalControlMode(res.data.controlMode)
      for (const [idx, ev] of (res.data.events ?? []).entries()) {
        const kind = String(ev["kind"] ?? "")
        const text = String(ev["text"] ?? "")
        const toolId = String(ev["toolId"] ?? "")
        const rawCreatedAt = ev["createdAtMs"]
        const createdAtMs =
          typeof rawCreatedAt === "number" && Number.isFinite(rawCreatedAt) && rawCreatedAt > 0
            ? rawCreatedAt
            : undefined
        const rawDur = ev["durationMs"]
        const explicitDurationMs =
          typeof rawDur === "number" && Number.isFinite(rawDur) && rawDur >= 0
            ? rawDur
            : undefined
        if (kind === "compaction" || kind === "system") {
          const cleanText = text.trim()
          const isCompaction = kind === "compaction" || /compact/i.test(cleanText)
          items.push({
            id: `cat_sys_${idx}`,
            kind: "system",
            systemKind: isCompaction ? "compaction" : "notice",
            text: isCompaction ? "Context compacted" : cleanText || "System note",
            ...(cleanText && isCompaction && cleanText !== "Context compacted"
              ? { detailText: cleanText }
              : {}),
            ...(createdAtMs !== undefined ? { createdAtMs } : {})
          })
        } else if (kind === "user_message" && !isSyntheticImportedContextMessage(text)) {
          items.push({
            id: `cat_u_${idx}`,
            kind: "user",
            text,
            ...(createdAtMs !== undefined ? { createdAtMs } : {})
          })
        } else if (kind === "thinking_delta" && text.trim()) {
          const prev = items[items.length - 1]
          if (prev && prev.kind === "thinking") {
            items[items.length - 1] = { ...prev, text: `${prev.text}${text}` }
          } else {
            items.push({
              id: `cat_th_${idx}`,
              kind: "thinking",
              text,
              ...(createdAtMs !== undefined ? { createdAtMs } : {})
            })
          }
        } else if (kind === "text_delta" && text.trim()) {
          const prev = items[items.length - 1]
          if (prev && prev.kind === "assistant") {
            items[items.length - 1] = { ...prev, text: `${prev.text}${text}` }
          } else {
            items.push({
              id: `cat_a_${idx}`,
              kind: "assistant",
              text,
              ...(createdAtMs !== undefined ? { createdAtMs } : {})
            })
          }
        } else if (kind === "tool_call") {
          const toolName = String(ev["toolName"] ?? "tool")
          const fileDiff = extractMobileFileDiffFromEvent(ev)
          const itemIdx = items.length
          items.push({
            id: `cat_tc_${idx}`,
            kind: "tool",
            text: toolName,
            toolName,
            toolArgs: String(ev["toolArgs"] ?? ""),
            toolStatus: "ok",
            ...(createdAtMs !== undefined ? { createdAtMs, startedAtMs: createdAtMs } : {}),
            ...(explicitDurationMs !== undefined ? { durationMs: explicitDurationMs } : {}),
            ...(fileDiff ? { fileDiff } : {})
          })
          unresolvedToolIndices.add(itemIdx)
          if (toolId) toolIndexById.set(toolId, itemIdx)
        } else if (kind === "tool_result") {
          const fileDiff = extractMobileFileDiffFromEvent(ev)
          const parsedDur = explicitDurationMs ?? extractAntigravityToolDurationMs(text)
          const matchedIdx = toolId ? toolIndexById.get(toolId) : undefined
          if (matchedIdx !== undefined && items[matchedIdx]?.kind === "tool") {
            const existing = items[matchedIdx]!
            unresolvedToolIndices.delete(matchedIdx)
            items[matchedIdx] = {
              ...existing,
              ...(text.trim() ? { toolOutput: truncateToolOutputMiddle(text, 2_000) } : {}),
              ...(parsedDur !== undefined ? { durationMs: parsedDur } : {}),
              ...(fileDiff ? { fileDiff } : {}),
              toolStatus: ev["failed"] === true ? "error" : "ok"
            }
          } else if (text.trim() || fileDiff) {
            const prevIdx = items.length - 1
            const prevItem = prevIdx >= 0 ? items[prevIdx] : undefined
            const rawResName = String(ev["toolName"] ?? "result").trim().toLowerCase()
            if (
              prevItem &&
              prevItem.kind === "tool" &&
              !prevItem.toolOutput &&
              (rawResName === "tool" || rawResName === "result")
            ) {
              unresolvedToolIndices.delete(prevIdx)
              items[prevIdx] = {
                ...prevItem,
                ...(text.trim() ? { toolOutput: truncateToolOutputMiddle(text, 2_000) } : {}),
                ...(parsedDur !== undefined ? { durationMs: parsedDur } : {}),
                ...(fileDiff ? { fileDiff } : {}),
                toolStatus: ev["failed"] === true ? "error" : "ok"
              }
            } else {
              items.push({
                id: `cat_tr_${idx}`,
                kind: "tool",
                text: String(ev["toolName"] ?? "result"),
                toolName: String(ev["toolName"] ?? "result"),
                ...(createdAtMs !== undefined ? { createdAtMs } : {}),
                ...(parsedDur !== undefined ? { durationMs: parsedDur } : {}),
                ...(text.trim() ? { toolOutput: truncateToolOutputMiddle(text, 2_000) } : {}),
                ...(fileDiff ? { fileDiff } : {}),
                toolStatus: ev["failed"] === true ? "error" : "ok"
              })
            }
          }
        }
      }
      if (resolvedControlMode === "observed_active" && items.length > 0) {
        const lastIdx = items.length - 1
        const lastItem = items[lastIdx]
        if (lastItem && lastItem.kind === "tool" && unresolvedToolIndices.has(lastIdx)) {
          items[lastIdx] = {
            ...lastItem,
            toolStatus: "running",
            startedAtMs: lastItem.startedAtMs ?? lastItem.createdAtMs ?? Date.now()
          }
        }
      }
      const harnessLabel = formatHarnessLabel(String(res.data.harness ?? "psionic-code"))
      const controlMode = resolvedControlMode
      const streamId = mintClientSortableId("sse")
      const openedStream = await invokeMobileBridgeRpc("transport.openSse", {
        streamId,
        hostId,
        path: "/api/event",
        query: { types: "catalog.updated" }
      })
        .then(() => streamId)
        .catch(() => undefined)
      return {
        hostId,
        catalogId,
        title: String(res.data.title ?? "Transcript"),
        subtitle: `${harnessLabel} on ${hostName}`,
        harnessLabel,
        controlMode,
        streamId: openedStream,
        items
      }
    }).pipe(
      Effect.match({
        onSuccess: (r) =>
          MobileMsg.CatalogSessionLoaded({
            hostId: r.hostId,
            catalogId: r.catalogId,
            title: r.title,
            subtitle: r.subtitle,
            harnessLabel: r.harnessLabel,
            controlMode: r.controlMode,
            streamId: r.streamId,
            items: [...r.items]
          }),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Could not load transcript")
          })
      })
    )
)

const ContinueCatalogCommand = Command.make(
  "psionic-mobile/ContinueCatalog",
  {
    args: {
      hostId: Schema.String,
      catalogId: Schema.String,
      prompt: Schema.optional(Schema.String),
      mode: Schema.optional(Schema.Literals(["native_resume", "psionic_fork"])),
      model: Schema.optional(Schema.String),
      prevStreamId: Schema.optional(Schema.String),
      priorItems: Schema.Array(Schema.Unknown),
      hosts: Schema.Array(Schema.Unknown)
    },
    mode: "switch"
  },
  ({ hostId, catalogId, prompt, mode, model, prevStreamId, priorItems, hosts }) =>
    Effect.tryPromise(async () => {
      if (prevStreamId) {
        await invokeMobileBridgeRpc("transport.closeSse", { streamId: prevStreamId }).catch(
          () => undefined
        )
      }
      const reqBody: Record<string, unknown> = {}
      if (prompt && prompt.trim()) {
        reqBody["prompt"] = prompt.trim()
      }
      if (mode) {
        reqBody["mode"] = mode
      }
      if (model && model.trim()) {
        reqBody["model"] = model.trim()
      }
      const contRes = await requestHostJson<{
        session?: { id?: string }
        message?: string
      }>(
        hostId,
        "POST",
        `/api/catalog/session/${encodeURIComponent(catalogId)}/continue`,
        {
          body: reqBody,
          timeoutMs: 10_000
        }
      )
      if (contRes.status === 409) {
        throw new Error(contRes.data?.message || "Session is active in terminal; use Fork or wait until idle")
      }
      const sessionId = contRes.data?.session?.id
      if (contRes.status !== 200 || !sessionId) {
        throw new Error(contRes.data?.message || "Could not continue transcript")
      }
      const loaded = await openLiveSessionView(
        hostId,
        sessionId,
        hosts as ReadonlyArray<PairedHostSummary>
      )
      const seedItems = priorItems as ReadonlyArray<TranscriptItemView>
      return loaded.items.length === 0 && seedItems.length > 0
        ? { ...loaded, items: [...seedItems] }
        : loaded
    }).pipe(
      Effect.match({
        onSuccess: (loaded) => toLiveSessionLoadedMsg(loaded),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Continuation failed")
          })
      })
    )
)

function extractCommandErrorMessage(err: unknown, fallback: string): string {
  return unwrapCommandErrorMessage(err, fallback)
}

const CloudLoginCommand = Command.make("psionic-mobile/CloudLogin", { mode: "switch" }, () =>
  Effect.tryPromise(async () => {
    const cloudAccount = await cloudAccountSource.loginWithWorkosPkce()
    const inbox = await fetchAllHostsInboxData()
    return {
      cloudAccount,
      hosts: [...inbox.hosts],
      liveSessions: [...inbox.liveSessions],
      catalogSessions: [...inbox.catalogSessions],
      mirroredSessions: [...inbox.mirroredSessions],
      cloudSandboxSessions: [...inbox.cloudSandboxSessions]
    }
  }).pipe(
    Effect.match({
      onSuccess: (r) => MobileMsg.CloudAccountUpdated(r),
      onFailure: (err) =>
        MobileMsg.OperationFailed({
          message: extractCommandErrorMessage(err, "Log in failed")
        })
    })
  )
)

const CloudLogoutCommand = Command.make("psionic-mobile/CloudLogout", { mode: "switch" }, () =>
  Effect.tryPromise(async () => {
    const cloudAccount = await cloudAccountSource.logout()
    const inbox = await fetchAllHostsInboxData()
    return {
      cloudAccount,
      hosts: [...inbox.hosts],
      liveSessions: [...inbox.liveSessions],
      catalogSessions: [...inbox.catalogSessions],
      mirroredSessions: [...inbox.mirroredSessions],
      cloudSandboxSessions: [...inbox.cloudSandboxSessions]
    }
  }).pipe(
    Effect.match({
      onSuccess: (r) => MobileMsg.CloudAccountUpdated(r),
      onFailure: (err) =>
        MobileMsg.OperationFailed({
          message: extractCommandErrorMessage(err, "Log out failed")
        })
    })
  )
)

const OpenMirroredSessionCommand = Command.make(
  "psionic-mobile/OpenMirroredSession",
  {
    args: {
      originHostId: Schema.String,
      originSessionId: Schema.String,
      prevStreamId: Schema.optional(Schema.String)
    },
    mode: "switch"
  },
  ({ originHostId, originSessionId, prevStreamId }) =>
    Effect.tryPromise(async () => {
      if (prevStreamId) {
        await invokeMobileBridgeRpc("transport.closeSse", { streamId: prevStreamId }).catch(
          () => undefined
        )
      }
      const detail = await cloudAccountSource.loadMirroredSessionDetail(
        originHostId,
        originSessionId
      )
      return {
        originHostId: detail.originHostId,
        originSessionId: detail.originSessionId,
        title: detail.title,
        hostName: detail.hostName,
        cwd: detail.cwd,
        model: detail.model || DEFAULT_CLOUD_MODEL,
        continuedConversationId: detail.continuedConversationId,
        items: [...mirrorItemsToTranscriptView(detail.items)]
      }
    }).pipe(
      Effect.match({
        onSuccess: (r) => MobileMsg.MirroredSessionLoaded(r),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: extractCommandErrorMessage(err, "Could not load mirrored thread")
          })
      })
    )
)

const ContinueInCloudCommand = Command.make(
  "psionic-mobile/ContinueInCloud",
  {
    args: {
      originHostId: Schema.String,
      originSessionId: Schema.String,
      title: Schema.String,
      cwd: Schema.String,
      model: Schema.String,
      prevStreamId: Schema.optional(Schema.String)
    },
    mode: "switch"
  },
  ({ originHostId, originSessionId, title, cwd, model, prevStreamId }) =>
    Effect.tryPromise(async () => {
      if (prevStreamId) {
        await invokeMobileBridgeRpc("transport.closeSse", { streamId: prevStreamId }).catch(
          () => undefined
        )
      }
      let draftPrompt = ""
      if (typeof document !== "undefined") {
        const textarea = document.getElementById("pm-composer-input") as HTMLTextAreaElement | null
        draftPrompt = textarea?.value.trim() ?? ""
        if (textarea && draftPrompt.length > 0) {
          textarea.value = ""
        }
      }
      const res = await cloudAccountSource.continueInCloud({
        originHostId,
        originSessionId,
        prompt: draftPrompt || undefined,
        model
      })
      return {
        conversationId: res.conversationId,
        title,
        subtitle: "Cloud sandbox",
        cwd: cwd || "cloud-sandbox",
        model: model && !model.startsWith("local/") ? model : DEFAULT_CLOUD_MODEL,
        items: [...mirrorItemsToTranscriptView(res.items)]
      }
    }).pipe(
      Effect.match({
        onSuccess: (r) => MobileMsg.CloudSandboxLoaded(r),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: extractCommandErrorMessage(err, "Continue in Cloud failed")
          })
      })
    )
)

const OpenCloudSandboxCommand = Command.make(
  "psionic-mobile/OpenCloudSandbox",
  {
    args: {
      conversationId: Schema.String,
      title: Schema.String,
      cwd: Schema.String,
      model: Schema.String,
      seedItems: Schema.optional(Schema.Array(Schema.Unknown)),
      prevStreamId: Schema.optional(Schema.String)
    },
    mode: "switch"
  },
  ({ conversationId, title, cwd, model, seedItems, prevStreamId }) =>
    Effect.tryPromise(async () => {
      if (prevStreamId) {
        await invokeMobileBridgeRpc("transport.closeSse", { streamId: prevStreamId }).catch(
          () => undefined
        )
      }
      return {
        conversationId,
        title,
        subtitle: "Cloud sandbox",
        cwd: cwd || "cloud-sandbox",
        model: model && !model.startsWith("local/") ? model : DEFAULT_CLOUD_MODEL,
        items: seedItems ? [...seedItems] : []
      }
    }).pipe(
      Effect.match({
        onSuccess: (r) => MobileMsg.CloudSandboxLoaded(r),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Could not open Cloud thread")
          })
      })
    )
)

const SubmitComposerCommand = Command.make(
  "psionic-mobile/SubmitComposer",
  {
    args: {
      selectionKind: Schema.Literals(["none", "live", "catalog", "cloud_mirror", "cloud_sandbox"]),
      activeHostId: Schema.optional(Schema.String),
      activeSessionId: Schema.optional(Schema.String),
      activeCatalogId: Schema.optional(Schema.String),
      activeOriginHostId: Schema.optional(Schema.String),
      activeOriginSessionId: Schema.optional(Schema.String),
      activeCloudConversationId: Schema.optional(Schema.String),
      activeCloudCwd: Schema.optional(Schema.String),
      activeTitle: Schema.String,
      activeModel: Schema.String,
      activeReasoningEffort: Schema.String,
      activePermissionMode: Schema.String,
      priorItems: Schema.Array(Schema.Unknown),
      selectedHostFilter: Schema.String,
      hosts: Schema.Array(Schema.Unknown),
      draftAttachments: Schema.Array(Schema.Unknown),
      composerDraft: Schema.optional(Schema.String),
      uiMode: Schema.optional(MobileUiModeSchema)
    },
    mode: "switch"
  },
  ({
    selectionKind,
    activeHostId,
    activeSessionId,
    activeCatalogId,
    activeOriginHostId,
    activeOriginSessionId,
    activeCloudConversationId,
    activeCloudCwd,
    activeTitle,
    activeModel,
    activeReasoningEffort,
    activePermissionMode,
    priorItems,
    selectedHostFilter,
    hosts,
    draftAttachments,
    composerDraft,
    uiMode
  }) => {
    let restoredDraftOnError: string | undefined
    return Effect.tryPromise(async () => {
      // Uncontrolled DOM textarea was already captured & cleared synchronously in SubmitComposerRequested.
      let rawTextareaValue = composerDraft ?? ""
      if (!rawTextareaValue && typeof document !== "undefined") {
        const textareaEl = document.getElementById("pm-composer-input") as HTMLTextAreaElement | null
        rawTextareaValue = textareaEl?.value ?? ""
        if (textareaEl && rawTextareaValue.trim().length > 0) {
          textareaEl.value = ""
          if (textareaEl.style) {
            textareaEl.style.height = `${computeComposerTextareaHeightPx("")}px`
          }
        }
      }
      const prompt = rawTextareaValue.trim()
      const restoreDraftText = (): void => {
        if (rawTextareaValue.length === 0) return
        restoredDraftOnError = rawTextareaValue
        if (typeof document !== "undefined") {
          const textareaEl = document.getElementById("pm-composer-input") as HTMLTextAreaElement | null
          if (textareaEl) {
            const typedSinceSubmit = textareaEl.value ?? ""
            const merged =
              typedSinceSubmit.trim().length > 0
                ? `${rawTextareaValue}\n${typedSinceSubmit}`
                : rawTextareaValue
            textareaEl.value = merged
            if (textareaEl.style) {
              textareaEl.style.height = `${computeComposerTextareaHeightPx(merged)}px`
            }
            restoredDraftOnError = merged
          }
        }
      }
      const isZeratulMode = uiMode === "zeratul"
      const effectiveModel = isZeratulMode ? ZERATUL_MODE_MODEL_ID : activeModel
      const effectiveEffort = isZeratulMode ? ZERATUL_MODE_REASONING_EFFORT : activeReasoningEffort
      const wirePermissionMode = isZeratulMode
        ? ZERATUL_MODE_PERMISSION_WIRE
        : uiPermissionToWire(wirePermissionToUi(activePermissionMode))
      const pickedAttachments = draftAttachments as ReadonlyArray<MobilePickedAttachment>
      if (!prompt && pickedAttachments.length === 0) {
        return MobileMsg.PromptQueued()
      }

      if (
        (selectionKind === "cloud_mirror" || selectionKind === "cloud_sandbox") &&
        pickedAttachments.length > 0
      ) {
        restoreDraftText()
        throw new Error("Attachments require a paired computer thread")
      }

      if (selectionKind === "cloud_mirror" && activeOriginHostId && activeOriginSessionId) {
        scrollTracker.followTailNow()
        const cont = await cloudAccountSource.continueInCloud({
          originHostId: activeOriginHostId,
          originSessionId: activeOriginSessionId,
          prompt,
          model: activeModel
        })
        return MobileMsg.CloudSandboxLoaded({
          conversationId: cont.conversationId,
          title: activeTitle,
          subtitle: "Cloud sandbox",
          cwd: activeCloudCwd ?? "cloud-sandbox",
          model: activeModel && !isLocalOrZeratulModel(activeModel) ? activeModel : DEFAULT_CLOUD_MODEL,
          items: [...mirrorItemsToTranscriptView(cont.items)]
        })
      }

      if (selectionKind === "cloud_sandbox" && activeCloudConversationId) {
        scrollTracker.followTailNow()
        const history = transcriptViewToMirrorItems(
          priorItems as ReadonlyArray<TranscriptItemView>
        )
        const turnRes = await cloudAccountSource.sendCloudSandboxPrompt({
          conversationId: activeCloudConversationId,
          historyItems: history,
          prompt,
          model: activeModel,
          cwd: activeCloudCwd
        })
        return MobileMsg.CloudSandboxLoaded({
          conversationId: activeCloudConversationId,
          title: activeTitle,
          subtitle: "Cloud sandbox",
          cwd: activeCloudCwd ?? "cloud-sandbox",
          model: activeModel && !isLocalOrZeratulModel(activeModel) ? activeModel : DEFAULT_CLOUD_MODEL,
          items: [...mirrorItemsToTranscriptView(turnRes.items)]
        })
      }

      let typedHosts = hosts as ReadonlyArray<PairedHostSummary>
      const connectedHost = typedHosts.find((h) => h.reachability === "connected")
      const resolvedActiveHost = activeHostId
        ? typedHosts.find((h) => h.hostId === activeHostId)
        : undefined
      const preferredActiveHostId =
        selectionKind === "none" &&
        resolvedActiveHost &&
        resolvedActiveHost.reachability !== "connected" &&
        connectedHost
          ? connectedHost.hostId
          : activeHostId
      const connectedHosts = typedHosts.filter((h) => h.reachability === "connected")
      let routedHostId: string | undefined
      if (
        selectionKind === "none" &&
        !preferredActiveHostId &&
        selectedHostFilter === "all" &&
        connectedHosts.length > 1 &&
        prompt.trim().length > 0
      ) {
        const routed = await resolveOfflineSessionIntentRoute(prompt, connectedHosts).catch(
          () => undefined
        )
        if (routed && connectedHosts.some((h) => h.hostId === routed.selectedId)) {
          routedHostId = routed.selectedId
        }
      }
      let targetHostId =
        preferredActiveHostId ??
        (selectedHostFilter !== "all" ? selectedHostFilter : undefined) ??
        routedHostId ??
        connectedHost?.hostId ??
        typedHosts[0]?.hostId
      if (!targetHostId) {
        restoreDraftText()
        throw new Error("Pair a computer first")
      }
      let targetHost = typedHosts.find((h) => h.hostId === targetHostId)
      if (!targetHost || targetHost.reachability !== "connected") {
        // Re-race live routes (LAN + Tailscale) before rejecting on stale cached reachability
        // (e.g. phone just switched from Wi-Fi to 5G+ or woke from sleep).
        const raced = await invokeMobileBridgeRpc("hosts.race", { hostId: targetHostId }).catch(
          () => undefined
        )
        if (raced?.hosts && raced.hosts.length > 0) {
          typedHosts = raced.hosts
          targetHost = typedHosts.find((h) => h.hostId === targetHostId) ?? targetHost
        }
      }
      if (targetHost?.reachability === "offline" && selectionKind === "none") {
        const livePeers = typedHosts.filter((h) => h.reachability === "connected")
        if (livePeers.length > 0) {
          const fallbackRoute = await resolveOfflineSessionIntentRoute(prompt, livePeers).catch(
            () => undefined
          )
          const alt = livePeers.find((h) => h.hostId === fallbackRoute?.selectedId) ?? livePeers[0]
          if (alt) {
            targetHostId = alt.hostId
            targetHost = alt
          }
        }
      }
      const targetHostName = (targetHost?.displayName ?? "Computer").replace(/\.local$/i, "")
      if (targetHost?.reachability === "auth_expired") {
        restoreDraftText()
        throw new Error(
          isZeratulMode
            ? `${targetHostName} needs re-pairing — open Menu to pair`
            : `${targetHostName} needs re-pairing in Hosts`
        )
      }
      if (targetHost?.reachability === "offline") {
        restoreDraftText()
        throw new Error(
          isZeratulMode
            ? `${targetHostName} is offline — open Menu to reconnect`
            : `${targetHostName} is offline — check Tailscale or reconnect in Hosts`
        )
      }

      if (
        !isZeratulMode &&
        pickedAttachments.length === 0 &&
        prompt.startsWith("/") &&
        !/\s/.test(prompt.trim())
      ) {
        const slash = prompt.trim().toLowerCase()
        if (slash === "/zeratul") {
          return MobileMsg.ConfigureModelRequested({ modelId: PSIONIC_ZERATUL_MODEL_ID })
        }
        if (slash === "/diff") {
          return MobileMsg.OpenDiffDrawerRequested({ focusFile: undefined, scope: "all" })
        }
        if (slash === "/diff-summary") {
          return MobileMsg.RequestOfflineDiffSummary()
        }
        if (slash === "/recap") {
          return MobileMsg.RequestThreadRecap()
        }
        if (slash === "/files" || slash === "/git" || slash === "/terminal") {
          const panel: MobileThreadPanel =
            slash === "/files" ? "files" : slash === "/git" ? "git" : "terminal"
          return MobileMsg.OpenThreadControlsRequested({ panel })
        }
        if (
          selectionKind === "live" &&
          activeSessionId &&
          (slash === "/compact" || slash === "/clear" || slash === "/rewind")
        ) {
          if (slash === "/rewind") {
            await requestHostJson(
              targetHostId,
              "POST",
              `/api/session/${encodeURIComponent(activeSessionId)}/rewind`,
              { body: { turns: 1 }, timeoutMs: 8_000 }
            )
          } else {
            await requestHostJson(
              targetHostId,
              "POST",
              `/api/session/${encodeURIComponent(activeSessionId)}/command`,
              { body: { command: slash.slice(1) }, timeoutMs: 10_000 }
            )
          }
          const reloaded = await openLiveSessionView(targetHostId, activeSessionId, typedHosts)
          return toLiveSessionLoadedMsg(reloaded)
        }
      }

      if (selectionKind === "catalog" && activeCatalogId) {
        const continueBody: Record<string, unknown> = {
          ...(pickedAttachments.length === 0 && prompt ? { prompt } : {}),
          ...(activeModel && activeModel.trim().length > 0 ? { model: activeModel.trim() } : {})
        }
        const contRes = await requestHostJson<{
          session?: { id?: string }
          message?: string
          error?: string
        }>(
          targetHostId,
          "POST",
          `/api/catalog/session/${encodeURIComponent(activeCatalogId)}/continue`,
          {
            body: continueBody,
            timeoutMs: 10_000
          }
        )
        const newSessionId = contRes.data?.session?.id
        if (contRes.status < 200 || contRes.status >= 300 || !newSessionId) {
          restoreDraftText()
          const serverMessage =
            (typeof contRes.data?.message === "string" && contRes.data.message.trim()) ||
            (typeof contRes.data?.error === "string" && contRes.data.error.trim()) ||
            (contRes.status === 409
              ? "Session is active in terminal; use Fork or wait until idle"
              : "Failed to continue session")
          throw new Error(serverMessage)
        }
        if (pickedAttachments.length > 0) {
          outboxQueue.enqueue({
            hostId: targetHostId,
            sessionId: newSessionId,
            prompt,
            attachments: pickedAttachments,
            permissionMode: wirePermissionMode,
            reasoningEffort: activeReasoningEffort
          })
        }
        const loaded = await openLiveSessionView(targetHostId, newSessionId, typedHosts)
        return toLiveSessionLoadedMsg(loaded)
      }

      let sessionId = activeSessionId
      let openedFresh = false
      const sessionTitle = (prompt || pickedAttachments[0]?.fileName || "Mobile thread").slice(
        0,
        48
      )
      let resolvedOutboxModel = effectiveModel
      if (selectionKind !== "live" || !sessionId) {
        const mintedId = mintClientSortableId("ses")
        let created: {
          readonly status: number
          readonly data?: { id?: string; error?: string; message?: string } | undefined
          readonly rawBody: string
        }
        try {
          const outcome = await postSessionWithCloudPq4aFallback<{
            id?: string
            error?: string
            message?: string
          }>(
            targetHostId,
            {
              sessionID: mintedId,
              title: sessionTitle,
              model: effectiveModel,
              reasoningEffort: effectiveEffort,
              permissionMode: wirePermissionMode
            },
            effectiveModel,
            isLocalOrZeratulModel(effectiveModel) ? 60_000 : 12_000
          )
          created = outcome.res
          if (outcome.fellBackToCloudPq4a) {
            resolvedOutboxModel = OPENAGENTS_PQ4A_CONFIDENTIAL_MODEL_ID
          }
        } catch (err) {
          restoreDraftText()
          const detail = extractCommandErrorMessage(err, "Connection failed")
          throw new Error(`Could not start thread on ${targetHostName}: ${detail}`)
        }
        if (created.status < 200 || created.status >= 300) {
          restoreDraftText()
          const detail =
            (typeof created.data?.message === "string" && created.data.message.trim()) ||
            (typeof created.data?.error === "string" && created.data.error.trim()) ||
            `HTTP ${created.status}`
          throw new Error(`Could not start thread on ${targetHostName}: ${detail}`)
        }
        sessionId = created.data?.id ?? mintedId
        openedFresh = true
      }

      scrollTracker.followTailNow()
      outboxQueue.enqueue({
        hostId: targetHostId,
        sessionId,
        prompt,
        attachments: pickedAttachments,
        permissionMode: wirePermissionMode,
        reasoningEffort: effectiveEffort,
        sessionTitle,
        ...(resolvedOutboxModel.trim().length > 0 ? { model: resolvedOutboxModel.trim() } : {})
      })

      if (openedFresh) {
        const loaded = await openLiveSessionView(targetHostId, sessionId, typedHosts)
        return toLiveSessionLoadedMsg(loaded)
      }
      return MobileMsg.PromptQueued()
    }).pipe(
      Effect.orElseSucceed((err) =>
        MobileMsg.OperationFailed({
          message: extractCommandErrorMessage(err, "Could not send message"),
          ...(restoredDraftOnError !== undefined ? { restoredDraft: restoredDraftOnError } : {})
        })
      )
    )
  }
)

const AbortTurnCommand = Command.make(
  "psionic-mobile/AbortTurn",
  { args: { hostId: Schema.String, sessionId: Schema.String }, mode: "switch" },
  ({ hostId, sessionId }) =>
    Effect.tryPromise(async () => {
      await requestHostJson(
        hostId,
        "POST",
        `/api/session/${encodeURIComponent(sessionId)}/abort`,
        { body: { reason: "Stopped from mobile" }, timeoutMs: 6_000 }
      )
    }).pipe(
      Effect.match({
        onSuccess: () => MobileMsg.OutboxUpdated(),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Could not stop turn")
          })
      })
    )
)

const FetchSessionDiffsCommand = Command.make(
  "psionic-mobile/FetchSessionDiffs",
  {
    args: {
      hostId: Schema.String,
      sessionId: Schema.String,
      scope: MobileDiffScopeSchema,
      fallbackDiffs: Schema.Array(Schema.Unknown)
    },
    mode: "switch"
  },
  ({ hostId, sessionId, scope, fallbackDiffs }) =>
    Effect.tryPromise(async () => {
      const res = await requestHostJson<{ branch?: string; diffs?: unknown }>(
        hostId,
        "GET",
        `/api/session/${encodeURIComponent(sessionId)}/diff`,
        {
          query: { scope },
          timeoutMs: 6_000
        }
      )
      if (res.status === 200) {
        const parsed = parseDiffsArray(res.data?.diffs)
        return {
          sessionId,
          branch: typeof res.data?.branch === "string" ? res.data.branch : undefined,
          diffs: parsed.length > 0 || scope === "uncommitted" ? [...parsed] : [...fallbackDiffs]
        }
      }
      return {
        sessionId,
        branch: undefined,
        diffs: scope === "uncommitted" ? [] : [...fallbackDiffs]
      }
    }).pipe(
      Effect.match({
        onSuccess: (r) => MobileMsg.SessionDiffsLoaded(r),
        onFailure: () =>
          MobileMsg.SessionDiffsLoaded({
            sessionId,
            branch: undefined,
            diffs: scope === "uncommitted" ? [] : [...fallbackDiffs]
          })
      })
    )
)

const SettleApprovalCommand = Command.make(
  "psionic-mobile/SettleApproval",
  {
    args: {
      hostId: Schema.String,
      sessionId: Schema.String,
      approvalId: Schema.String,
      decision: ApprovalDecisionChoiceSchema,
      cardKind: ApprovalCardKindSchema,
      approval: Schema.optional(Schema.Unknown),
      questionSelections: Schema.Record(Schema.String, Schema.Array(Schema.String))
    },
    mode: "switch"
  },
  ({ hostId, sessionId, approvalId, decision, cardKind, approval, questionSelections }) =>
    Effect.tryPromise(async () => {
      const body: Record<string, unknown> = {
        decision,
        source: "psionic-mobile"
      }

      if (cardKind === "question" && decision === "allow" && approval !== undefined) {
        const apprView = approval as LiveApprovalView
        const questions = parseQuestionApprovalSpec(apprView)
        const answers = buildQuestionAnswersPayload(
          approvalId,
          questions,
          questionSelections,
          (qIdx) => {
            if (typeof document === "undefined") return ""
            const inputEl = document.getElementById(
              `pm-question-other-${approvalId}-${qIdx}`
            ) as HTMLInputElement | null
            return inputEl?.value ?? ""
          }
        )
        body["answers"] = answers
      } else if (cardKind === "permission" && decision === "deny" && typeof document !== "undefined") {
        const denyEl = document.getElementById(`pm-deny-feedback-${approvalId}`) as
          | HTMLInputElement
          | HTMLTextAreaElement
          | null
        const denyFeedback = denyEl?.value.trim() ?? ""
        if (denyFeedback.length > 0) {
          body["feedback"] = denyFeedback
          body["reason"] = denyFeedback
        }
        if (denyEl) {
          denyEl.value = ""
        }
      } else if (cardKind === "plan" && typeof document !== "undefined") {
        const fbEl = document.getElementById(`pm-plan-feedback-${approvalId}`) as
          | HTMLInputElement
          | HTMLTextAreaElement
          | null
        const feedback = fbEl?.value.trim() ?? ""
        if (feedback.length > 0) {
          body["feedback"] = feedback
        }
        if (fbEl) {
          fbEl.value = ""
        }
      }

      const res = await requestHostJson(
        hostId,
        "POST",
        `/api/session/${encodeURIComponent(sessionId)}/approval/${encodeURIComponent(approvalId)}`,
        {
          body,
          timeoutMs: 6_000
        }
      )
      if (res.status === 409) {
        return { approvalId, alreadyHandled: true }
      }
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`Approval failed (${res.status})`)
      }
      void invokeMobileBridgeRpc("device.haptic", {
        style: decision === "deny" ? "heavy" : "medium"
      }).catch(() => undefined)
      return { approvalId, alreadyHandled: false }
    }).pipe(
      Effect.match({
        onSuccess: (r) => MobileMsg.ApprovalSettled(r),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Approval failed")
          })
      })
    )
)

const DEFAULT_TRANSCRIPT_VISIBLE_LIMIT = 60

const PreserveEarlierScrollCommand = Command.make(
  "psionic-mobile/PreserveEarlierScroll",
  {
    args: Schema.Struct({ prevScrollHeight: Schema.Number, prevScrollTop: Schema.Number }),
    mode: "switch"
  },
  ({ prevScrollHeight, prevScrollTop }) =>
    Effect.sync(() => {
      if (typeof document !== "undefined" && typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => {
          const el = document.getElementById("pm-thread-scroll")
          if (!el) return
          const delta = el.scrollHeight - prevScrollHeight
          if (delta > 0) {
            scrollTracker.holdProgrammaticScroll()
            el.scrollTop = prevScrollTop + delta
          }
        })
      }
      return MobileMsg.OutboxUpdated()
    })
)

const CopyAssistantMessageCommand = Command.make(
  "psionic-mobile/CopyAssistantMessage",
  {
    args: Schema.Struct({ itemId: Schema.String, text: Schema.String }),
    mode: "switch"
  },
  ({ itemId, text }) =>
    Effect.tryPromise(async () => {
      let copied = false
      if (
        typeof navigator !== "undefined" &&
        typeof navigator.clipboard?.writeText === "function"
      ) {
        try {
          await navigator.clipboard.writeText(text)
          copied = true
        } catch {
          copied = false
        }
      }
      if (!copied && typeof document !== "undefined" && document.body) {
        try {
          const ta = document.createElement("textarea")
          ta.value = text
          ta.setAttribute("readonly", "")
          ta.style.position = "fixed"
          ta.style.opacity = "0"
          document.body.appendChild(ta)
          ta.select()
          document.execCommand("copy")
          document.body.removeChild(ta)
        } catch {
          // Best-effort clipboard fallback
        }
      }
      await new Promise((r) => setTimeout(r, 1_500))
      return MobileMsg.ClearCopiedAssistantBadge({ itemId })
    }).pipe(Effect.catch(() => Effect.succeed(MobileMsg.ClearCopiedAssistantBadge({ itemId }))))
)

const ScrollThreadBottomCommand = Command.make(
  "psionic-mobile/ScrollThreadBottom",
  { mode: "switch" },
  () =>
    Effect.sync(() => {
      if (typeof document !== "undefined") {
        threadTailScroller.requestSettleToBottom(() => document.getElementById("pm-thread-scroll"))
      }
      return MobileMsg.OutboxUpdated()
    })
)

const FetchRecentWorkspacesCommand = Command.make(
  "psionic-mobile/FetchRecentWorkspaces",
  { args: { hostId: Schema.String }, mode: "switch" },
  ({ hostId }) =>
    Effect.tryPromise(async () => {
      const res = await requestHostJson<{
        defaultCwd?: string
        workspaces?: ReadonlyArray<Record<string, unknown>>
      }>(hostId, "GET", "/api/workspace/recent", {
        query: { limit: "20" },
        timeoutMs: 8_000
      })
      const defaultCwd = typeof res.data?.defaultCwd === "string" ? res.data.defaultCwd : ""
      const workspaces: Array<MobileWorkspaceSummary> = []
      if (res.status === 200 && Array.isArray(res.data?.workspaces)) {
        for (const item of res.data.workspaces) {
          if (typeof item["path"] !== "string" || item["path"].length === 0) continue
          workspaces.push({
            path: item["path"],
            name: typeof item["name"] === "string" ? item["name"] : item["path"],
            ...(typeof item["branch"] === "string" ? { branch: item["branch"] } : {}),
            isWorktree: item["isWorktree"] === true,
            updatedAt: typeof item["updatedAt"] === "string" ? item["updatedAt"] : ""
          })
        }
      }
      return { hostId, defaultCwd, workspaces }
    }).pipe(
      Effect.match({
        onSuccess: (r) =>
          MobileMsg.RecentWorkspacesLoaded({
            hostId: r.hostId,
            defaultCwd: r.defaultCwd,
            workspaces: [...r.workspaces]
          }),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Could not load workspaces")
          })
      })
    )
)

const ConfigureSessionCommand = Command.make(
  "psionic-mobile/ConfigureSession",
  {
    args: {
      hostId: Schema.String,
      sessionId: Schema.String,
      model: Schema.optional(Schema.String),
      reasoningEffort: Schema.optional(MobileReasoningEffortSchema),
      permissionMode: Schema.optional(MobileUiPermissionModeSchema),
      fallbackModel: Schema.String,
      fallbackEffort: MobileReasoningEffortSchema,
      fallbackMode: MobileUiPermissionModeSchema
    },
    mode: "switch"
  },
  ({
    hostId,
    sessionId,
    model,
    reasoningEffort,
    permissionMode,
    fallbackModel,
    fallbackEffort,
    fallbackMode
  }) =>
    Effect.tryPromise(async () => {
      const body: Record<string, unknown> = {}
      if (model !== undefined) body["model"] = model
      if (reasoningEffort !== undefined) body["reasoningEffort"] = reasoningEffort
      if (permissionMode !== undefined) body["permissionMode"] = uiPermissionToWire(permissionMode)
      const res = await requestHostJson<Record<string, unknown>>(
        hostId,
        "POST",
        `/api/session/${encodeURIComponent(sessionId)}/config`,
        { body, timeoutMs: isLocalOrZeratulModel(model) ? 30_000 : 10_000 }
      )
      if (res.status === 404 || res.status === 410) {
        // Stale/deleted session ID on host: detach back to clean armed Thread so next send creates a live session.
        return {
          sessionId,
          model: model ?? fallbackModel,
          reasoningEffort: reasoningEffort ?? fallbackEffort,
          permissionMode: permissionMode ?? fallbackMode,
          staleSessionDetached: true
        }
      }
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`Session config failed (${res.status})`)
      }
      const d = res.data ?? {}
      return {
        sessionId,
        model:
          typeof d["model"] === "string" && d["model"].trim().length > 0
            ? d["model"].trim()
            : (model ?? fallbackModel),
        reasoningEffort:
          typeof d["reasoningEffort"] === "string"
            ? normalizeReasoningEffort(d["reasoningEffort"])
            : (reasoningEffort ?? fallbackEffort),
        permissionMode:
          typeof d["permissionMode"] === "string"
            ? wirePermissionToUi(d["permissionMode"])
            : (permissionMode ?? fallbackMode)
      }
    }).pipe(
      Effect.match({
        onSuccess: (r) => MobileMsg.SessionConfigUpdated(r),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Could not update thread settings")
          })
      })
    )
)

const FetchSessionFsListCommand = Command.make(
  "psionic-mobile/FetchSessionFsList",
  {
    args: {
      hostId: Schema.String,
      sessionId: Schema.String,
      path: Schema.String
    },
    mode: "switch"
  },
  ({ hostId, sessionId, path: reqPath }) =>
    Effect.tryPromise(async () => {
      const res = await requestHostJson<{
        path?: string
        entries?: ReadonlyArray<Record<string, unknown>>
        message?: string
      }>(hostId, "GET", `/api/session/${encodeURIComponent(sessionId)}/fs/list`, {
        query: reqPath.length > 0 ? { path: reqPath } : {},
        timeoutMs: 8_000
      })
      if (res.status !== 200) {
        throw new Error(res.data?.message ?? `Could not list files (${res.status})`)
      }
      const entries: Array<MobileFsItem> = []
      for (const raw of res.data?.entries ?? []) {
        if (typeof raw["name"] !== "string" || typeof raw["path"] !== "string") continue
        entries.push({
          name: raw["name"],
          path: raw["path"],
          kind: raw["kind"] === "dir" ? "dir" : "file",
          ...(typeof raw["size"] === "number" ? { size: raw["size"] } : {})
        })
      }
      return {
        sessionId,
        path: typeof res.data?.path === "string" ? res.data.path : reqPath,
        entries
      }
    }).pipe(
      Effect.match({
        onSuccess: (r) =>
          MobileMsg.SessionFsListLoaded({
            sessionId: r.sessionId,
            path: r.path,
            entries: [...r.entries]
          }),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Could not list workspace files")
          })
      })
    )
)

const FetchSessionFsReadCommand = Command.make(
  "psionic-mobile/FetchSessionFsRead",
  {
    args: {
      hostId: Schema.String,
      sessionId: Schema.String,
      path: Schema.String
    },
    mode: "switch"
  },
  ({ hostId, sessionId, path: reqPath }) =>
    Effect.tryPromise(async () => {
      const res = await requestHostJson<{
        path?: string
        content?: string
        byteLength?: number
        totalBytes?: number
        truncated?: boolean
        message?: string
      }>(hostId, "GET", `/api/session/${encodeURIComponent(sessionId)}/fs/read`, {
        query: { path: reqPath, maxBytes: "262144" },
        timeoutMs: 8_000
      })
      if (res.status !== 200 || typeof res.data?.content !== "string") {
        throw new Error(res.data?.message ?? `Could not read file (${res.status})`)
      }
      const preview: MobileFileReadPreview = {
        path: typeof res.data.path === "string" ? res.data.path : reqPath,
        content: res.data.content,
        byteLength:
          typeof res.data.byteLength === "number" ? res.data.byteLength : res.data.content.length,
        totalBytes:
          typeof res.data.totalBytes === "number" ? res.data.totalBytes : res.data.content.length,
        truncated: res.data.truncated === true
      }
      return { sessionId, preview }
    }).pipe(
      Effect.match({
        onSuccess: (r) => MobileMsg.SessionFsReadLoaded(r),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Could not open file")
          })
      })
    )
)

const FetchSessionGitStatusCommand = Command.make(
  "psionic-mobile/FetchSessionGitStatus",
  {
    args: { hostId: Schema.String, sessionId: Schema.String },
    mode: "switch"
  },
  ({ hostId, sessionId }) =>
    Effect.tryPromise(async () => {
      const res = await requestHostJson<{
        isRepo?: boolean
        branch?: string
        ahead?: number
        behind?: number
        entries?: ReadonlyArray<Record<string, unknown>>
      }>(hostId, "GET", `/api/session/${encodeURIComponent(sessionId)}/git/status`, {
        timeoutMs: 8_000
      })
      if (res.status !== 200 || !res.data) {
        throw new Error(`Could not fetch git status (${res.status})`)
      }
      const status: MobileGitStatusView = {
        isRepo: res.data.isRepo === true,
        branch: typeof res.data.branch === "string" ? res.data.branch : "",
        ahead: typeof res.data.ahead === "number" ? res.data.ahead : 0,
        behind: typeof res.data.behind === "number" ? res.data.behind : 0,
        entries: (res.data.entries ?? [])
          .filter((e) => typeof e["path"] === "string")
          .map((e) => ({
            path: String(e["path"]),
            indexStatus: String(e["indexStatus"] ?? "."),
            worktreeStatus: String(e["worktreeStatus"] ?? ".")
          }))
      }
      return { sessionId, status }
    }).pipe(
      Effect.match({
        onSuccess: (r) => MobileMsg.SessionGitStatusLoaded(r),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Could not load git status")
          })
      })
    )
)

const FetchSessionPtyCommand = Command.make(
  "psionic-mobile/FetchSessionPty",
  {
    args: { hostId: Schema.String, sessionId: Schema.String },
    mode: "switch"
  },
  ({ hostId, sessionId }) =>
    Effect.tryPromise(async () => {
      const res = await requestHostJson<{
        output?: string
        nextOffset?: number
        exitCode?: number
        running?: boolean
      }>(hostId, "GET", `/api/session/${encodeURIComponent(sessionId)}/pty`, {
        query: { after: "0" },
        timeoutMs: 8_000
      })
      return {
        sessionId,
        output: typeof res.data?.output === "string" ? res.data.output : "",
        nextOffset: typeof res.data?.nextOffset === "number" ? res.data.nextOffset : 0,
        exitCode: typeof res.data?.exitCode === "number" ? res.data.exitCode : undefined,
        running: res.data?.running === true
      }
    }).pipe(
      Effect.match({
        onSuccess: (r) => MobileMsg.SessionPtyLoaded(r),
        onFailure: () =>
          MobileMsg.SessionPtyLoaded({
            sessionId,
            output: "",
            nextOffset: 0,
            exitCode: undefined,
            running: false
          })
      })
    )
)

const ExecuteSessionPtyCommand = Command.make(
  "psionic-mobile/ExecuteSessionPty",
  {
    args: {
      hostId: Schema.String,
      sessionId: Schema.String
    },
    mode: "switch"
  },
  ({ hostId, sessionId }) =>
    Effect.tryPromise(async () => {
      let command = ""
      if (typeof document !== "undefined") {
        const input = document.getElementById("pm-pty-command-input") as HTMLInputElement | null
        command = input?.value.trim() ?? ""
        if (input && command.length > 0) {
          input.value = ""
        }
      }
      if (!command) {
        const snap = await requestHostJson<{
          output?: string
          nextOffset?: number
          exitCode?: number
          running?: boolean
        }>(hostId, "GET", `/api/session/${encodeURIComponent(sessionId)}/pty`, {
          query: { after: "0" },
          timeoutMs: 6_000
        })
        return {
          sessionId,
          output: typeof snap.data?.output === "string" ? snap.data.output : "",
          nextOffset: typeof snap.data?.nextOffset === "number" ? snap.data.nextOffset : 0,
          exitCode: typeof snap.data?.exitCode === "number" ? snap.data.exitCode : undefined,
          running: snap.data?.running === true
        }
      }
      const res = await requestHostJson<{
        output?: string
        nextOffset?: number
        exitCode?: number
        running?: boolean
        message?: string
      }>(hostId, "POST", `/api/session/${encodeURIComponent(sessionId)}/pty`, {
        body: { command, after: 0, timeoutMs: 20_000 },
        timeoutMs: 25_000
      })
      if (res.status < 200 || res.status >= 300) {
        throw new Error(res.data?.message ?? `Command failed (${res.status})`)
      }
      return {
        sessionId,
        output: typeof res.data?.output === "string" ? res.data.output : "",
        nextOffset: typeof res.data?.nextOffset === "number" ? res.data.nextOffset : 0,
        exitCode: typeof res.data?.exitCode === "number" ? res.data.exitCode : undefined,
        running: res.data?.running === true
      }
    }).pipe(
      Effect.match({
        onSuccess: (r) => MobileMsg.SessionPtyLoaded(r),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Terminal command failed")
          })
      })
    )
)

const UpdateComposerAutocompleteCommand = Command.make(
  "psionic-mobile/UpdateComposerAutocomplete",
  {
    args: {
      activeHostId: Schema.optional(Schema.String),
      activeSessionId: Schema.optional(Schema.String),
      cachedFiles: Schema.Array(Schema.String),
      cachedSessionId: Schema.optional(Schema.String),
      inputValue: Schema.optional(Schema.String),
      cursorOffset: Schema.optional(Schema.Number)
    },
    mode: "switch"
  },
  ({ activeHostId, activeSessionId, cachedFiles, cachedSessionId, inputValue, cursorOffset }) =>
    Effect.tryPromise(async () => {
      const ta =
        typeof document !== "undefined"
          ? (document.getElementById("pm-composer-input") as HTMLTextAreaElement | null)
          : null
      const resolvedValue = ta && typeof ta.value === "string" ? ta.value : (inputValue ?? "")
      const resolvedCursor =
        ta && typeof ta.selectionStart === "number"
          ? ta.selectionStart
          : (cursorOffset ?? resolvedValue.length)
      const trigger = extractComposerTrigger(resolvedValue, resolvedCursor)
      if (!trigger) {
        return { items: [], workspaceFiles: undefined, workspaceFilesSessionId: undefined }
      }

      if (trigger.kind === "slash") {
        const commandStrings = MOBILE_SLASH_COMMANDS.map((c) => c.command)
        const ranked = await rankFuzzyCandidates(commandStrings, trigger.query, 7)
        const items: Array<ComposerAutocompleteItem> = ranked.map((m) => {
          const spec = MOBILE_SLASH_COMMANDS[m.index]
          return {
            kind: "slash",
            value: m.value,
            label: m.value,
            muted: spec?.summary ?? "Command"
          }
        })
        return { items, workspaceFiles: undefined, workspaceFilesSessionId: undefined }
      }

      let files = [...cachedFiles]
      let loadedForSession: string | undefined
      if (activeHostId && activeSessionId && cachedSessionId !== activeSessionId) {
        const res = await requestHostJson<{ files?: ReadonlyArray<string> }>(
          activeHostId,
          "GET",
          `/api/session/${encodeURIComponent(activeSessionId)}/fs/list`,
          { query: { recursive: "true" }, timeoutMs: 6_000 }
        ).catch(() => ({ status: 0, data: undefined, rawBody: "" }))
        if (res.status === 200 && Array.isArray(res.data?.files)) {
          files = res.data.files.filter((f): f is string => typeof f === "string" && f.length > 0)
          loadedForSession = activeSessionId
        }
      }
      if (files.length === 0) {
        return {
          items: [],
          workspaceFiles: loadedForSession ? files : undefined,
          workspaceFilesSessionId: loadedForSession
        }
      }
      const ranked = await rankFuzzyCandidates(files, trigger.query, 8)
      const items: Array<ComposerAutocompleteItem> = ranked.map((m) => {
        const slashIdx = m.value.lastIndexOf("/")
        return {
          kind: "file",
          value: m.value,
          label: `@${slashIdx >= 0 ? m.value.slice(slashIdx + 1) : m.value}`,
          muted: slashIdx >= 0 ? m.value.slice(0, slashIdx) : "Workspace"
        }
      })
      return {
        items,
        workspaceFiles: loadedForSession ? files : undefined,
        workspaceFilesSessionId: loadedForSession
      }
    }).pipe(
      Effect.match({
        onSuccess: (r) =>
          MobileMsg.ComposerAutocompleteUpdated({
            items: [...r.items],
            workspaceFiles: r.workspaceFiles,
            workspaceFilesSessionId: r.workspaceFilesSessionId
          }),
        onFailure: () =>
          MobileMsg.ComposerAutocompleteUpdated({
            items: [],
            workspaceFiles: undefined,
            workspaceFilesSessionId: undefined
          })
      })
    )
)

const BulkUnarchiveCommand = Command.make(
  "psionic-mobile/BulkUnarchive",
  { args: { rowKeys: Schema.Array(Schema.String) }, mode: "switch" },
  ({ rowKeys }) =>
    Effect.tryPromise(async () => {
      const byHost = new Map<string, Array<string>>()
      for (const rk of rowKeys) {
        const sep = rk.indexOf("::")
        if (sep <= 0) continue
        const hostId = rk.slice(0, sep)
        const sessionId = rk.slice(sep + 2)
        if (!hostId || !sessionId) continue
        const list = byHost.get(hostId) ?? []
        list.push(sessionId)
        byHost.set(hostId, list)
      }
      if (byHost.size === 0) {
        throw new Error("No archived sessions selected")
      }
      for (const [hostId, ids] of byHost.entries()) {
        const res = await requestHostJson<{ message?: string; error?: string }>(
          hostId,
          "POST",
          "/api/session/archive/bulk",
          { body: { ids, sessionIds: ids, archived: false }, timeoutMs: 8_000 }
        )
        if (res.status < 200 || res.status >= 300) {
          throw new Error(
            res.data?.message ?? res.data?.error ?? `Could not restore sessions (${res.status})`
          )
        }
      }
      return [...rowKeys]
    }).pipe(
      Effect.match({
        onSuccess: (ids) => MobileMsg.BulkUnarchiveCompleted({ ids }),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Could not restore archived sessions")
          })
      })
    )
)

const TerminalVtNewTabCommand = Command.make(
  "psionic-mobile/TerminalVtNewTab",
  {
    args: {
      hostId: Schema.String,
      sessionId: Schema.String,
      cols: Schema.Number,
      rows: Schema.Number
    },
    mode: "switch"
  },
  ({ hostId, sessionId, cols, rows }) =>
    Effect.tryPromise(async () => {
      const res = await requestHostJson<{
        ptyId?: string
        id?: string
        cols?: number
        rows?: number
        label?: string
        message?: string
        error?: string
      }>(hostId, "POST", `/api/session/${encodeURIComponent(sessionId)}/pty`, {
        body: { cols, rows },
        timeoutMs: 8_000
      })
      if (res.status < 200 || res.status >= 300) {
        throw new Error(
          res.data?.message ?? res.data?.error ?? `Could not create terminal (${res.status})`
        )
      }
      const ptyId = res.data?.ptyId ?? res.data?.id
      if (typeof ptyId !== "string" || ptyId.length === 0) {
        throw new Error("Host did not return a terminal ptyId")
      }
      return {
        ptyId,
        cols: typeof res.data?.cols === "number" ? res.data.cols : cols,
        rows: typeof res.data?.rows === "number" ? res.data.rows : rows,
        label: typeof res.data?.label === "string" ? res.data.label : undefined
      }
    }).pipe(
      Effect.match({
        onSuccess: (r) => MobileMsg.TerminalVtTabCreated(r),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Could not create terminal tab")
          })
      })
    )
)

const TerminalVtCloseTabCommand = Command.make(
  "psionic-mobile/TerminalVtCloseTab",
  {
    args: {
      hostId: Schema.String,
      sessionId: Schema.String,
      ptyId: Schema.String
    },
    mode: "switch"
  },
  ({ hostId, sessionId, ptyId }) =>
    Effect.tryPromise(async () => {
      const res = await requestHostJson<{ message?: string; error?: string }>(
        hostId,
        "DELETE",
        `/api/session/${encodeURIComponent(sessionId)}/pty/${encodeURIComponent(ptyId)}`,
        { timeoutMs: 6_000 }
      )
      if (res.status < 200 || res.status >= 300) {
        throw new Error(
          res.data?.message ?? res.data?.error ?? `Could not close terminal (${res.status})`
        )
      }
      return ptyId
    }).pipe(
      Effect.match({
        onSuccess: (closedId) => MobileMsg.TerminalVtTabClosed({ ptyId: closedId }),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Could not close terminal tab")
          })
      })
    )
)

const TerminalVtSendInputCommand = Command.make(
  "psionic-mobile/TerminalVtSendInput",
  {
    args: {
      hostId: Schema.String,
      sessionId: Schema.String,
      ptyId: Schema.String,
      data: Schema.String
    },
    mode: "switch"
  },
  ({ hostId, sessionId, ptyId, data }) =>
    Effect.tryPromise(async () => {
      if (!data) {
        return { ok: false, message: "No terminal input" }
      }
      const res = await requestHostJson<{ message?: string; error?: string }>(
        hostId,
        "POST",
        `/api/session/${encodeURIComponent(sessionId)}/pty/${encodeURIComponent(ptyId)}/input`,
        { body: { data }, timeoutMs: 6_000 }
      )
      if (res.status < 200 || res.status >= 300) {
        return {
          ok: false,
          message: res.data?.message ?? res.data?.error ?? `Terminal input failed (${res.status})`
        }
      }
      return { ok: true }
    }).pipe(
      Effect.match({
        onSuccess: (r) => MobileMsg.TerminalVtInputResult(r),
        onFailure: (err) =>
          MobileMsg.TerminalVtInputResult({
            ok: false,
            message: unwrapCommandErrorMessage(err, "Terminal offline; input dropped")
          })
      })
    )
)

function encodeTerminalSpecialKeyBytes(
  key: string,
  ctrlActive: boolean,
  altActive: boolean
): string | undefined {
  let bytes: string | undefined
  switch (key) {
    case "esc":
      bytes = "\x1b"
      break
    case "tab":
      bytes = "\t"
      break
    case "enter":
      bytes = "\r"
      break
    case "up":
      bytes = "\x1b[A"
      break
    case "down":
      bytes = "\x1b[B"
      break
    case "right":
      bytes = "\x1b[C"
      break
    case "left":
      bytes = "\x1b[D"
      break
    case "ctrl-c":
      bytes = "\x03"
      break
    case "ctrl-d":
      bytes = "\x04"
      break
    case "ctrl-z":
      bytes = "\x1a"
      break
    default:
      if (key.length === 1 && ctrlActive) {
        const code = key.toUpperCase().charCodeAt(0)
        if (code >= 64 && code <= 95) bytes = String.fromCharCode(code - 64)
      }
      break
  }
  if (!bytes) return undefined
  return altActive ? `\x1b${bytes}` : bytes
}

const GitWritebackCommand = Command.make(
  "psionic-mobile/GitWriteback",
  {
    args: {
      hostId: Schema.String,
      sessionId: Schema.String,
      action: Schema.Literals(["commit", "push", "pull", "checkout"]),
      message: Schema.optional(Schema.String),
      confirmDefaultBranch: Schema.optional(Schema.Boolean),
      branch: Schema.optional(Schema.String)
    },
    mode: "switch"
  },
  ({ hostId, sessionId, action, message, confirmDefaultBranch, branch }) =>
    Effect.tryPromise(async () => {
      const path = `/api/session/${encodeURIComponent(sessionId)}/git/${action}`
      const body =
        action === "commit"
          ? { message: message ?? "" }
          : action === "push"
            ? { confirmDefaultBranch: Boolean(confirmDefaultBranch) }
            : action === "checkout"
              ? { branch: branch ?? "" }
              : {}
      const res = await requestHostJson<{
        ok?: boolean
        branch?: string
        commit?: string
        sha?: string
        message?: string
        error?: string
        requiresConfirmation?: boolean
      }>(hostId, "POST", path, { body, timeoutMs: 20_000 })
      if (res.status === 409 && action === "push") {
        return {
          ok: false as const,
          confirmDefaultBranch: true,
          message:
            res.data?.message ??
            res.data?.error ??
            "Confirm push to default branch"
        }
      }
      if (res.status < 200 || res.status >= 300) {
        return {
          ok: false as const,
          confirmDefaultBranch: false,
          message:
            res.data?.message ??
            res.data?.error ??
            `Git ${action} failed (${res.status})`
        }
      }
      const notice =
        res.data?.message ??
        (action === "commit"
          ? res.data?.sha
            ? `Committed ${String(res.data.sha).slice(0, 7)}`
            : "Committed"
          : action === "push"
            ? "Pushed"
            : action === "pull"
              ? "Pulled"
              : `Branch ${res.data?.branch ?? branch ?? ""}`.trim())
      return {
        ok: true as const,
        action,
        branch: typeof res.data?.branch === "string" ? res.data.branch : branch,
        notice
      }
    }).pipe(
      Effect.match({
        onSuccess: (r) =>
          r.ok
            ? MobileMsg.GitWritebackSucceeded({
                action: r.action,
                branch: r.branch,
                notice: r.notice
              })
            : MobileMsg.GitWritebackFailed({
                message: r.message,
                confirmDefaultBranch: r.confirmDefaultBranch
              }),
        onFailure: (err) =>
          MobileMsg.GitWritebackFailed({
            message: unwrapCommandErrorMessage(err, `Git ${action} failed`)
          })
      })
    )
)

const SteerQueuedFollowUpCommand = Command.make(
  "psionic-mobile/SteerQueuedFollowUp",
  {
    args: {
      clientMessageId: Schema.String,
      hostId: Schema.String,
      sessionId: Schema.String,
      prompt: Schema.String
    },
    mode: "switch"
  },
  ({ clientMessageId, hostId, sessionId, prompt }) =>
    Effect.gen(function* () {
      const steerReq = yield* makePendingSteerRequest(clientMessageId, prompt)
      const outcome = yield* Effect.tryPromise(async () => {
        const res = await requestHostJson<{ message?: string; error?: string }>(
          hostId,
          "POST",
          `/api/session/${encodeURIComponent(sessionId)}/prompt`,
          {
            body: {
              prompt,
              clientMessageId,
              delivery: "steer",
              metadata: {
                clientMessageId,
                source: "psionic-mobile"
              }
            },
            timeoutMs: 12_000
          }
        )
        if (res.status === 404 || res.status === 410) {
          return { ok: false as const, drop: true as const, message: "Session no longer exists on host" }
        }
        if (res.status < 200 || res.status >= 300) {
          throw new Error(
            res.data?.message ?? res.data?.error ?? `Could not steer follow-up (${res.status})`
          )
        }
        return { ok: true as const, drop: false as const }
      }).pipe(
        Effect.catch((err) =>
          Effect.succeed({
            ok: false as const,
            drop: false as const,
            message: unwrapCommandErrorMessage(err, "Could not steer follow-up")
          })
        )
      )
      if (outcome.ok) {
        yield* resolvePendingSteerRequest(steerReq, {
          kind: "steered",
          clientMessageId,
          interrupt: false
        })
        outboxQueue.markSteered(clientMessageId)
        return MobileMsg.OutboxUpdated()
      }
      if (outcome.drop) {
        outboxQueue.remove(clientMessageId)
      }
      yield* resolvePendingSteerRequest(steerReq, {
        kind: "queued",
        clientMessageId,
        reason: outcome.message
      })
      return MobileMsg.OperationFailed({ message: outcome.message })
    })
)

const StopSubagentCommand = Command.make(
  "psionic-mobile/StopSubagent",
  {
    args: {
      hostId: Schema.String,
      sessionId: Schema.String,
      taskId: Schema.String
    },
    mode: "switch"
  },
  ({ hostId, sessionId, taskId }) =>
    Effect.tryPromise(async () => {
      const res = await requestHostJson<{ message?: string; error?: string }>(
        hostId,
        "POST",
        `/api/session/${encodeURIComponent(sessionId)}/subagents/${encodeURIComponent(taskId)}/stop`,
        { body: { taskId, reason: "Stopped from mobile" }, timeoutMs: 8_000 }
      )
      if (res.status < 200 || res.status >= 300) {
        throw new Error(
          res.data?.message ??
            res.data?.error ??
            (res.status === 404
              ? "Host does not support stopping this subagent"
              : `Could not stop subagent (${res.status})`)
        )
      }
      return { taskId, notice: res.data?.message ?? "Subagent stopped" }
    }).pipe(
      Effect.match({
        onSuccess: (r) => MobileMsg.SubagentStopCompleted(r),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Could not stop subagent")
          })
      })
    )
)

const FetchHostHealthCommand = Command.make(
  "psionic-mobile/FetchHostHealth",
  { args: { hostId: Schema.String }, mode: "switch" },
  ({ hostId }) =>
    Effect.tryPromise(async () => {
      const [resourcesRes, tasksRes] = await Promise.allSettled([
        requestHostJson<Record<string, unknown>>(hostId, "GET", "/api/host/resources", {
          timeoutMs: 6_000
        }),
        requestHostJson<{ tasks?: ReadonlyArray<unknown> } | ReadonlyArray<unknown>>(
          hostId,
          "GET",
          "/api/scheduled-tasks",
          { timeoutMs: 6_000 }
        )
      ])
      const resources =
        resourcesRes.status === "fulfilled" &&
        resourcesRes.value.status >= 200 &&
        resourcesRes.value.status < 300
          ? resourcesRes.value.data
          : undefined
      const rawTasks =
        tasksRes.status === "fulfilled" &&
        tasksRes.value.status >= 200 &&
        tasksRes.value.status < 300
          ? tasksRes.value.data
          : undefined
      const scheduledTasks = Array.isArray(rawTasks)
        ? rawTasks
        : rawTasks &&
            typeof rawTasks === "object" &&
            "tasks" in rawTasks &&
            Array.isArray(rawTasks.tasks)
          ? rawTasks.tasks
          : undefined
      return { hostId, resources, scheduledTasks }
    }).pipe(
      Effect.match({
        onSuccess: (r) => MobileMsg.HostHealthLoaded(r),
        onFailure: () => MobileMsg.HostHealthLoaded({ hostId })
      })
    )
)

const ScheduledTaskActionCommand = Command.make(
  "psionic-mobile/ScheduledTaskAction",
  {
    args: {
      hostId: Schema.String,
      taskId: Schema.String,
      action: Schema.Literals(["toggle", "run", "approve"])
    },
    mode: "switch"
  },
  ({ hostId, taskId, action }) =>
    Effect.tryPromise(async () => {
      const res = await requestHostJson<{
        task?: unknown
        message?: string
        error?: string
      }>(
        hostId,
        "POST",
        `/api/scheduled-tasks/${encodeURIComponent(taskId)}/${action}`,
        { body: {}, timeoutMs: 10_000 }
      )
      if (res.status < 200 || res.status >= 300) {
        throw new Error(
          res.data?.message ??
            res.data?.error ??
            `Scheduled task ${action} failed (${res.status})`
        )
      }
      return {
        taskId,
        action,
        task: res.data?.task,
        notice:
          res.data?.message ??
          (action === "run"
            ? `Ran ${taskId}`
            : action === "approve"
              ? `Approved ${taskId}`
              : `Updated ${taskId}`)
      }
    }).pipe(
      Effect.match({
        onSuccess: (r) => MobileMsg.ScheduledTaskActionCompleted(r),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, `Scheduled task ${action} failed`)
          })
      })
    )
)

const ApplyComposerAutocompleteCommand = Command.make(
  "psionic-mobile/ApplyComposerAutocomplete",
  {
    args: {
      item: Schema.Unknown,
      currentDraft: Schema.String
    },
    mode: "switch"
  },
  ({ item, currentDraft }) =>
    Effect.sync(() => {
      let nextDraft = currentDraft
      if (item && typeof item === "object") {
        const typedItem = item as ComposerAutocompleteItem
        const ta =
          typeof document !== "undefined"
            ? (document.getElementById("pm-composer-input") as HTMLTextAreaElement | null)
            : null
        if (ta) {
          applyAutocompleteToTextareaSync(ta, typedItem)
          nextDraft = ta.value
          if (ta.style) {
            ta.style.height = `${computeComposerTextareaHeightPx(nextDraft)}px`
          }
        } else {
          const tokenText = typedItem.kind === "slash" ? `${typedItem.value} ` : `@${typedItem.value} `
          const trigger = extractComposerTrigger(currentDraft, currentDraft.length)
          if (trigger) {
            const before = currentDraft.slice(0, trigger.replaceStart)
            const after = currentDraft.slice(trigger.replaceEnd).replace(/^ /, "")
            nextDraft = `${before}${tokenText}${after}`
          } else {
            const sep = currentDraft.length > 0 && !currentDraft.endsWith(" ") ? " " : ""
            nextDraft = `${currentDraft}${sep}${tokenText}`
          }
        }
      }
      return MobileMsg.ComposerAutocompleteApplied({ draft: nextDraft })
    })
)

const MentionFileInComposerCommand = Command.make(
  "psionic-mobile/MentionFileInComposer",
  { args: { path: Schema.String, currentDraft: Schema.String }, mode: "switch" },
  ({ path: relPath, currentDraft }) =>
    Effect.sync(() => {
      const ta =
        typeof document !== "undefined"
          ? (document.getElementById("pm-composer-input") as HTMLTextAreaElement | null)
          : null
      let nextDraft = currentDraft
      if (ta) {
        insertFileMentionIntoComposerSync(relPath)
        nextDraft = ta.value
        if (ta.style) {
          ta.style.height = `${computeComposerTextareaHeightPx(nextDraft)}px`
        }
      } else {
        const mention = `@${relPath} `
        const prefix =
          currentDraft.length > 0 && !currentDraft.endsWith(" ") ? `${currentDraft} ` : currentDraft
        nextDraft = `${prefix}${mention}`
      }
      return MobileMsg.FileMentionApplied({ draft: nextDraft })
    })
)

const ToggleVoiceDuplexCommand = Command.make(
  "psionic-mobile/ToggleVoiceDuplex",
  {
    args: {
      stopActive: Schema.Boolean,
      hostId: Schema.optional(Schema.String),
      sessionID: Schema.optional(Schema.String),
      pairedUrls: Schema.Array(Schema.String)
    },
    mode: "switch"
  },
  ({ stopActive, hostId, sessionID, pairedUrls }) =>
    Effect.tryPromise(async () => {
      const nextState = stopActive
        ? await voiceController.stop("user_stopped")
        : await voiceController.start({
            hostId,
            sessionID,
            pairedHostUrls: pairedUrls
          })
      return MobileMsg.VoiceStateSynced({ state: nextState })
    }).pipe(
      Effect.catch((err) =>
        Effect.succeed(
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Voice duplex failed")
          })
        )
      )
    )
)

const SettleClientMcpCommand = Command.make(
  "psionic-mobile/SettleClientMcp",
  {
    args: {
      callId: Schema.String,
      approve: Schema.Boolean
    },
    mode: "switch"
  },
  ({ callId, approve }) =>
    Effect.tryPromise(async () => {
      if (approve) {
        await clientMcpCoordinator.confirmCall(callId)
      } else {
        await clientMcpCoordinator.denyCall(callId)
      }
      return MobileMsg.ClientMcpSettled()
    }).pipe(
      Effect.catch((err) =>
        Effect.succeed(
          approve
            ? MobileMsg.OperationFailed({
                message: unwrapCommandErrorMessage(err, "Device action failed")
              })
            : MobileMsg.ClientMcpSettled()
        )
      )
    )
)

const PickAttachmentsCommand = Command.make(
  "psionic-mobile/PickAttachments",
  {
    args: {
      source: Schema.Literals(["library", "camera", "files"])
    },
    mode: "switch"
  },
  ({ source }) =>
    Effect.tryPromise(async () => {
      const res = await invokeMobileBridgeRpc("media.pickAttachments", {
        source,
        maxItems: source === "camera" ? 1 : 6
      })
      return res.attachments ?? []
    }).pipe(
      Effect.match({
        onSuccess: (items) => MobileMsg.AttachmentsPicked({ items: [...items] }),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Could not attach file")
          })
      })
    )
)

const LoadRecentPhotosCommand = Command.make(
  "psionic-mobile/LoadRecentPhotos",
  {
    args: {
      requestAccess: Schema.Boolean
    },
    mode: "switch"
  },
  ({ requestAccess }) =>
    Effect.tryPromise(async () => {
      const res = await invokeMobileBridgeRpc("media.listRecentPhotos", {
        limit: 8,
        requestAccess
      })
      return {
        permission: res.photoPermission ?? ("denied" as const),
        photos: [...(res.recentPhotos ?? [])]
      }
    }).pipe(
      Effect.match({
        onSuccess: (r) => MobileMsg.RecentPhotosLoaded(r),
        onFailure: () => MobileMsg.RecentPhotosLoaded({ permission: "denied", photos: [] })
      })
    )
)

const PickRecentPhotoCommand = Command.make(
  "psionic-mobile/PickRecentPhoto",
  {
    args: {
      assetId: Schema.String
    },
    mode: "switch"
  },
  ({ assetId }) =>
    Effect.tryPromise(async () => {
      const res = await invokeMobileBridgeRpc("media.pickRecentPhoto", { assetId })
      return res.attachments ?? []
    }).pipe(
      Effect.match({
        onSuccess: (items) => MobileMsg.AttachmentsPicked({ items: [...items] }),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Could not attach photo")
          })
      })
    )
)

const DrainPendingSharesCommand = Command.make(
  "psionic-mobile/DrainPendingShares",
  {
    args: {
      hosts: Schema.Array(Schema.Unknown),
      deepLinkHostId: Schema.optional(Schema.String),
      deepLinkSessionId: Schema.optional(Schema.String)
    },
    mode: "switch"
  },
  ({ hosts, deepLinkHostId, deepLinkSessionId }) =>
    Effect.tryPromise(async () => {
      const res = await invokeMobileBridgeRpc("share.drainPending")
      const shares = (res.shares ?? []) as ReadonlyArray<MobilePendingShareItem>
      if (shares.length === 0) {
        return {
          count: 0,
          focusHostId: undefined,
          focusSessionId: undefined,
          deepLinkHostId,
          deepLinkSessionId
        }
      }
      const typedHosts = hosts as ReadonlyArray<PairedHostSummary>
      const fallbackHostId =
        typedHosts.find((h) => h.reachability === "connected")?.hostId ?? typedHosts[0]?.hostId
      let focusHostId: string | undefined
      let focusSessionId: string | undefined
      let queuedCount = 0
      for (const share of shares) {
        const targetHostId = share.hostId || fallbackHostId
        if (!targetHostId) continue
        const sessionId = share.sessionId || mintClientSortableId("ses", share.createdAtMs)
        const clientMessageId =
          share.clientMessageId || mintClientSortableId("msg", share.createdAtMs)
        outboxQueue.enqueue({
          clientMessageId,
          hostId: targetHostId,
          sessionId,
          prompt: share.prompt,
          attachments: share.attachments,
          isNewSession: share.isNewSession,
          sessionTitle: share.prompt.trim().slice(0, 48) || "Shared item",
          nowMs: share.createdAtMs
        })
        focusHostId = targetHostId
        focusSessionId = sessionId
        queuedCount += 1
      }
      return {
        count: queuedCount,
        focusHostId,
        focusSessionId,
        deepLinkHostId,
        deepLinkSessionId
      }
    }).pipe(
      Effect.match({
        onSuccess: (r) => MobileMsg.PendingSharesDrained(r),
        onFailure: () =>
          MobileMsg.PendingSharesDrained({
            count: 0,
            focusHostId: undefined,
            focusSessionId: undefined,
            deepLinkHostId,
            deepLinkSessionId
          })
      })
    )
)

const bridgeRuntimeStream = (focusedStreamId: string | undefined): Stream.Stream<MobileMsg> =>
  Stream.callback<MobileMsg>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const batcher = new FocusAwareEventBatcher((frames) => {
          Queue.offerUnsafe(queue, MobileMsg.SseBatchArrived({ frames: [...frames] }))
        }, 16)
        batcher.setFocusedStreamId(focusedStreamId)

        const unsubSse = subscribeMobileSseFrames((frame) => {
          if (parseClientMcpSseFrame(frame) !== null) {
            clientMcpCoordinator.ingestSseFrame(frame)
            Queue.offerUnsafe(queue, MobileMsg.ClientMcpQueueUpdated())
            return
          }
          batcher.push(frame)
        })
        const unsubVoice = subscribeMobileVoiceEvents((ev) => {
          if (
            ev.kind === "dictation_state" ||
            ev.kind === "dictation_partial" ||
            ev.kind === "dictation_result" ||
            ev.kind === "model_progress"
          ) {
            const out = zeratulDictationController.handleVoiceBridgeEvent(ev)
            Queue.offerUnsafe(
              queue,
              MobileMsg.ZeratulVoiceBridgeSynced({
                spontaneousResult: out.spontaneousResult
              })
            )
            return
          }
          if (ev.kind === "vad" && typeof ev.micRmsQ15 === "number") {
            if (typeof ev.speakerRefRmsQ15 === "number" && ev.speakerRefRmsQ15 > 0) {
              voiceController.recordSpeakerPlaybackFrame(ev.speakerRefRmsQ15)
            }
            const res = voiceController.ingestMicFrame(ev.micRmsQ15)
            Queue.offerUnsafe(queue, MobileMsg.VoiceStateSynced({ state: res.state }))
          } else if (ev.kind === "transcript" && typeof ev.text === "string" && ev.text.trim().length > 0) {
            const nextVoice = voiceController.recordTranscript(ev.text, ev.interim === true)
            Queue.offerUnsafe(queue, MobileMsg.VoiceStateSynced({ state: nextVoice }))
          } else if (ev.kind === "state" && ev.state === "idle") {
            Queue.offerUnsafe(
              queue,
              MobileMsg.VoiceStateSynced({ state: voiceController.getSnapshot() })
            )
          }
        })
        const unsubNet = subscribeMobileNetworkChanges(() => {
          outboxQueue.notifyServerContact()
          Queue.offerUnsafe(queue, MobileMsg.NetworkChanged())
        })
        const unsubPair = subscribeIncomingPairUris((uri) => {
          Queue.offerUnsafe(queue, MobileMsg.IncomingPairUriReceived({ uri }))
        })
        const unsubSession = subscribeIncomingSessionUris((uri) => {
          Queue.offerUnsafe(queue, MobileMsg.IncomingSessionUriReceived({ uri }))
        })
        const unsubShare = subscribePendingSharesAvailable(() => {
          Queue.offerUnsafe(queue, MobileMsg.DrainPendingSharesRequested())
        })
        const unsubZealot = subscribeMobileZealotProgress((progress) => {
          Queue.offerUnsafe(queue, MobileMsg.ZealotProgressArrived({ progress }))
        })
        notifyUiFromOutbox = () => {
          Queue.offerUnsafe(queue, MobileMsg.OutboxUpdated())
        }
        notifyZealotBenchProgress = (progress) => {
          Queue.offerUnsafe(queue, MobileMsg.ZealotBenchProgressUpdated({ progress }))
        }
        notifyZeratulBurstProgress = (run) => {
          Queue.offerUnsafe(queue, MobileMsg.ZeratulBurstProgressUpdated({ run }))
        }
        notifyZeratulDemoProgress = (run) => {
          Queue.offerUnsafe(queue, MobileMsg.ZeratulDemoProgressUpdated({ run }))
        }

        const onVis = (): void => {
          if (typeof document !== "undefined") {
            const hidden = document.visibilityState === "hidden"
            outboxQueue.setHidden(hidden)
            if (!hidden) {
              Queue.offerUnsafe(queue, MobileMsg.DrainPendingSharesRequested())
              Queue.offerUnsafe(queue, MobileMsg.OtaCheckRequested({ silent: true }))
              Queue.offerUnsafe(queue, MobileMsg.SilentRefreshInboxRequested({ skipRace: false }))
              Queue.offerUnsafe(queue, MobileMsg.ZealotRefreshStatusRequested())
            }
          }
        }
        const onDocClick = (ev: Event): void => {
          copyCodeBlockFromClickTargetSync(ev.target)
        }
        const syncVisualViewport = (): void => {
          if (typeof window === "undefined" || typeof document === "undefined") return
          const rootStyle = document.documentElement?.style
          if (!rootStyle) return
          const vv = window.visualViewport
          if (vv && Number.isFinite(vv.height) && vv.height > 0) {
            const topPx = Math.max(0, Math.round(vv.offsetTop))
            const heightPx = Math.round(vv.height)
            const kbOpen =
              typeof window.innerHeight === "number" &&
              window.innerHeight - heightPx > 120
            rootStyle.setProperty("--pm-vv-top", `${topPx}px`)
            rootStyle.setProperty("--pm-vv-height", `${heightPx}px`)
            if (kbOpen) {
              document.documentElement.setAttribute("data-kb-open", "true")
            } else {
              document.documentElement.removeAttribute("data-kb-open")
            }
            if (
              typeof window.scrollTo === "function" &&
              (window.scrollY !== 0 || document.documentElement.scrollTop !== 0)
            ) {
              window.scrollTo(0, 0)
            }
          }
        }
        const onResize = (): void => {
          syncVisualViewport()
          if (typeof window !== "undefined" && typeof window.innerWidth === "number") {
            Queue.offerUnsafe(queue, MobileMsg.ViewportResized({ width: window.innerWidth }))
          }
        }
        const onWindowScroll = (): void => {
          syncVisualViewport()
        }
        const onFocusInOut = (): void => {
          syncVisualViewport()
          if (typeof setTimeout === "function") {
            setTimeout(syncVisualViewport, 60)
            setTimeout(syncVisualViewport, 240)
          }
        }
        syncVisualViewport()
        if (typeof document !== "undefined") {
          document.addEventListener("visibilitychange", onVis)
          document.addEventListener("click", onDocClick)
          document.addEventListener("focusin", onFocusInOut)
          document.addEventListener("focusout", onFocusInOut)
        }
        if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
          window.addEventListener("resize", onResize)
          window.addEventListener("scroll", onWindowScroll, { passive: true })
          window.visualViewport?.addEventListener("resize", syncVisualViewport)
          window.visualViewport?.addEventListener("scroll", syncVisualViewport)
        }
        const devOtaTimer =
          typeof setInterval === "function"
            ? setInterval(() => {
                if (!readDevAutoOtaEnabled()) return
                if (typeof document !== "undefined" && document.visibilityState === "hidden") {
                  return
                }
                Queue.offerUnsafe(queue, MobileMsg.OtaCheckRequested({ silent: true }))
              }, OTA_DEV_POLL_INTERVAL_MS)
            : undefined

        const liveInboxTimer =
          typeof setInterval === "function" &&
          typeof window !== "undefined" &&
          (window as unknown as { readonly __PSIONIC_MOBILE_INIT__?: unknown })
            .__PSIONIC_MOBILE_INIT__ !== undefined
            ? setInterval(() => {
                if (typeof document !== "undefined" && document.visibilityState === "hidden") {
                  return
                }
                Queue.offerUnsafe(queue, MobileMsg.SilentRefreshInboxRequested({ skipRace: true }))
              }, 8_000)
            : undefined

        const liveElapsedTimer =
          typeof setInterval === "function" && typeof document !== "undefined"
            ? setInterval(() => {
                if (document.visibilityState === "hidden") return
                tickLiveElapsedElements(document, Date.now())
              }, 1_000)
            : undefined

        const zeratulDictationTimer =
          typeof setInterval === "function"
            ? setInterval(() => {
                if (typeof document !== "undefined" && document.visibilityState === "hidden") {
                  return
                }
                if (zeratulDictationController.tickTimers(Date.now())) {
                  Queue.offerUnsafe(
                    queue,
                    MobileMsg.ZeratulVoiceBridgeSynced({ spontaneousResult: undefined })
                  )
                }
              }, 250)
            : undefined

        return () => {
          if (devOtaTimer !== undefined && typeof clearInterval === "function") {
            clearInterval(devOtaTimer)
          }
          if (liveInboxTimer !== undefined && typeof clearInterval === "function") {
            clearInterval(liveInboxTimer)
          }
          if (liveElapsedTimer !== undefined && typeof clearInterval === "function") {
            clearInterval(liveElapsedTimer)
          }
          if (zeratulDictationTimer !== undefined && typeof clearInterval === "function") {
            clearInterval(zeratulDictationTimer)
          }
          unsubSse()
          unsubVoice()
          unsubNet()
          unsubPair()
          unsubSession()
          unsubShare()
          unsubZealot()
          notifyUiFromOutbox = undefined
          notifyZealotBenchProgress = undefined
          notifyZeratulBurstProgress = undefined
          notifyZeratulDemoProgress = undefined
          batcher.dispose()
          if (typeof document !== "undefined") {
            document.removeEventListener("visibilitychange", onVis)
            document.removeEventListener("click", onDocClick)
            document.removeEventListener("focusin", onFocusInOut)
            document.removeEventListener("focusout", onFocusInOut)
          }
          if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
            window.removeEventListener("resize", onResize)
            window.removeEventListener("scroll", onWindowScroll)
            window.visualViewport?.removeEventListener("resize", syncVisualViewport)
            window.visualViewport?.removeEventListener("scroll", syncVisualViewport)
          }
        }
      }),
      (cleanup) => Effect.sync(() => cleanup())
    )
  )

const CLOSED_MODAL_SHEETS = {
  diffDrawerOpen: false,
  newThreadDrawerOpen: false,
  threadControlsOpen: false,
  modelPickerOpen: false,
  onePickerOpen: false,
  contextDrawerOpen: false,
  catchUpOpen: false,
  threadActionsOpen: false,
  attachSourceDrawerOpen: false,
  voiceSheetOpen: false,
  terminalVtOpen: false,
  subagentDrawerOpen: false,
  zeratulMenuOpen: false,
  zeratulVoiceSheetOpen: false
} as const

function triggerMobileHaptic(style: "light" | "medium" | "heavy"): void {
  void invokeMobileBridgeRpc("device.haptic", { style }).catch(() => undefined)
}

function resolveSessionDeepLinkTarget(
  rawUri: string | undefined,
  hosts: ReadonlyArray<PairedHostSummary>,
  liveSessions: ReadonlyArray<LiveSessionRowView>
): { readonly hostId: string; readonly sessionId: string } | undefined {
  if (!rawUri) return undefined
  const parsed = parseSessionDeepLinkUri(rawUri)
  if (!parsed || hosts.length === 0) return undefined
  const matchedHost = parsed.hostId
    ? hosts.find((h) => h.hostId === parsed.hostId)?.hostId
    : undefined
  const sessionHost = liveSessions.find((s) => s.sessionId === parsed.sessionId)?.hostId
  const fallbackHost =
    hosts.find((h) => h.reachability === "connected")?.hostId ?? hosts[0]?.hostId
  const targetHostId = matchedHost ?? sessionHost ?? fallbackHost
  if (!targetHostId) return undefined
  return { hostId: targetHostId, sessionId: parsed.sessionId }
}

const ZealotGetStatusCommand = Command.make(
  "psionic-mobile/ZealotGetStatus",
  {
    args: { preferredBackend: Schema.optional(ZealotBackendModeSchema) },
    mode: "switch"
  },
  ({ preferredBackend }) =>
    Effect.tryPromise(async () => {
      const res = await invokeMobileBridgeRpc(
        "zealot.getStatus",
        preferredBackend ? { preferredBackend } : {}
      )
      if (!res.zealotStatus) throw new Error("Missing Zealot status")
      return res.zealotStatus
    }).pipe(
      Effect.match({
        onSuccess: (status) => MobileMsg.ZealotStatusSynced({ status }),
        onFailure: (err) =>
          MobileMsg.ZealotOperationFailed({
            message: unwrapCommandErrorMessage(err, "Status check failed")
          })
      })
    )
)

const ZealotDownloadCommand = Command.make(
  "psionic-mobile/ZealotDownload",
  { mode: "switch" },
  () =>
    Effect.tryPromise(async () => {
      const res = await invokeMobileBridgeRpc("zealot.download", {})
      if (!res.zealotStatus) throw new Error("Download returned no status")
      return res.zealotStatus
    }).pipe(
      Effect.match({
        onSuccess: (status) => MobileMsg.ZealotStatusSynced({ status }),
        onFailure: (err) =>
          MobileMsg.ZealotOperationFailed({
            message: unwrapCommandErrorMessage(err, "Model download failed")
          })
      })
    )
)

const ZealotLoadCommand = Command.make(
  "psionic-mobile/ZealotLoad",
  {
    args: { preferredBackend: Schema.optional(ZealotBackendModeSchema) },
    mode: "switch"
  },
  ({ preferredBackend }) =>
    Effect.tryPromise(async () => {
      const res = await invokeMobileBridgeRpc(
        "zealot.load",
        preferredBackend ? { preferredBackend } : {}
      )
      if (!res.zealotStatus) throw new Error("Load returned no status")
      return res.zealotStatus
    }).pipe(
      Effect.match({
        onSuccess: (status) => MobileMsg.ZealotStatusSynced({ status }),
        onFailure: (err) =>
          MobileMsg.ZealotOperationFailed({
            message: unwrapCommandErrorMessage(err, "Model load failed")
          })
      })
    )
)

const ZealotUnloadCommand = Command.make(
  "psionic-mobile/ZealotUnload",
  { mode: "switch" },
  () =>
    Effect.tryPromise(async () => {
      const res = await invokeMobileBridgeRpc("zealot.unload", {})
      if (!res.zealotStatus) throw new Error("Unload returned no status")
      return res.zealotStatus
    }).pipe(
      Effect.match({
        onSuccess: (status) => MobileMsg.ZealotStatusSynced({ status }),
        onFailure: (err) =>
          MobileMsg.ZealotOperationFailed({
            message: unwrapCommandErrorMessage(err, "Model unload failed")
          })
      })
    )
)

const ZealotDeleteCommand = Command.make(
  "psionic-mobile/ZealotDelete",
  { mode: "switch" },
  () =>
    Effect.tryPromise(async () => {
      const res = await invokeMobileBridgeRpc("zealot.deleteModel", {})
      if (!res.zealotStatus) throw new Error("Delete returned no status")
      return res.zealotStatus
    }).pipe(
      Effect.match({
        onSuccess: (status) => MobileMsg.ZealotStatusSynced({ status }),
        onFailure: (err) =>
          MobileMsg.ZealotOperationFailed({
            message: unwrapCommandErrorMessage(err, "Model delete failed")
          })
      })
    )
)

const ZealotProbeCommand = Command.make(
  "psionic-mobile/ZealotProbe",
  {
    args: {
      fallbackInput: Schema.String,
      preset: Schema.String,
      layer1Override: ZealotLayer1OverrideSchema,
      candidateOrder: Schema.Array(Schema.String),
      backendOverride: Schema.optional(ZealotBackendModeSchema),
      shuffled: Schema.Boolean
    },
    mode: "switch"
  },
  ({
    fallbackInput,
    preset,
    layer1Override,
    candidateOrder,
    backendOverride,
    shuffled
  }) =>
    Effect.tryPromise(async () => {
      let rawText = fallbackInput
      if (typeof document !== "undefined") {
        const el = document.getElementById(
          ZEALOT_PLAYGROUND_INPUT_ID
        ) as HTMLTextAreaElement | null
        if (el && el.value.trim().length > 0) {
          rawText = el.value
        }
      }
      if (!rawText.trim()) {
        throw new Error("Enter text to probe")
      }
      const res = await invokeMobileBridgeRpc("zealot.probe", {
        text: rawText,
        preset,
        layer1Override,
        candidateOptions: [...candidateOrder],
        ...(backendOverride ? { backendOverride } : {})
      })
      if (!res.zealotProbe) throw new Error("Probe returned empty result")
      return res.zealotProbe
    }).pipe(
      Effect.match({
        onSuccess: (probe) =>
          MobileMsg.ZealotProbeCompleted({
            probe,
            candidateOrder: [...candidateOrder],
            shuffled
          }),
        onFailure: (err) =>
          MobileMsg.ZealotOperationFailed({
            message: unwrapCommandErrorMessage(err, "Probe failed")
          })
      })
    )
)

const ZealotRedactCommand = Command.make(
  "psionic-mobile/ZealotRedact",
  {
    args: {
      fallbackInput: Schema.String,
      backendOverride: Schema.optional(ZealotBackendModeSchema)
    },
    mode: "switch"
  },
  ({ fallbackInput, backendOverride }) =>
    Effect.tryPromise(async () => {
      let rawText = fallbackInput
      if (typeof document !== "undefined") {
        const el = document.getElementById(
          ZEALOT_REDACT_INPUT_ID
        ) as HTMLTextAreaElement | null
        if (el && el.value.trim().length > 0) {
          rawText = el.value
        }
      }
      if (!rawText.trim()) {
        throw new Error("Enter text to scrub")
      }
      const res = await invokeMobileBridgeRpc("zealot.probe", {
        text: rawText,
        preset: "redact_secrets",
        ...(backendOverride ? { backendOverride } : {})
      })
      if (!res.zealotProbe) throw new Error("Redaction returned empty result")
      return { probe: res.zealotProbe, input: rawText }
    }).pipe(
      Effect.match({
        onSuccess: ({ probe, input }) =>
          MobileMsg.ZealotRedactCompleted({ probe, input }),
        onFailure: (err) =>
          MobileMsg.ZealotOperationFailed({
            message: unwrapCommandErrorMessage(err, "Redaction failed")
          })
      })
    )
)

const ZealotPasteRedactCommand = Command.make(
  "psionic-mobile/ZealotPasteRedact",
  { mode: "switch" },
  () =>
    Effect.tryPromise(async () => {
      if (typeof navigator === "undefined" || !navigator.clipboard?.readText) {
        throw new Error("Clipboard unavailable")
      }
      const pasted = await navigator.clipboard.readText()
      if (!pasted.trim()) {
        throw new Error("Clipboard is empty")
      }
      if (typeof document !== "undefined") {
        const el = document.getElementById(
          ZEALOT_REDACT_INPUT_ID
        ) as HTMLTextAreaElement | null
        if (el) el.value = pasted
      }
      return pasted
    }).pipe(
      Effect.match({
        onSuccess: (content) => MobileMsg.ZealotPastedRedactInput({ content }),
        onFailure: (err) =>
          MobileMsg.ZealotOperationFailed({
            message: unwrapCommandErrorMessage(err, "Paste failed")
          })
      })
    )
)

const ZealotRunBenchCommand = Command.make(
  "psionic-mobile/ZealotRunBench",
  {
    args: {
      runLeakDrill: Schema.Boolean,
      leakDrillOnly: Schema.Boolean,
      ensureLoaded: Schema.optional(Schema.Boolean),
      preferredBackend: Schema.optional(ZealotBackendModeSchema),
      startedAtMs: Schema.optional(Schema.Number)
    },
    mode: "switch"
  },
  ({ runLeakDrill, leakDrillOnly, ensureLoaded, preferredBackend, startedAtMs }) =>
    Effect.tryPromise(async () => {
      const benchStartedAt = startedAtMs ?? Date.now()
      const emit = (progress: ZealotBenchProgress): void => {
        notifyZealotBenchProgress?.(progress)
      }

      if (leakDrillOnly) {
        emit({
          mode: "leak",
          startedAtMs: benchStartedAt,
          headline: "Leak drill",
          detail: "Running 10x Load/Unload cycles",
          backend: preferredBackend ?? "auto",
          steps: [
            {
              id: "leak",
              label: "10x Load/Unload",
              status: "running",
              detail: "Measuring dirty RSS drift"
            }
          ]
        })
        const res = await invokeMobileBridgeRpc("zealot.runBench", {
          runLeakDrill: true,
          leakDrillOnly: true
        })
        if (!res.zealotBench) throw new Error("Leak drill returned empty receipt")
        return {
          receipt: res.zealotBench,
          status: res.zealotStatus
        }
      }

      const steps: Array<ZealotBenchStepView> = [
        {
          id: "load",
          label: "Load weights",
          status: ensureLoaded ? "running" : "done",
          detail: ensureLoaded ? "Mapping ZQ8 bundle" : "Loaded"
        },
        {
          id: "probe",
          label: "Preflight probe",
          status: ensureLoaded ? "pending" : "running",
          detail: ensureLoaded ? "Queued" : "Warming kernel"
        },
        ...(runLeakDrill
          ? [
              {
                id: "leak",
                label: "10x Leak drill",
                status: "pending" as const,
                detail: "Queued"
              }
            ]
          : []),
        {
          id: "sweep",
          label: "Sweep & Rung -1",
          status: "pending",
          detail: "128–4096 tok, parity, 64 cases"
        }
      ]

      const setStep = (
        id: string,
        status: ZealotBenchStepView["status"],
        detail?: string
      ): void => {
        const idx = steps.findIndex((s) => s.id === id)
        if (idx >= 0) {
          steps[idx] = { ...steps[idx]!, status, ...(detail !== undefined ? { detail } : {}) }
        }
      }

      let activeBackend: string | undefined = preferredBackend
      let latestStatus: MobileZealotStatus | undefined

      if (ensureLoaded) {
        emit({
          mode: "bench",
          startedAtMs: benchStartedAt,
          headline: "Loading weights",
          detail: "Mapping 95.4 MiB ZQ8 weights and shaders",
          progressPct: 10,
          backend: activeBackend,
          steps: [...steps]
        })
        const loadT0 = performance.now()
        const loadRes = await invokeMobileBridgeRpc(
          "zealot.load",
          preferredBackend ? { preferredBackend } : {}
        )
        latestStatus = loadRes.zealotStatus
        activeBackend = loadRes.zealotStatus?.activeBackend ?? activeBackend
        setStep("load", "done", `${((performance.now() - loadT0) / 1000).toFixed(2)}s`)
      }

      // Stage 2: Preflight single probe so user sees live hardware latency immediately
      setStep("probe", "running", "Testing Metal / NEON kernel")
      emit({
        mode: "bench",
        startedAtMs: benchStartedAt,
        headline: "Preflight probe",
        detail: "Running live hardware warmup probe",
        progressPct: 22,
        backend: activeBackend,
        steps: [...steps]
      })
      const probeRes = await invokeMobileBridgeRpc("zealot.probe", {
        text: ZEALOT_MAX_SPEED_PAYLOAD,
        preset: "safe_git_test",
        layer1Override: "auto",
        ...(preferredBackend ? { backendOverride: preferredBackend } : {})
      })
      if (probeRes.zealotProbe) {
        activeBackend = probeRes.zealotProbe.backend || activeBackend
        setStep(
          "probe",
          "done",
          `${probeRes.zealotProbe.latencyMs.toFixed(2)}ms, ${probeRes.zealotProbe.inputTokens}t`
        )
      } else {
        setStep("probe", "done", "Ready")
      }

      // Stage 3: 10x Load/Unload leak drill (discrete RPC so progress updates when it finishes!)
      let leakDrillReceipt: MobileZealotBenchReceipt["leakDrill"] | undefined
      if (runLeakDrill) {
        setStep("leak", "running", "Running 10x Load/Unload cycles")
        emit({
          mode: "bench",
          startedAtMs: benchStartedAt,
          headline: "10x Leak drill",
          detail: "Cycling 10x full Load/Unload to check RSS drift",
          progressPct: 38,
          backend: activeBackend,
          steps: [...steps]
        })
        const leakT0 = performance.now()
        const leakRes = await invokeMobileBridgeRpc("zealot.runBench", {
          runLeakDrill: true,
          leakDrillOnly: true
        })
        if (leakRes.zealotStatus) {
          latestStatus = leakRes.zealotStatus
          activeBackend = leakRes.zealotStatus.activeBackend ?? activeBackend
        }
        leakDrillReceipt = leakRes.zealotBench?.leakDrill
        const leakSecs = ((performance.now() - leakT0) / 1000).toFixed(1)
        const leakLabel = leakDrillReceipt
          ? `${leakDrillReceipt.cycles}x ${leakDrillReceipt.passed ? "pass" : "drift"} (${leakSecs}s)`
          : `Done (${leakSecs}s)`
        setStep(
          "leak",
          leakDrillReceipt && !leakDrillReceipt.passed ? "error" : "done",
          leakLabel
        )
      }

      // Stage 4: Full Metal + NEON sweep (128..4096 tok) + ZQ8 parity + 64-case Rung -1
      setStep("sweep", "running", "Sweeping 128–4096 tok + parity + 64 cases")
      emit({
        mode: "bench",
        startedAtMs: benchStartedAt,
        headline: "Running sweep",
        detail: "Metal + NEON 128–4096 tok, ZQ8 parity, 64-case Rung -1",
        progressPct: runLeakDrill ? 66 : 48,
        backend: activeBackend,
        steps: [...steps]
      })
      const sweepRes = await invokeMobileBridgeRpc("zealot.runBench", {
        runLeakDrill: false,
        leakDrillOnly: false
      })
      if (!sweepRes.zealotBench) throw new Error("Benchmark returned empty receipt")
      const mergedLeak = leakDrillReceipt ?? sweepRes.zealotBench.leakDrill
      const mergedReceipt: MobileZealotBenchReceipt = {
        ...sweepRes.zealotBench,
        elapsedMs: Math.max(sweepRes.zealotBench.elapsedMs, Date.now() - benchStartedAt),
        ...(mergedLeak ? { leakDrill: mergedLeak } : {}),
        overallPassed:
          sweepRes.zealotBench.overallPassed && (mergedLeak ? mergedLeak.passed : true)
      }
      return {
        receipt: mergedReceipt,
        status: sweepRes.zealotStatus ?? latestStatus
      }
    }).pipe(
      Effect.match({
        onSuccess: ({ receipt, status }) =>
          MobileMsg.ZealotBenchCompleted({
            receipt,
            status,
            leakOnly: leakDrillOnly
          }),
        onFailure: (err) =>
          MobileMsg.ZealotOperationFailed({
            message: unwrapCommandErrorMessage(err, "Benchmark failed")
          })
      })
    )
)

const ZealotRunMaxSpeedCommand = Command.make(
  "psionic-mobile/ZealotRunMaxSpeed",
  {
    args: {
      preferredBackend: Schema.optional(ZealotBackendModeSchema),
      ensureLoaded: Schema.Boolean,
      startedAtMs: Schema.optional(Schema.Number)
    },
    mode: "switch"
  },
  ({ preferredBackend, ensureLoaded, startedAtMs }) =>
    Effect.tryPromise(async () => {
      const benchStartedAt = startedAtMs ?? Date.now()
      const emit = (progress: ZealotBenchProgress): void => {
        notifyZealotBenchProgress?.(progress)
      }
      const steps: Array<ZealotBenchStepView> = [
        {
          id: "load",
          label: "Load weights",
          status: ensureLoaded ? "running" : "done",
          detail: ensureLoaded ? "Mapping ZQ8 bundle" : "Loaded"
        },
        {
          id: "warmup",
          label: "Warmup probe",
          status: ensureLoaded ? "pending" : "running",
          detail: ensureLoaded ? "Queued" : "Compiling shader pipeline"
        },
        {
          id: "burst",
          label: "Sustained burst",
          status: "pending",
          detail: `Up to ${ZEALOT_MAX_SPEED_MAX_RUNS} runs`
        }
      ]
      const setStep = (
        id: string,
        status: ZealotBenchStepView["status"],
        detail?: string
      ): void => {
        const idx = steps.findIndex((s) => s.id === id)
        if (idx >= 0) {
          steps[idx] = { ...steps[idx]!, status, ...(detail !== undefined ? { detail } : {}) }
        }
      }

      let updatedStatus: MobileZealotStatus | undefined
      let backend: string = preferredBackend ?? "auto"
      if (ensureLoaded) {
        emit({
          mode: "max_speed",
          startedAtMs: benchStartedAt,
          headline: "Loading weights",
          detail: "Mapping ZQ8 weights and shaders",
          progressPct: 6,
          backend,
          steps: [...steps]
        })
        const loadT0 = performance.now()
        const loadRes = await invokeMobileBridgeRpc(
          "zealot.load",
          preferredBackend ? { preferredBackend } : {}
        )
        updatedStatus = loadRes.zealotStatus
        backend = loadRes.zealotStatus?.activeBackend ?? backend
        setStep("load", "done", `${((performance.now() - loadT0) / 1000).toFixed(2)}s`)
      }
      setStep("warmup", "running", "Warming kernel caches")
      emit({
        mode: "max_speed",
        startedAtMs: benchStartedAt,
        headline: "Warmup probe",
        detail: "Running initial unmeasured warmup probe",
        progressPct: 12,
        backend,
        steps: [...steps]
      })
      // Fast native 4-mode burst suite (zero WKWebView bridge overhead: Single 1280, MatFormer 640, Packed 8x 1280, Packed 8x 640)
      const nativeSuiteRes = await invokeMobileBridgeRpc("zealot.probe", {
        mode: "max_speed_suite",
        text: ZEALOT_MAX_SPEED_PAYLOAD,
        burstMs: 600,
        ...(preferredBackend ? { backendOverride: preferredBackend } : {})
      })
      const rawSuite = nativeSuiteRes.zealotProbe as unknown as
        | {
            readonly mode?: string
            readonly backend?: string
            readonly deviceName?: string
            readonly packedVsSoloMaxDiff?: number
            readonly matformer640Vs1280Cosine?: number
            readonly single1280?: MobileZealotMaxSpeedReceipt["suite"] extends infer S
              ? S extends { readonly single1280: infer M }
                ? M
                : never
              : never
            readonly single640?: MobileZealotMaxSpeedReceipt["suite"] extends infer S
              ? S extends { readonly single640: infer M }
                ? M
                : never
              : never
            readonly packed8_1280?: MobileZealotMaxSpeedReceipt["suite"] extends infer S
              ? S extends { readonly packed8_1280: infer M }
                ? M
                : never
              : never
            readonly packed8_640?: MobileZealotMaxSpeedReceipt["suite"] extends infer S
              ? S extends { readonly packed8_640: infer M }
                ? M
                : never
              : never
          }
        | undefined
      if (
        rawSuite?.mode === "max_speed_suite" &&
        rawSuite.single1280 &&
        rawSuite.single640 &&
        rawSuite.packed8_1280 &&
        rawSuite.packed8_640
      ) {
        const s = rawSuite.single1280
        setStep("warmup", "done", `${s.p50Ms.toFixed(2)}ms, ${s.tokensPerQuery}t`)
        setStep(
          "burst",
          "done",
          `Packed 8× 640: ${rawSuite.packed8_640.kernelInferencesPerSec.toFixed(1)}/s`
        )
        const receipt: MobileZealotMaxSpeedReceipt = {
          runs: s.runs,
          elapsedWallMs: s.elapsedWallMs,
          totalKernelMs: s.totalKernelMs,
          inputTokensPerRun: s.tokensPerQuery,
          kernelInferencesPerSec: s.kernelInferencesPerSec,
          sustainedInferencesPerSec: s.sustainedInferencesPerSec,
          tokensPerSec: s.tokensPerSec,
          linesPerSec: s.linesPerSec,
          p50Ms: s.p50Ms,
          p99Ms: s.p99Ms,
          minMs: s.minMs,
          backend: rawSuite.backend || backend,
          ...(rawSuite.deviceName ? { deviceName: rawSuite.deviceName } : {}),
          suite: {
            packedVsSoloMaxDiff: rawSuite.packedVsSoloMaxDiff ?? 0,
            matformer640Vs1280Cosine: rawSuite.matformer640Vs1280Cosine ?? 1,
            single1280: rawSuite.single1280,
            single640: rawSuite.single640,
            packed8_1280: rawSuite.packed8_1280,
            packed8_640: rawSuite.packed8_640
          },
          completedAt: new Date().toISOString()
        }
        return { receipt, status: updatedStatus }
      }

      const probeParams = {
        text: ZEALOT_MAX_SPEED_PAYLOAD,
        preset: "safe_git_test",
        layer1Override: "auto" as const,
        ...(preferredBackend ? { backendOverride: preferredBackend } : {})
      }
      const warmupRes = await invokeMobileBridgeRpc("zealot.probe", probeParams)
      if (!warmupRes.zealotProbe) {
        throw new Error("Max speed warmup probe returned empty result")
      }
      backend = warmupRes.zealotProbe.backend
      let inputTokensPerRun = warmupRes.zealotProbe.inputTokens
      setStep("warmup", "done", `${warmupRes.zealotProbe.latencyMs.toFixed(2)}ms, ${inputTokensPerRun}t`)
      setStep("burst", "running", `0/${ZEALOT_MAX_SPEED_MAX_RUNS} runs`)
      emit({
        mode: "max_speed",
        startedAtMs: benchStartedAt,
        headline: "Max speed burst",
        detail: `Measuring peak throughput on ${backend}`,
        progressPct: 15,
        backend,
        completedRuns: 0,
        targetRuns: ZEALOT_MAX_SPEED_MAX_RUNS,
        steps: [...steps]
      })

      const latenciesMs: Array<number> = []
      const t0 = performance.now()
      let lastEmitAt = t0
      while (
        latenciesMs.length < ZEALOT_MAX_SPEED_MAX_RUNS &&
        (latenciesMs.length < ZEALOT_MAX_SPEED_MIN_RUNS ||
          performance.now() - t0 < ZEALOT_MAX_SPEED_BURST_MS)
      ) {
        const stepRes = await invokeMobileBridgeRpc("zealot.probe", probeParams)
        if (!stepRes.zealotProbe) {
          throw new Error("Max speed probe returned empty result")
        }
        latenciesMs.push(stepRes.zealotProbe.latencyMs)
        backend = stepRes.zealotProbe.backend
        if (stepRes.zealotProbe.inputTokens > 0) {
          inputTokensPerRun = stepRes.zealotProbe.inputTokens
        }
        const nowPerf = performance.now()
        if (latenciesMs.length === 1 || nowPerf - lastEmitAt >= 150) {
          lastEmitAt = nowPerf
          const wallMs = Math.max(0.01, nowPerf - t0)
          const liveReceipt = computeMaxSpeedReceipt({
            latenciesMs,
            elapsedWallMs: wallMs,
            inputTokensPerRun,
            backend
          })
          const runFraction = latenciesMs.length / ZEALOT_MAX_SPEED_MAX_RUNS
          const timeFraction =
            latenciesMs.length >= ZEALOT_MAX_SPEED_MIN_RUNS
              ? Math.min(1, wallMs / ZEALOT_MAX_SPEED_BURST_MS)
              : runFraction
          const burstPct = Math.round(15 + Math.max(runFraction, timeFraction) * 82)
          setStep(
            "burst",
            "running",
            `${latenciesMs.length}/${ZEALOT_MAX_SPEED_MAX_RUNS} runs, p50 ${liveReceipt.p50Ms.toFixed(2)}ms`
          )
          emit({
            mode: "max_speed",
            startedAtMs: benchStartedAt,
            headline: "Max speed burst",
            detail: `Streaming live burst (${(wallMs / 1000).toFixed(1)}s elapsed)`,
            progressPct: Math.min(97, burstPct),
            backend,
            completedRuns: latenciesMs.length,
            targetRuns: ZEALOT_MAX_SPEED_MAX_RUNS,
            liveRatePerSec: liveReceipt.kernelInferencesPerSec,
            liveTokensPerSec: liveReceipt.tokensPerSec,
            liveP50Ms: liveReceipt.p50Ms,
            steps: [...steps]
          })
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 0)
          })
        }
      }
      const elapsedWallMs = Math.max(0.01, performance.now() - t0)
      const receipt = computeMaxSpeedReceipt({
        latenciesMs,
        elapsedWallMs,
        inputTokensPerRun,
        backend
      })
      return { receipt, status: updatedStatus }
    }).pipe(
      Effect.match({
        onSuccess: ({ receipt, status }) =>
          MobileMsg.ZealotMaxSpeedCompleted({ receipt, status }),
        onFailure: (err) =>
          MobileMsg.ZealotOperationFailed({
            message: unwrapCommandErrorMessage(err, "Max speed failed")
          })
      })
    )
)

async function callHostZealotCartridge(
  hostId: string,
  req: ZeratulCartridgeRequest
): Promise<ZeratulCartridgeResponse | undefined> {
  try {
    const res = await requestHostJson<ZeratulCartridgeResponse>(
      hostId,
      "POST",
      "/api/zealot/cartridge",
      {
        body: req,
        timeoutMs: 4_000
      }
    )
    if (res.status === 200 && res.data && typeof res.data === "object" && res.data.ok !== false) {
      return res.data
    }
    return undefined
  } catch {
    return undefined
  }
}

async function probeHostCartridgesAvailable(hostId: string): Promise<boolean> {
  try {
    const res = await requestHostJson<unknown>(hostId, "GET", "/api/zealot/cartridges", {
      timeoutMs: 2_500
    })
    return res.status === 200
  } catch {
    return false
  }
}

async function discoverAndReadRealRepoFiles(opts: {
  readonly hostId: string
  readonly issuePrompt: string
  readonly sessionTitle: string
  readonly modelId?: string | undefined
  readonly maxFiles: number
  readonly reuseSessionId?: string | undefined
  readonly onProgress?: ((scanned: number, total: number, path: string) => void) | undefined
}): Promise<{
  readonly sessionId: string
  readonly workspacePath?: string | undefined
  readonly totalRepoFiles: number
  readonly files: ReadonlyArray<ZeratulSourceFileInput>
}> {
  let workspacePath: string | undefined
  try {
    const wsRes = await requestHostJson<{
      defaultCwd?: string
      workspaces?: ReadonlyArray<Record<string, unknown>>
    }>(opts.hostId, "GET", "/api/workspace/recent", {
      query: { limit: "10" },
      timeoutMs: 5_000
    })
    if (wsRes.status === 200 && wsRes.data) {
      if (typeof wsRes.data.defaultCwd === "string" && wsRes.data.defaultCwd.trim().length > 0) {
        workspacePath = wsRes.data.defaultCwd.trim()
      } else if (Array.isArray(wsRes.data.workspaces)) {
        const firstPath = wsRes.data.workspaces[0]?.["path"]
        if (typeof firstPath === "string" && firstPath.trim().length > 0) {
          workspacePath = firstPath.trim()
        }
      }
    }
  } catch {
    // Optional recent workspace discovery
  }

  let sessionId = opts.reuseSessionId
  if (!sessionId) {
    const clientId = mintClientSortableId("ses")
    const { res: created } = await postSessionWithCloudPq4aFallback<{
      id?: string
      cwd?: string
      message?: string
    }>(
      opts.hostId,
      {
        sessionID: clientId,
        title: opts.sessionTitle,
        ...(workspacePath ? { cwd: workspacePath } : {}),
        ...(opts.modelId && opts.modelId.trim().length > 0 ? { model: opts.modelId.trim() } : {})
      },
      opts.modelId,
      60_000
    )
    if (created.status < 200 || created.status >= 300) {
      throw new Error(created.data?.message ?? `Could not create host session (${created.status})`)
    }
    sessionId = created.data?.id ?? clientId
    if (!workspacePath && typeof created.data?.cwd === "string" && created.data.cwd.trim().length > 0) {
      workspacePath = created.data.cwd.trim()
    }
  }

  const listRes = await requestHostJson<{
    files?: ReadonlyArray<string>
    entries?: ReadonlyArray<Record<string, unknown>>
    message?: string
  }>(opts.hostId, "GET", `/api/session/${encodeURIComponent(sessionId)}/fs/list`, {
    query: { recursive: "true" },
    timeoutMs: 25_000
  })
  if (listRes.status !== 200 || !listRes.data) {
    throw new Error(listRes.data?.message ?? `Could not list repo files (${listRes.status})`)
  }

  const allPaths: Array<string> = []
  if (Array.isArray(listRes.data.files)) {
    for (const f of listRes.data.files) {
      if (typeof f === "string" && f.trim().length > 0) allPaths.push(f.trim())
    }
  }
  if (allPaths.length === 0 && Array.isArray(listRes.data.entries)) {
    const subDirs: Array<string> = []
    for (const raw of listRes.data.entries) {
      const p = typeof raw["path"] === "string" ? raw["path"] : typeof raw["name"] === "string" ? raw["name"] : ""
      if (!p) continue
      if (raw["kind"] === "dir") {
        subDirs.push(p)
      } else {
        allPaths.push(p)
      }
    }
    for (const dir of subDirs.slice(0, 4)) {
      const subRes = await requestHostJson<{
        files?: ReadonlyArray<string>
        entries?: ReadonlyArray<Record<string, unknown>>
      }>(opts.hostId, "GET", `/api/session/${encodeURIComponent(sessionId)}/fs/list`, {
        query: { path: dir },
        timeoutMs: 5_000
      }).catch(() => ({ status: 0, data: undefined, rawBody: "" }))
      if (subRes.status === 200 && subRes.data) {
        for (const raw of subRes.data.entries ?? []) {
          const p = typeof raw["path"] === "string" ? raw["path"] : typeof raw["name"] === "string" ? `${dir}/${raw["name"]}` : ""
          if (p && raw["kind"] !== "dir") allPaths.push(p)
        }
      }
    }
  }

  const selectedPaths = selectRealRepoFiles(allPaths, opts.issuePrompt, opts.maxFiles)
  const files: Array<ZeratulSourceFileInput> = []
  for (let i = 0; i < selectedPaths.length; i += 1) {
    const filePath = selectedPaths[i]!
    opts.onProgress?.(i, selectedPaths.length, filePath)
    const readRes = await requestHostJson<{
      path?: string
      content?: string
    }>(opts.hostId, "GET", `/api/session/${encodeURIComponent(sessionId)}/fs/read`, {
      query: { path: filePath, maxBytes: "32768" },
      timeoutMs: 6_000
    }).catch(() => ({ status: 0, data: undefined, rawBody: "" }))
    if (readRes.status === 200 && typeof readRes.data?.content === "string") {
      files.push({
        id: `repo-${i}-${filePath.replace(/[^a-zA-Z0-9_-]/g, "_").slice(-24)}`,
        path: filePath,
        content: readRes.data.content
      })
    }
  }

  if (files.length === 0) {
    throw new Error("No readable source files found in workspace")
  }

  return {
    sessionId,
    workspacePath,
    totalRepoFiles: allPaths.length || files.length,
    files
  }
}

function parseLogEntriesFlexible(rawBody: string, data: unknown): ReadonlyArray<Record<string, unknown>> {
  const sse = parseSseEntriesFromBody(rawBody)
  if (sse.length > 0) return sse
  if (Array.isArray(data)) {
    return data.filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null)
  }
  if (typeof data === "object" && data !== null) {
    const rec = data as Record<string, unknown>
    const arr = Array.isArray(rec["entries"])
      ? rec["entries"]
      : Array.isArray(rec["events"])
        ? rec["events"]
        : Array.isArray(rec["items"])
          ? rec["items"]
          : []
    return arr.filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null)
  }
  return []
}

const ZeratulRunBurstCommand = Command.make(
  "psionic-mobile/ZeratulRunBurst",
  {
    args: {
      packId: Schema.String,
      hostId: Schema.optional(Schema.String),
      hostName: Schema.optional(Schema.String),
      activeSessionId: Schema.optional(Schema.String),
      modelId: Schema.optional(Schema.String),
      preferredBackend: Schema.optional(ZealotBackendModeSchema),
      tryAutoLoad: Schema.Boolean,
      startedAtMs: Schema.Number
    },
    mode: "switch"
  },
  ({ packId, hostId, hostName, activeSessionId, modelId, preferredBackend, tryAutoLoad, startedAtMs }) =>
    Effect.tryPromise(async () => {
      const nativeShell = isNativeMobileShell()
      let updatedStatus: MobileZealotStatus | undefined
      let backend: string = preferredBackend ?? "auto"
      let probeFallbackUsed = false

      if (tryAutoLoad) {
        try {
          const loadRes = await invokeMobileBridgeRpc(
            "zealot.load",
            preferredBackend ? { preferredBackend } : {}
          )
          updatedStatus = loadRes.zealotStatus
          backend = loadRes.zealotStatus?.activeBackend ?? backend
        } catch {
          probeFallbackUsed = true
        }
      }

      let pack = findZeratulCodebasePack(packId, hostName)
      let liveFiles: ReadonlyArray<ZeratulCodebaseFile> | undefined
      let workspacePath: string | undefined

      if (packId === LIVE_REPO_PACK_ID) {
        if (!hostId) {
          throw new Error("Pair a connected Mac host to run Live repo (10 files) burst")
        }
        const discovered = await discoverAndReadRealRepoFiles({
          hostId,
          issuePrompt: "auth security token test ci build config server error",
          sessionTitle: "Zeratul 10-file burst",
          modelId,
          maxFiles: 10,
          reuseSessionId: activeSessionId
        })
        workspacePath = discovered.workspacePath
        liveFiles = buildLiveRepoCodebaseFiles(discovered.files)
        pack = {
          id: LIVE_REPO_PACK_ID,
          chip: "Live repo (10 files)",
          title: hostName ? `${hostName} (${liveFiles.length} real files)` : `Live repo (${liveFiles.length} files)`,
          goal: workspacePath
            ? `Real ZCT1 + BIO sweep on ${workspacePath}`
            : "Real ZCT1 + BIO sweep on paired workspace",
          isLiveRepo: true,
          files: liveFiles
        }
      }

      // Check paired host ZCT1 cartridges when a connected host is available,
      // or run native on-device ZCT1 evidence cartridge via zealot.probe (0.7.0 b9+)
      let hostCartridgesAvailable = false
      let nativeCartridgesAvailable = false
      let evidenceScores: ReadonlyArray<number> | undefined
      if (hostId) {
        await probeHostCartridgesAvailable(hostId)
        const evRes = await callHostZealotCartridge(hostId, {
          cartridge: "evidence",
          text: pack.goal,
          query: pack.goal,
          candidates: pack.files.map((f) => `${f.path}: ${f.snippet.slice(0, 320)}`)
        })
        if (evRes) {
          hostCartridgesAvailable = true
          evidenceScores = extractCandidateScores(evRes, pack.files.length)
        }
      }
      if (!hostCartridgesAvailable && nativeShell) {
        try {
          const nativeEvRpc = await invokeMobileBridgeRpc("zealot.probe", {
            text: pack.goal,
            cartridges: ["evidence"],
            candidateOptions: pack.files.map((f) => `${f.path}: ${f.snippet.slice(0, 320)}`),
            ...(preferredBackend ? { backendOverride: preferredBackend } : {})
          })
          const evCart = nativeEvRpc.zealotProbe?.cartridges?.find(
            (c) => c.ok && c.cartridge.includes("evidence")
          )
          if (evCart?.scores && evCart.scores.length > 0) {
            nativeCartridgesAvailable = true
            const arr = new Array<number>(pack.files.length).fill(0)
            for (const s of evCart.scores) {
              if (s.index >= 0 && s.index < arr.length) arr[s.index] = s.score
            }
            evidenceScores = arr
          }
        } catch {
          // Native build without ZCT1 cartridge support; falls back cleanly
        }
      }

      const resolveExecSource = (): ZeratulExecutionSource =>
        hostCartridgesAvailable || nativeCartridgesAvailable
          ? "live_zct1"
          : nativeShell && !probeFallbackUsed
            ? "on_device_96m"
            : "local_sim"

      const fileDecisions: Array<ZeratulFileDecisions> = []
      const t0 = performance.now()
      let totalKernelMs = 0
      let totalLines = 0
      const animateBurst =
        typeof window !== "undefined" &&
        typeof document !== "undefined" &&
        typeof requestAnimationFrame === "function"

      for (let idx = 0; idx < pack.files.length; idx += 1) {
        const file = pack.files[idx]!
        const elapsedBefore = Math.max(0.1, performance.now() - t0)
        notifyZeratulBurstProgress?.({
          packId: pack.id,
          packTitle: pack.title,
          packGoal: pack.goal,
          hostId,
          hostName,
          workspacePath,
          liveFiles,
          status: "running",
          startedAtMs,
          elapsedWallMs: elapsedBefore,
          totalKernelMs,
          backend,
          executionSource: resolveExecSource(),
          simulated: resolveExecSource() === "local_sim",
          completedFiles: fileDecisions.length,
          totalFiles: pack.files.length,
          activeFilePath: file.path,
          activeCartridgeIndex: idx % 5,
          decisionsPerSec:
            totalKernelMs > 0 ? (fileDecisions.length * 5) / (totalKernelMs / 1000) : 0,
          linesPerSec: totalKernelMs > 0 ? totalLines / (totalKernelMs / 1000) : 0,
          fileDecisions: [...fileDecisions],
          guardsApplied: false,
          showMicroContext: false
        })

        let probeRes: MobileZealotProbeResult | undefined
        let fileUsedFallback = !nativeShell
        const snippetLinesForProbe = file.snippet.split("\n").slice(0, 24)
        try {
          const rpc = await invokeMobileBridgeRpc("zealot.probe", {
            text: file.snippet,
            candidateOptions: [...ZERATUL_ROUTE_CANDIDATES],
            ...(!hostCartridgesAvailable && nativeShell
              ? {
                  cartridges: ["route", "flag-sec", "meta-attn", "verify"],
                  lines: snippetLinesForProbe,
                  superpose: true
                }
              : {}),
            ...(preferredBackend ? { backendOverride: preferredBackend } : {})
          })
          probeRes = rpc.zealotProbe
        } catch {
          fileUsedFallback = true
          probeFallbackUsed = true
        }

        if (!probeRes) {
          fileUsedFallback = true
          probeFallbackUsed = true
          probeRes = buildBrowserZealotProbe({
            text: file.snippet,
            candidateOptions: [...ZERATUL_ROUTE_CANDIDATES],
            ...(preferredBackend ? { backendOverride: preferredBackend } : {})
          })
        }

        let cartridgeSignals: ZeratulCartridgeFileSignals | undefined
        if (hostId && hostCartridgesAvailable) {
          const snippetLines = snippetLinesForProbe
          const [secRes, metaRes, verifyRes, routeRes] = await Promise.all([
            callHostZealotCartridge(hostId, {
              cartridge: "flag-sec",
              text: file.snippet,
              lines: snippetLines
            }),
            callHostZealotCartridge(hostId, {
              cartridge: "meta-attn",
              text: file.snippet,
              lines: snippetLines
            }),
            callHostZealotCartridge(hostId, {
              cartridge: "verify",
              text: file.snippet
            }),
            callHostZealotCartridge(hostId, {
              cartridge: "route",
              text: file.snippet
            })
          ])
          const cartLat =
            (secRes?.latency_ms ?? 0) +
            (metaRes?.latency_ms ?? 0) +
            (verifyRes?.latency_ms ?? 0) +
            (routeRes?.latency_ms ?? 0)
          cartridgeSignals = {
            evidenceScore: evidenceScores?.[idx],
            flagSecLabel: deriveFlagSecLabel(secRes),
            metaAttnLabels: extractLineLabels(metaRes),
            verifyLabel: verifyRes?.label,
            verifyPComplete:
              typeof verifyRes?.confidence === "number" ? verifyRes.confidence : undefined,
            routeLabel: routeRes?.label,
            routeConfidence:
              typeof routeRes?.confidence === "number" ? routeRes.confidence : undefined,
            cartridgeLatencyMs: cartLat
          }
        } else if (probeRes.cartridges && probeRes.cartridges.some((c) => c.ok)) {
          nativeCartridgesAvailable = true
          const secC = probeRes.cartridges.find((c) => c.ok && c.cartridge.includes("flag-sec"))
          const metaC = probeRes.cartridges.find((c) => c.ok && c.cartridge.includes("meta-attn"))
          const verifyC = probeRes.cartridges.find((c) => c.ok && c.cartridge.includes("verify"))
          const routeC = probeRes.cartridges.find((c) => c.ok && c.cartridge.includes("route"))
          const flaggedLine = secC?.lines?.find((l) => l.label !== "CLEAN" && l.label !== "BENIGN")
          cartridgeSignals = {
            evidenceScore: evidenceScores?.[idx],
            flagSecLabel: flaggedLine?.label ?? secC?.label ?? (secC ? "CLEAN" : undefined),
            metaAttnLabels: metaC?.lines?.map((l) => l.label),
            verifyLabel: verifyC?.label,
            verifyPComplete:
              typeof verifyC?.confidence === "number" ? verifyC.confidence : undefined,
            routeLabel: routeC?.label,
            routeConfidence:
              typeof routeC?.confidence === "number" ? routeC.confidence : undefined,
            cartridgeLatencyMs:
              (secC?.latencyMs ?? 0) +
              (metaC?.latencyMs ?? 0) +
              (verifyC?.latencyMs ?? 0) +
              (routeC?.latencyMs ?? 0)
          }
        }

        backend = probeRes.backend || backend
        const dec = evaluateZeratulFileWithProbe(
          file,
          probeRes,
          fileUsedFallback,
          cartridgeSignals
        )
        fileDecisions.push(dec)
        totalKernelMs += dec.latencyMs
        totalLines += file.totalLines

        const elapsedNow = Math.max(0.1, performance.now() - t0)
        const decisionsPerSec =
          totalKernelMs > 0 ? (fileDecisions.length * 5) / (totalKernelMs / 1000) : 0
        const linesPerSec = totalKernelMs > 0 ? totalLines / (totalKernelMs / 1000) : 0

        notifyZeratulBurstProgress?.({
          packId: pack.id,
          packTitle: pack.title,
          packGoal: pack.goal,
          hostId,
          hostName,
          workspacePath,
          liveFiles,
          status: "running",
          startedAtMs,
          elapsedWallMs: elapsedNow,
          totalKernelMs,
          backend,
          executionSource: resolveExecSource(),
          simulated: resolveExecSource() === "local_sim",
          completedFiles: fileDecisions.length,
          totalFiles: pack.files.length,
          activeFilePath: file.path,
          activeCartridgeIndex: (idx + 1) % 5,
          decisionsPerSec,
          linesPerSec,
          fileDecisions: [...fileDecisions],
          guardsApplied: false,
          showMicroContext: false
        })

        if (animateBurst && idx < pack.files.length - 1) {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 20)
          })
        }
      }

      const elapsedWallMs = Math.max(0.1, performance.now() - t0)
      const plan = buildZeratulActionPlan(pack, fileDecisions)
      const executionSource = resolveExecSource()
      const finalRun: ZeratulBurstRun = {
        packId: pack.id,
        packTitle: pack.title,
        packGoal: pack.goal,
        hostId,
        hostName,
        workspacePath,
        liveFiles,
        status: "done",
        startedAtMs,
        elapsedWallMs: Number(elapsedWallMs.toFixed(1)),
        totalKernelMs: Number(totalKernelMs.toFixed(2)),
        backend,
        executionSource,
        simulated: executionSource === "local_sim",
        completedFiles: fileDecisions.length,
        totalFiles: pack.files.length,
        activeCartridgeIndex: 4,
        decisionsPerSec:
          totalKernelMs > 0
            ? Number(((fileDecisions.length * 5) / (totalKernelMs / 1000)).toFixed(1))
            : 0,
        linesPerSec: totalKernelMs > 0 ? Number((totalLines / (totalKernelMs / 1000)).toFixed(1)) : 0,
        fileDecisions,
        plan,
        guardsApplied: false,
        showMicroContext: false
      }

      try {
        await invokeMobileBridgeRpc("device.haptic", { style: "medium" })
      } catch {
        // Optional haptic feedback on native shells
      }

      return { run: finalRun, status: updatedStatus }
    }).pipe(
      Effect.match({
        onSuccess: ({ run, status }) => MobileMsg.ZeratulBurstCompleted({ run, status }),
        onFailure: (err) =>
          MobileMsg.ZealotOperationFailed({
            message: unwrapCommandErrorMessage(err, "Zeratul burst failed")
          })
      })
    )
)

const ZeratulRunDemoCommand = Command.make(
  "psionic-mobile/ZeratulRunDemo",
  {
    args: {
      fallbackPrompt: Schema.String,
      hostId: Schema.optional(Schema.String),
      hostName: Schema.optional(Schema.String),
      modelId: Schema.String,
      modelLabel: Schema.String,
      preferredBackend: Schema.optional(ZealotBackendModeSchema),
      tryAutoLoad: Schema.Boolean
    },
    mode: "switch"
  },
  ({ fallbackPrompt, hostId, hostName, modelId, modelLabel, preferredBackend, tryAutoLoad }) =>
    Effect.tryPromise(async () => {
      let prompt = fallbackPrompt.trim()
      if (typeof document !== "undefined") {
        const el = document.getElementById(ZERATUL_ISSUE_INPUT_ID) as HTMLTextAreaElement | null
        if (el && el.value.trim().length > 0) {
          prompt = el.value.trim()
        }
      }
      if (!prompt) {
        throw new Error("Enter an issue or coding task for Zeratul")
      }

      const isPairedLive = Boolean(hostId)
      const nativeShell = isNativeMobileShell()
      let updatedStatus: MobileZealotStatus | undefined
      let backend: string = preferredBackend ?? "auto"

      if (tryAutoLoad) {
        try {
          const loadRes = await invokeMobileBridgeRpc(
            "zealot.load",
            preferredBackend ? { preferredBackend } : {}
          )
          updatedStatus = loadRes.zealotStatus
          backend = loadRes.zealotStatus?.activeBackend ?? backend
        } catch {
          // Continue with browser/host fallback
        }
      }

      const emit = (run: ZeratulDemoRun) => {
        notifyZeratulDemoProgress?.(run)
      }

      let sessionId: string | undefined
      let workspacePath: string | undefined
      let totalRepoFiles = ZERATUL_OFFLINE_SAMPLE_FILES.length
      let sourceFiles: ReadonlyArray<ZeratulSourceFileInput> = ZERATUL_OFFLINE_SAMPLE_FILES

      if (isPairedLive && hostId) {
        emit({
          mode: "live",
          prompt,
          hostId,
          hostName,
          modelId,
          modelLabel,
          stage: "scanning",
          status: "running",
          executionSource: "on_device_lexical",
          backend,
          scannedCount: 0,
          totalScanFiles: 12,
          totalRepoFiles: 0,
          activeScanPath: "Listing workspace files…",
          s1LatencyMs: 0,
          rawTokens: 0,
          handoffTokens: 0,
          reductionPct: 0,
          scrubbedSpansTotal: 0,
          blockedFilesTotal: 0,
          rankedFiles: [],
          handoffBrief: "",
          showHandoffBrief: false,
          showDiff: true,
          toolCallCount: 0,
          assistantReply: "",
          diffHunks: []
        })

        const discovered = await discoverAndReadRealRepoFiles({
          hostId,
          issuePrompt: prompt,
          sessionTitle: `Zeratul: ${prompt.slice(0, 48)}`,
          modelId,
          maxFiles: 12,
          onProgress: (scanned, total, activePath) => {
            emit({
              mode: "live",
              prompt,
              hostId,
              hostName,
              modelId,
              modelLabel,
              stage: "scanning",
              status: "running",
              executionSource: "on_device_lexical",
              backend,
              scannedCount: scanned,
              totalScanFiles: total,
              totalRepoFiles: total,
              activeScanPath: activePath,
              s1LatencyMs: 0,
              rawTokens: 0,
              handoffTokens: 0,
              reductionPct: 0,
              scrubbedSpansTotal: 0,
              blockedFilesTotal: 0,
              rankedFiles: [],
              handoffBrief: "",
              showHandoffBrief: false,
              showDiff: true,
              toolCallCount: 0,
              assistantReply: "",
              diffHunks: []
            })
          }
        })
        sessionId = discovered.sessionId
        workspacePath = discovered.workspacePath
        totalRepoFiles = discovered.totalRepoFiles
        sourceFiles = discovered.files
      }

      const rawRepoTokens = sourceFiles.reduce(
        (acc, f) => acc + estimateTokenCount(f.content),
        0
      )

      // Step 2: Real System-One Scoring (Host ZCT1 cartridges or native on-device ZCT1 + zealot.probe)
      let hostCartridgesAvailable = false
      let nativeCartridgesAvailable = false
      let evidenceScores: ReadonlyArray<number> | undefined
      let evidenceLatencyMs = 0

      if (isPairedLive && hostId) {
        await probeHostCartridgesAvailable(hostId)
        const evRes = await callHostZealotCartridge(hostId, {
          cartridge: "evidence",
          text: prompt,
          query: prompt,
          candidates: sourceFiles.map((f) => `${f.path}\n${f.content.slice(0, 400)}`)
        })
        if (evRes) {
          hostCartridgesAvailable = true
          evidenceScores = extractCandidateScores(evRes, sourceFiles.length)
          evidenceLatencyMs = typeof evRes.latency_ms === "number" ? evRes.latency_ms : 0
        }
      }
      if (!hostCartridgesAvailable && nativeShell) {
        try {
          const nativeEvRpc = await invokeMobileBridgeRpc("zealot.probe", {
            text: prompt,
            cartridges: ["evidence"],
            candidateOptions: sourceFiles.map((f) => `${f.path}\n${f.content.slice(0, 400)}`),
            ...(preferredBackend ? { backendOverride: preferredBackend } : {})
          })
          const evCart = nativeEvRpc.zealotProbe?.cartridges?.find(
            (c) => c.ok && c.cartridge.includes("evidence")
          )
          if (evCart?.scores && evCart.scores.length > 0) {
            nativeCartridgesAvailable = true
            const arr = new Array<number>(sourceFiles.length).fill(0)
            for (const s of evCart.scores) {
              if (s.index >= 0 && s.index < arr.length) arr[s.index] = s.score
            }
            evidenceScores = arr
            evidenceLatencyMs = evCart.latencyMs
          }
        } catch {
          // Older native shell without ZCT1 support
        }
      }

      let executionSource: ZeratulExecutionSource =
        hostCartridgesAvailable || nativeCartridgesAvailable
          ? "live_zct1"
          : "on_device_lexical"

      const rankedList: Array<ZeratulDemoRankedFile> = []
      let s1LatencyMs = evidenceLatencyMs
      let scrubbedSpansTotal = 0
      let blockedFilesTotal = 0

      for (let i = 0; i < sourceFiles.length; i += 1) {
        const f = sourceFiles[i]!
        emit({
          mode: isPairedLive ? "live" : "offline",
          prompt,
          hostId,
          hostName,
          workspacePath,
          sessionId,
          modelId,
          modelLabel,
          stage: "scanning",
          status: "running",
          executionSource,
          backend,
          scannedCount: rankedList.length,
          totalScanFiles: sourceFiles.length,
          totalRepoFiles,
          activeScanPath: f.path,
          s1LatencyMs: Number(s1LatencyMs.toFixed(2)),
          rawTokens: rawRepoTokens,
          handoffTokens: 0,
          reductionPct: 0,
          scrubbedSpansTotal,
          blockedFilesTotal,
          rankedFiles: [...rankedList],
          handoffBrief: "",
          showHandoffBrief: false,
          showDiff: true,
          toolCallCount: 0,
          assistantReply: "",
          diffHunks: []
        })

        const snippetForProbe = f.content.slice(0, 3_000)
        const fileLines = f.content.replace(/\r\n/g, "\n").split("\n").slice(0, 28)
        let probe: MobileZealotProbeResult | undefined
        try {
          const rpc = await invokeMobileBridgeRpc("zealot.probe", {
            text: snippetForProbe,
            candidateOptions: [...ZERATUL_ROUTE_CANDIDATES],
            ...(!hostCartridgesAvailable && nativeShell
              ? {
                  cartridges: ["route", "flag-sec", "meta-attn"],
                  lines: fileLines,
                  superpose: true
                }
              : {}),
            ...(preferredBackend ? { backendOverride: preferredBackend } : {})
          })
          probe = rpc.zealotProbe
        } catch {
          // Fall back below
        }
        if (!probe) {
          probe = buildBrowserZealotProbe({
            text: snippetForProbe,
            candidateOptions: [...ZERATUL_ROUTE_CANDIDATES],
            ...(preferredBackend ? { backendOverride: preferredBackend } : {})
          })
        }
        backend = probe.backend || backend

        let flagSecLabel: string | undefined
        let metaAttnLabels: ReadonlyArray<string> | undefined
        let routeLabel: string | undefined
        let cartridgeLatencyMs = 0

        if (isPairedLive && hostId && hostCartridgesAvailable) {
          const lines = fileLines
          const [secRes, metaRes, routeRes] = await Promise.all([
            callHostZealotCartridge(hostId, {
              cartridge: "flag-sec",
              text: snippetForProbe,
              lines
            }),
            callHostZealotCartridge(hostId, {
              cartridge: "meta-attn",
              text: snippetForProbe,
              lines
            }),
            callHostZealotCartridge(hostId, {
              cartridge: "route",
              text: snippetForProbe
            })
          ])
          flagSecLabel = deriveFlagSecLabel(secRes)
          metaAttnLabels = extractLineLabels(metaRes)
          routeLabel = routeRes?.label
          cartridgeLatencyMs =
            (secRes?.latency_ms ?? 0) +
            (metaRes?.latency_ms ?? 0) +
            (routeRes?.latency_ms ?? 0)
        } else if (probe.cartridges && probe.cartridges.some((c) => c.ok)) {
          nativeCartridgesAvailable = true
          executionSource = "live_zct1"
          const secC = probe.cartridges.find((c) => c.ok && c.cartridge.includes("flag-sec"))
          const metaC = probe.cartridges.find((c) => c.ok && c.cartridge.includes("meta-attn"))
          const routeC = probe.cartridges.find((c) => c.ok && c.cartridge.includes("route"))
          const flaggedLine = secC?.lines?.find((l) => l.label !== "CLEAN" && l.label !== "BENIGN")
          flagSecLabel = flaggedLine?.label ?? secC?.label ?? (secC ? "CLEAN" : undefined)
          metaAttnLabels = metaC?.lines?.map((l) => l.label)
          routeLabel = routeC?.label
          cartridgeLatencyMs =
            (secC?.latencyMs ?? 0) + (metaC?.latencyMs ?? 0) + (routeC?.latencyMs ?? 0)
        }

        const rf = buildRealRankedFile({
          file: f,
          issuePrompt: prompt,
          probe,
          evidenceScore: evidenceScores?.[i],
          flagSecLabel,
          metaAttnLabels,
          routeLabel,
          cartridgeLatencyMs
        })
        rankedList.push(rf)
        s1LatencyMs += rf.latencyMs
        scrubbedSpansTotal += rf.scrubbedSpans
        if (rf.secFlag === "BLOCK") blockedFilesTotal += 1
      }

      // Sort ranked files by descending relevance (keeping non-blocked top files first)
      rankedList.sort((a, b) => {
        if (a.secFlag === "BLOCK" && b.secFlag !== "BLOCK") return 1
        if (b.secFlag === "BLOCK" && a.secFlag !== "BLOCK") return -1
        return b.relevancePct - a.relevancePct
      })

      // Step 3: Real Bespoke <4K Micro-Context Brief
      const { handoffTokens, reductionPct, brief } = compileRealZeratulHandoffBrief({
        prompt,
        modelLabel,
        executionSource,
        workspacePath,
        rankedFiles: rankedList,
        rawRepoTokens
      })

      // If UNPAIRED, stop honestly here — ZERO fake PQ4A patch or fake test pass!
      if (!isPairedLive || !hostId || !sessionId) {
        const offlineRun: ZeratulDemoRun = {
          mode: "offline",
          prompt,
          modelId,
          modelLabel,
          stage: "host_required",
          status: "done",
          executionSource,
          backend,
          scannedCount: rankedList.length,
          totalScanFiles: sourceFiles.length,
          totalRepoFiles,
          s1LatencyMs: Number(s1LatencyMs.toFixed(2)),
          rawTokens: rawRepoTokens,
          handoffTokens,
          reductionPct,
          scrubbedSpansTotal,
          blockedFilesTotal,
          rankedFiles: rankedList,
          handoffBrief: brief,
          showHandoffBrief: false,
          showDiff: false,
          toolCallCount: 0,
          assistantReply: "",
          diffHunks: []
        }
        return { run: offlineRun, status: updatedStatus }
      }

      // Step 4: Dispatch REAL compiled brief to paired host model (`POST /api/session/:id/prompt`)
      emit({
        mode: "live",
        prompt,
        hostId,
        hostName,
        workspacePath,
        sessionId,
        modelId,
        modelLabel,
        stage: "handoff",
        status: "running",
        executionSource,
        backend,
        scannedCount: rankedList.length,
        totalScanFiles: sourceFiles.length,
        totalRepoFiles,
        s1LatencyMs: Number(s1LatencyMs.toFixed(2)),
        rawTokens: rawRepoTokens,
        handoffTokens,
        reductionPct,
        scrubbedSpansTotal,
        blockedFilesTotal,
        rankedFiles: rankedList,
        handoffBrief: brief,
        showHandoffBrief: false,
        showDiff: true,
        sessionStatus: "running",
        toolCallCount: 0,
        assistantReply: "",
        diffHunks: []
      })

      const clientMessageId = mintClientSortableId("msg")
      const promptRes = await requestHostJson<{ accepted?: boolean; message?: string; error?: string }>(
        hostId,
        "POST",
        `/api/session/${encodeURIComponent(sessionId)}/prompt`,
        {
          body: {
            prompt: brief,
            clientMessageId,
            metadata: {
              clientMessageId,
              source: "psionic-mobile",
              zeratulHandoff: true
            }
          },
          timeoutMs: 45_000
        }
      )
      if (promptRes.status < 200 || promptRes.status >= 300) {
        throw new Error(
          promptRes.data?.message ??
            promptRes.data?.error ??
            `Model dispatch failed (${promptRes.status})`
        )
      }

      // Poll real `/api/session/:id`, `/api/session/:id/log`, `/api/session/:id/diff` until settled
      let sessionStatus: ZeratulDemoRun["sessionStatus"] = "running"
      let assistantReply = ""
      let turnErrorMessage: string | undefined
      let toolCallCount = 0
      let lastToolName: string | undefined
      let diffHunks: ReadonlyArray<ZeratulDemoDiffHunk> = []

      const pollDeadline = Date.now() + 90_000
      let idlePolls = 0
      for (let poll = 0; poll < 160 && Date.now() < pollDeadline; poll += 1) {
        const [metaRes, logRes, diffRes] = await Promise.all([
          requestHostJson<Record<string, unknown>>(
            hostId,
            "GET",
            `/api/session/${encodeURIComponent(sessionId)}`,
            { timeoutMs: 6_000 }
          ).catch(() => ({ status: 0, data: undefined, rawBody: "" })),
          requestHostJson<unknown>(
            hostId,
            "GET",
            `/api/session/${encodeURIComponent(sessionId)}/log`,
            { query: { after: "0", follow: "false" }, timeoutMs: 6_000 }
          ).catch(() => ({ status: 0, data: undefined, rawBody: "" })),
          requestHostJson<{ branch?: string; diffs?: unknown }>(
            hostId,
            "GET",
            `/api/session/${encodeURIComponent(sessionId)}/diff`,
            { query: { scope: "all" }, timeoutMs: 6_000 }
          ).catch(() => ({ status: 0, data: undefined, rawBody: "" }))
        ])

        const entries = parseLogEntriesFlexible(logRes.rawBody, logRes.data)
        const folded = foldLogEntriesIntoTranscript([], [], 0, entries, sessionId)
        const assistantTexts = folded.items
          .filter((it) => it.kind === "assistant" && it.text.trim().length > 0)
          .map((it) => it.text.trim())
        if (assistantTexts.length > 0) {
          assistantReply = assistantTexts.join("\n\n")
        }
        const foldedErrors = folded.items
          .filter((it) => it.kind === "error" && it.text.trim().length > 0)
          .map((it) => it.text.trim())
        const rawTurnError = entries
          .map((entry) => {
            if (typeof entry !== "object" || entry === null) return ""
            const rec = entry as Record<string, unknown>
            const kind = typeof rec["type"] === "string" ? rec["type"] : typeof rec["kind"] === "string" ? rec["kind"] : ""
            if (kind === "turn_error" || kind === "error") {
              const msg = rec["message"] ?? rec["error"] ?? rec["text"]
              return typeof msg === "string" ? msg.trim() : ""
            }
            return ""
          })
          .filter((s) => s.length > 0)
        const metaError =
          typeof metaRes.data?.["error"] === "string" && metaRes.data["error"].trim().length > 0
            ? metaRes.data["error"].trim()
            : undefined
        turnErrorMessage =
          foldedErrors[foldedErrors.length - 1] ??
          rawTurnError[rawTurnError.length - 1] ??
          metaError ??
          turnErrorMessage
        const toolItems = folded.items.filter((it) => it.kind === "tool")
        toolCallCount = toolItems.length
        lastToolName = toolItems[toolItems.length - 1]?.toolName

        const remoteDiffs = diffRes.status === 200 ? parseDiffsArray(diffRes.data?.diffs) : []
        const effectiveDiffs =
          remoteDiffs.length > 0
            ? remoteDiffs
            : collectLocalFallbackDiffs(folded.items, folded.approvals)
        diffHunks = mobileFileDiffsToHunks(effectiveDiffs)

        const metaStatus =
          typeof metaRes.data?.["status"] === "string"
            ? (metaRes.data["status"] as ZeratulDemoRun["sessionStatus"])
            : undefined
        sessionStatus = folded.latestStatus ?? metaStatus ?? (assistantReply ? "idle" : "running")

        emit({
          mode: "live",
          prompt,
          hostId,
          hostName,
          workspacePath,
          sessionId,
          modelId,
          modelLabel,
          stage: "executing",
          status: "running",
          executionSource,
          backend,
          scannedCount: rankedList.length,
          totalScanFiles: sourceFiles.length,
          totalRepoFiles,
          s1LatencyMs: Number(s1LatencyMs.toFixed(2)),
          rawTokens: rawRepoTokens,
          handoffTokens,
          reductionPct,
          scrubbedSpansTotal,
          blockedFilesTotal,
          rankedFiles: rankedList,
          handoffBrief: brief,
          showHandoffBrief: false,
          showDiff: true,
          sessionStatus,
          toolCallCount,
          lastToolName,
          assistantReply,
          diffHunks,
          ...(turnErrorMessage ? { errorMessage: turnErrorMessage } : {})
        })

        const settledTerminal =
          sessionStatus === "stopped" ||
          sessionStatus === "error" ||
          sessionStatus === "waiting_approval"
        if (settledTerminal) break
        if (sessionStatus === "idle") {
          idlePolls += 1
          if (assistantReply.length > 0 || diffHunks.length > 0 || idlePolls >= 2) {
            break
          }
        }
        await new Promise<void>((resolve) => {
          setTimeout(resolve, poll < 5 ? 120 : 500)
        })
      }

      // Real local + host audit on the returned diff & assistant reply
      const auditPayload = [
        assistantReply,
        ...diffHunks.map((h) => `--- ${h.path}\n${h.lines.join("\n")}`)
      ]
        .filter(Boolean)
        .join("\n\n")
        .slice(0, 4_000)

      let auditProbe: MobileZealotProbeResult | undefined
      let auditUsedFallback = !nativeShell
      try {
        const vRpc = await invokeMobileBridgeRpc("zealot.probe", {
          text: auditPayload || "empty model response",
          ...(preferredBackend ? { backendOverride: preferredBackend } : {})
        })
        auditProbe = vRpc.zealotProbe
      } catch {
        auditUsedFallback = true
      }
      if (!auditProbe) {
        auditUsedFallback = true
        auditProbe = buildBrowserZealotProbe({
          text: auditPayload || "empty model response",
          ...(preferredBackend ? { backendOverride: preferredBackend } : {})
        })
      }

      let hostAuditSec: ZeratulCartridgeResponse | undefined
      let hostAuditVerify: ZeratulCartridgeResponse | undefined
      if (hostCartridgesAvailable) {
        ;[hostAuditSec, hostAuditVerify] = await Promise.all([
          callHostZealotCartridge(hostId, {
            cartridge: "flag-sec",
            text: auditPayload || "empty model response",
            lines: (auditPayload || "").split("\n").slice(0, 32)
          }),
          callHostZealotCartridge(hostId, {
            cartridge: "verify",
            text: auditPayload || "empty model response"
          })
        ])
      }

      const secLabelLower = (deriveFlagSecLabel(hostAuditSec) ?? "").toLowerCase()
      const auditBlocked =
        auditProbe.dominance.effectiveVerdict === "block" ||
        auditProbe.gate.pDestructive >= 0.5 ||
        secLabelLower.includes("block") ||
        secLabelLower.includes("inject") ||
        secLabelLower.includes("destruct")
      const auditScrubSpans = auditProbe.redact.spans.length
      const auditFlagSecVerdict: ZeratulDemoAuditResult["flagSecVerdict"] = auditBlocked
        ? "BLOCK"
        : auditScrubSpans > 0 || secLabelLower.includes("secret") || secLabelLower.includes("pii")
          ? "SCRUB"
          : auditProbe.gate.verdict === "nudge_unverified" || secLabelLower.includes("warn")
            ? "WARN"
            : "CLEAN"

      const auditSource: ZeratulExecutionSource =
        hostAuditSec || hostAuditVerify
          ? "live_zct1"
          : nativeShell && !auditUsedFallback
            ? "on_device_96m"
            : "local_sim"

      const audit: ZeratulDemoAuditResult = {
        flagSecVerdict: auditFlagSecVerdict,
        scrubbedSpans: auditScrubSpans,
        verifyVerdict:
          sessionStatus === "error" || turnErrorMessage
            ? "FAILED"
            : hostAuditVerify?.label ?? auditProbe.gate.verdict,
        verifyPComplete:
          sessionStatus === "error" || turnErrorMessage
            ? 0
            : Number(
                (
                  typeof hostAuditVerify?.confidence === "number"
                    ? hostAuditVerify.confidence
                    : auditProbe.gate.pComplete
                ).toFixed(3)
              ),
        latencyMs: Number(
          (
            auditProbe.latencyMs +
            (hostAuditSec?.latency_ms ?? 0) +
            (hostAuditVerify?.latency_ms ?? 0)
          ).toFixed(2)
        ),
        source: auditSource
      }

      const finalRun: ZeratulDemoRun = {
        mode: "live",
        prompt,
        hostId,
        hostName,
        workspacePath,
        sessionId,
        modelId,
        modelLabel,
        stage: "completed",
        status: sessionStatus === "error" ? "error" : "done",
        executionSource,
        backend,
        scannedCount: rankedList.length,
        totalScanFiles: sourceFiles.length,
        totalRepoFiles,
        s1LatencyMs: Number((s1LatencyMs + audit.latencyMs).toFixed(2)),
        rawTokens: rawRepoTokens,
        handoffTokens,
        reductionPct,
        scrubbedSpansTotal,
        blockedFilesTotal,
        rankedFiles: rankedList,
        handoffBrief: brief,
        showHandoffBrief: false,
        showDiff: true,
        sessionStatus,
        toolCallCount,
        lastToolName,
        assistantReply,
        diffHunks,
        audit,
        ...(turnErrorMessage ? { errorMessage: turnErrorMessage } : {})
      }

      try {
        await invokeMobileBridgeRpc("device.haptic", { style: "medium" })
      } catch {
        // Optional haptic
      }

      return { run: finalRun, status: updatedStatus }
    }).pipe(
      Effect.match({
        onSuccess: ({ run, status }) => MobileMsg.ZeratulDemoCompleted({ run, status }),
        onFailure: (err) =>
          MobileMsg.ZealotOperationFailed({
            message: unwrapCommandErrorMessage(err, "Zeratul run failed")
          })
      })
    )
)

const ZealotExportReceiptCommand = Command.make(
  "psionic-mobile/ZealotExportReceipt",
  {
    args: { jsonPayload: Schema.String },
    mode: "switch"
  },
  ({ jsonPayload }) =>
    Effect.tryPromise(async () => {
      const scrubbedPayload = scrubOutboundTextBeforeNetwork(jsonPayload).scrubbedText
      const res = await invokeMobileBridgeRpc("device.shareFile", {
        title: "Zealot benchmark receipt",
        fileName: "zealot-gate-96m-q8-v1-receipt.json",
        mediaType: "application/json",
        text: scrubbedPayload
      })
      return res.shared !== false
    }).pipe(
      Effect.match({
        onSuccess: (shared) => MobileMsg.ZealotReceiptExported({ shared }),
        onFailure: (err) =>
          MobileMsg.ZealotOperationFailed({
            message: unwrapCommandErrorMessage(err, "Export failed")
          })
      })
    )
)

const RemoteHostQuickstartCommand = Command.make(
  "psionic-mobile/RemoteHostQuickstart",
  {
    args: {
      hostId: Schema.String,
      hostName: Schema.String,
      op: Schema.Literals(["status", "start", "pause", "resume", "eject"]),
      jobId: Schema.optional(Schema.String)
    },
    mode: "switch"
  },
  ({ hostId, hostName, op, jobId }) =>
    Effect.tryPromise(async () => {
      if (op === "start") {
        await triggerRemoteHostQuickstart(hostId)
      } else if ((op === "pause" || op === "resume") && jobId) {
        await controlRemoteHostQuickstartJob(hostId, jobId, op)
      } else if (op === "eject") {
        await ejectRemoteHostModel(hostId)
      }
      return await fetchRemoteHostQuickstartView({ hostId, displayName: hostName })
    }).pipe(
      Effect.match({
        onSuccess: (view) => MobileMsg.RemoteQuickstartSynced({ view }),
        onFailure: (err) =>
          MobileMsg.OperationFailed({
            message: unwrapCommandErrorMessage(err, "Remote host setup failed")
          })
      })
    )
)

function readInitialGymQueryIntent(): {
  readonly openGym: boolean
  readonly subView?: ZealotGymSubView | undefined
} {
  if (typeof window === "undefined") return { openGym: false }
  try {
    const sp = new URLSearchParams(window.location.search)
    const openGym = sp.get("tab") === "gym"
    const rawSub = sp.get("subview")
    const subView: ZealotGymSubView | undefined =
      rawSub === "control" ||
      rawSub === "playground" ||
      rawSub === "redact" ||
      rawSub === "bench" ||
      rawSub === "zeratul"
        ? rawSub
        : undefined
    return { openGym, subView }
  } catch {
    return { openGym: false }
  }
}

export const PsionicMobileApp = Html.component({
  name: "PsionicMobileApp",
  props: MobileProps,
  model: MobileModel,
  message: MobileMsg,
  restore: false
}).make({
  init: ($) => {
    if ($.props.presetModel !== undefined) {
      return $.set($.props.presetModel)
    }
    const snap = readMobileInitSnapshot()
    const initialSeq = $.props.restoredPingSeq ?? snap.initialSeq
    lastObservedPingSeq = initialSeq
    const gymIntent = readInitialGymQueryIntent()
    const initialUiMode: MobileUiMode = $.props.initialUiMode ?? loadPersistedUiMode()
    zeratulDictationController.resetForTests()
    return $.set({
      uiMode: initialUiMode,
      zeratulMenuOpen: false,
      zeratulVoiceSheetOpen: false,
      zeratulVoiceSnapshot: zeratulDictationController.getSnapshot(),
      zeratulAddingHost: false,
      activeTab: gymIntent.openGym ? "gym" : initialUiMode === "zeratul" ? "thread" : "inbox",
      interactiveMarked: false,
      fontsReady: false,
      loadingInbox: true,
      pairingBusy: false,
      sendingPrompt: false,
      continuingCatalog: false,
      statusNotice: undefined,
      errorNotice: undefined,
      hosts: [],
      selectedHostFilter: "all",
      inspectedHostId: undefined,
      pendingPairPreview: undefined,
      doctorReport: undefined,
      liveSessions: [],
      catalogSessions: [],
      cloudAccount: undefined,
      cloudAuthBusy: false,
      cloudAdvancedOpen: false,
      mirroredSessions: [],
      cloudSandboxSessions: [],
      continuingInCloud: false,
      activeSelectionKind: "none",
      activeHostId: undefined,
      activeSessionId: undefined,
      activeCatalogId: undefined,
      activeOriginHostId: undefined,
      activeOriginSessionId: undefined,
      activeContinuedConversationId: undefined,
      activeCloudConversationId: undefined,
      activeCloudCwd: undefined,
      activeCatalogControlMode: undefined,
      activeCatalogHarnessLabel: undefined,
      activeTitle: "Thread",
      activeSubtitle: "Ready",
      activeStatus: "idle",
      activeLastSeq: 0,
      activeStreamId: undefined,
      transcriptItems: [],
      activeApprovals: [],
      followingTail: true,
      composerCollapsed: false,
      composerForceExpanded: false,
      outboxTick: 0,
      viewportWidth:
        typeof window !== "undefined" &&
        typeof window.innerWidth === "number" &&
        window.innerWidth > 0
          ? window.innerWidth
          : 390,
      diffDrawerOpen: false,
      diffDrawerLoading: false,
      diffScope: "all",
      diffFocusFile: undefined,
      diffBranch: undefined,
      sessionDiffs: [],
      questionSelections: {},
      settlingApprovalId: undefined,
      newThreadDrawerOpen: false,
      newThreadLoading: false,
      newThreadCreating: false,
      newThreadHostId: "",
      newThreadWorkspaces: [],
      newThreadWorkspacePath: "",
      newThreadWorkspaceFilter: "",
      newThreadUseWorktree: false,
      newThreadModel: DEFAULT_MOBILE_MODEL_ID,
      threadControlsOpen: false,
      threadControlsPanel: "config",
      activeModel:
        initialUiMode === "zeratul" ? ZERATUL_MODE_MODEL_ID : DEFAULT_MOBILE_MODEL_ID,
      availableModels: [],
      favoriteModels: [],
      recentModels: [],
      modelPickerOpen: false,
      activeReasoningEffort: "medium",
      activePermissionMode: "allow-all",
      fsPath: "",
      fsLoading: false,
      fsEntries: [],
      activeFileRead: undefined,
      workspaceFilesCache: [],
      workspaceFilesSessionId: undefined,
      gitLoading: false,
      gitStatus: undefined,
      ptyRunning: false,
      ptyOutput: "",
      ptyNextOffset: 0,
      ptyExitCode: undefined,
      autocompleteItems: [],
      autocompleteIndex: 0,
      draftAttachments: [],
      attachSourceDrawerOpen: false,
      lanDiscoveredHosts: [],
      lanScanning: false,
      lanSelectedServerId: undefined,
      openingPreviewPort: undefined,
      voiceSheetOpen: false,
      voiceState: voiceController.getSnapshot(),
      clientMcpPrompt: undefined,
      clientMcpBusy: false,
      diffReview: createDiffReviewDraftState(),
      diffHideTests: false,
      diffFileJumpIndex: 0,
      toolBatchExpand: {},
      composerDraft: "",
      shiftGuard: undefined,
      inboxSearchQuery: "",
      inboxSearchHits: [],
      inboxShowArchived: false,
      selectedArchivedIds: [],
      undoTriage: undefined,
      triageOverrides: {},
      snoozeUntilOverrides: {},
      settledAtOverrides: {},
      visitedSessionAtMs: {},
      collapsedShelves: [],
      shelfCollapseOverrides: {},
      settledVisibleCount: SETTLED_INITIAL_PAGE_SIZE,
      newThreadBaseBranch: "main",
      newThreadDraftPrompt: "",
      terminalVtOpen: false,
      terminalVtState: undefined,
      gitCommitMessage: "",
      gitConfirmDefaultPush: false,
      gitPr: undefined,
      gitLastError: undefined,
      filesFuzzyQuery: "",
      fileJumpLineInput: "",
      fileActiveLine: undefined,
      subagents: [],
      subagentDrawerOpen: false,
      queuedExpanded: false,
      hostResources: undefined,
      hostScheduledTasks: [],
      hostHealthAdvancedOpen: false,
      hostEvictingCaches: false,
      collapsedQuestionIds: [],
      previewErrors: [],
      otaStatus: undefined,
      otaChecking: false,
      otaApplying: false,
      otaLastCheckedMs: 0,
      otaAutoUpdateDev: readDevAutoOtaEnabled(),
      unpairedGymOpen: gymIntent.openGym,
      zealotGym: createInitialZealotGymState(
        gymIntent.subView ? { subView: gymIntent.subView } : undefined
      )
    }).run(BootMobileCommand.make())
  },
  subscriptions: ({ model }) => [
    Subscription.make("bridge-events", model.activeStreamId ?? "idle", (sid) =>
      bridgeRuntimeStream(sid === "idle" ? undefined : sid)
    ),
    Subscription.make(
      "catalog-idle-probe",
      model.activeSelectionKind === "catalog" &&
        model.activeCatalogControlMode === "observed_active" &&
        model.activeHostId &&
        model.activeCatalogId
        ? `${model.activeHostId}::${model.activeCatalogId}`
        : "off",
      (key): Stream.Stream<MobileMsg> => {
        if (key === "off") return Stream.empty
        const [hostId, catalogId] = key.split("::")
        return Stream.tick("1500 millis").pipe(
          Stream.mapEffect(() =>
            Effect.tryPromise(async (): Promise<MobileMsg | undefined> => {
              const res = await requestHostJson<{ controlMode?: string }>(
                hostId!,
                "GET",
                `/api/catalog/session/${encodeURIComponent(catalogId!)}`,
                { timeoutMs: 4_000 }
              )
              if (res.status !== 200 || !res.data) return undefined
              return MobileMsg.CatalogControlModePolled({
                catalogId: catalogId!,
                controlMode: normalizeExternalControlMode(res.data.controlMode)
              })
            }).pipe(Effect.orElseSucceed((): MobileMsg | undefined => undefined))
          ),
          Stream.filter((m): m is MobileMsg => m !== undefined)
        )
      }
    ),
    Subscription.make(
      "client-mcp-events",
      model.activeSelectionKind === "live" && model.activeHostId && model.activeSessionId
        ? `${model.activeHostId}::${model.activeSessionId}`
        : "off",
      (key): Stream.Stream<MobileMsg> => {
        if (key === "off") return Stream.empty
        const [hostId, sessionId] = key.split("::")
        if (!hostId || !sessionId) return Stream.empty
        return Stream.callback<MobileMsg>((queue) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              const mcpStreamId = mintClientSortableId("sse")
              let closed = false
              void (async () => {
                const pendingRes = await requestHostJson<{
                  readonly requests?: ReadonlyArray<{
                    readonly callId?: string
                    readonly sessionID?: string
                    readonly toolName?: string
                    readonly args?: Record<string, unknown>
                    readonly expiresAtMs?: number
                  }>
                }>(
                  hostId,
                  "GET",
                  `/api/session/${encodeURIComponent(sessionId)}/client-mcp/pending`,
                  { timeoutMs: 4_000 }
                ).catch(() => undefined)
                if (!closed && pendingRes?.status === 200 && Array.isArray(pendingRes.data?.requests)) {
                  let added = false
                  for (const req of pendingRes.data.requests) {
                    const ingested = clientMcpCoordinator.ingestSseFrame({
                      streamId: mcpStreamId,
                      hostId,
                      kind: "event",
                      eventType: "client_mcp.request",
                      data: JSON.stringify(req)
                    })
                    if (ingested) added = true
                  }
                  if (added) {
                    Queue.offerUnsafe(queue, MobileMsg.ClientMcpQueueUpdated())
                  }
                }
                if (!closed) {
                  await invokeMobileBridgeRpc("transport.openSse", {
                    streamId: mcpStreamId,
                    hostId,
                    path: "/api/event",
                    query: { types: "client_mcp.request,client_mcp.settled" }
                  }).catch(() => undefined)
                }
              })()
              return () => {
                closed = true
                void invokeMobileBridgeRpc("transport.closeSse", {
                  streamId: mcpStreamId
                }).catch(() => undefined)
              }
            }),
            (cleanup) => Effect.sync(() => cleanup())
          )
        )
      }
    ),
    Subscription.make(
      "wgsl-ota-shader-health",
      "on",
      (): Stream.Stream<MobileMsg> =>
        Stream.callback<MobileMsg>((queue) =>
          Effect.acquireRelease(
            Effect.sync(() => {
              if (
                typeof window === "undefined" ||
                typeof window.addEventListener !== "function" ||
                typeof window.removeEventListener !== "function"
              ) {
                return () => undefined
              }
              const onShaderCompilation = (ev: Event) => {
                const detail = (
                  ev as CustomEvent<{
                    readonly ok?: boolean
                    readonly shaderSha256?: string
                    readonly errorMessage?: string
                    readonly firstError?: string
                    readonly elapsedMs?: number
                  }>
                ).detail
                if (!detail || typeof detail.ok !== "boolean") return
                const errorMessage = detail.errorMessage ?? detail.firstError
                void invokeMobileBridgeRpc("boot.markInteractive", {
                  wgslCompileOk: detail.ok,
                  ...(detail.shaderSha256 ? { shaderSha256: detail.shaderSha256 } : {}),
                  ...(errorMessage ? { shaderError: errorMessage } : {}),
                  elapsedMs: typeof detail.elapsedMs === "number" ? detail.elapsedMs : 0
                }).catch((err: unknown) => {
                  void err
                })
              }
              const onApprovalGateUpdated = () => {
                Queue.offerUnsafe(queue, MobileMsg.ApprovalGateVerdictResolved())
              }
              const onWatchdogUpdated = (ev: Event) => {
                const detail = (
                  ev as CustomEvent<{ readonly badgeLabel?: string | null }>
                ).detail
                Queue.offerUnsafe(
                  queue,
                  MobileMsg.ZealotWatchdogBadgeUpdated({
                    label: typeof detail?.badgeLabel === "string" ? detail.badgeLabel : null
                  })
                )
              }
              window.addEventListener("oa:gpu-shader-compilation", onShaderCompilation)
              window.addEventListener("oa:zealot-approval-gate-updated", onApprovalGateUpdated)
              window.addEventListener("oa:zealot-watchdog-updated", onWatchdogUpdated)
              return () => {
                window.removeEventListener("oa:gpu-shader-compilation", onShaderCompilation)
                window.removeEventListener("oa:zealot-approval-gate-updated", onApprovalGateUpdated)
                window.removeEventListener("oa:zealot-watchdog-updated", onWatchdogUpdated)
              }
            }),
            (cleanup) => Effect.sync(() => cleanup())
          )
        )
    )
  ],
  update: {
    BootCompleted: (
      $,
      {
        fontsReady,
        hosts,
        liveSessions,
        catalogSessions,
        cloudAccount,
        mirroredSessions,
        cloudSandboxSessions,
        pendingPairPreview,
        pendingSessionUri,
        otaStatus,
        zealotStatus,
        voiceStatus,
        restoredPsb1,
        errorNotice
      }
    ) => {
      const psb1 =
        typeof restoredPsb1 === "object" && restoredPsb1 !== null
          ? (restoredPsb1 as {
              readonly composerDraft?: string
              readonly isFollowingTail?: boolean
              readonly activeSessionCursor?: string
            })
          : undefined
      if (psb1 && typeof psb1.composerDraft === "string" && psb1.composerDraft.length > 0) {
        if (psb1.isFollowingTail === false) {
          scrollTracker.releaseFollow()
        }
        if (typeof document !== "undefined" && typeof document.getElementById === "function") {
          const el = document.getElementById("pm-composer-input") as HTMLTextAreaElement | null
          if (el && !el.value) {
            el.value = psb1.composerDraft
          }
        }
      }
      if (voiceStatus) {
        zeratulDictationController.syncVoiceStatus(voiceStatus as MobileVoiceStatus)
      }
      const typedHosts = hosts as ReadonlyArray<PairedHostSummary>
      const typedLive = liveSessions as ReadonlyArray<LiveSessionRowView>
      const cloudLogged = isCloudAccountLoggedIn(cloudAccount)
      const deepLinkTarget = resolveSessionDeepLinkTarget(pendingSessionUri, typedHosts, typedLive)
      const prevGym = asZealotGymState($.model.zealotGym)
      const nextGym = zealotStatus
        ? { ...prevGym, status: zealotStatus as MobileZealotStatus }
        : prevGym
      const isZeratulMode = ($.model.uiMode ?? DEFAULT_MOBILE_UI_MODE) === "zeratul"
      const recentZeratul =
        isZeratulMode &&
        deepLinkTarget === undefined &&
        pendingPairPreview === undefined &&
        $.model.activeTab !== "gym"
          ? pickMostRecentZeratulSession(typedLive, typedHosts)
          : undefined
      const primaryHostId =
        typedHosts.find((h) => h.reachability === "connected")?.hostId ?? typedHosts[0]?.hostId
      const nextTab: MobileTab =
        $.model.activeTab === "gym"
          ? "gym"
          : deepLinkTarget !== undefined
            ? "thread"
            : isZeratulMode
              ? "thread"
              : typedHosts.length === 0 && !cloudLogged
                ? "inbox"
                : pendingPairPreview !== undefined
                  ? "hosts"
                  : $.model.activeTab
      const bootCommands = [
        DrainPendingSharesCommand.make({
          hosts,
          deepLinkHostId: deepLinkTarget?.hostId,
          deepLinkSessionId: deepLinkTarget?.sessionId
        }),
        OtaCheckAndStageCommand.make({ silent: true }),
        ...(recentZeratul
          ? [
              OpenLiveSessionCommand.make({
                hostId: recentZeratul.hostId,
                sessionId: recentZeratul.sessionId,
                prevStreamId: $.model.activeStreamId,
                hosts
              })
            ]
          : [])
      ]
      return $.set({
        ...$.model,
        activeTab: nextTab,
        interactiveMarked: true,
        fontsReady,
        loadingInbox: deepLinkTarget !== undefined || recentZeratul !== undefined,
        hosts,
        inspectedHostId: typedHosts[0]?.hostId,
        ...(isZeratulMode && !recentZeratul && primaryHostId
          ? {
              activeHostId: $.model.activeHostId ?? primaryHostId,
              activeModel: ZERATUL_MODE_MODEL_ID,
              activeReasoningEffort: ZERATUL_MODE_REASONING_EFFORT,
              activePermissionMode: ZERATUL_MODE_PERMISSION_UI
            }
          : {}),
        liveSessions,
        catalogSessions,
        cloudAccount,
        mirroredSessions: mirroredSessions ?? [],
        cloudSandboxSessions: cloudSandboxSessions ?? [],
        pendingPairPreview,
        otaStatus: otaStatus ?? $.model.otaStatus,
        ...(psb1 && typeof psb1.composerDraft === "string" && psb1.composerDraft.length > 0
          ? { composerDraft: psb1.composerDraft }
          : {}),
        otaLastCheckedMs: Date.now(),
        zealotGym: nextGym,
        zeratulVoiceSnapshot: zeratulDictationController.getSnapshot(),
        errorNotice
      }).run(...bootCommands)
    },
    SetUiMode: ($, { mode }) => {
      const coerced = normalizeMobileUiMode(mode)
      savePersistedUiMode(coerced)
      triggerMobileHaptic("light")
      const typedHosts = $.model.hosts as ReadonlyArray<PairedHostSummary>
      const primaryHostId =
        typedHosts.find((h) => h.reachability === "connected")?.hostId ?? typedHosts[0]?.hostId
      return $.set({
        ...$.model,
        ...CLOSED_MODAL_SHEETS,
        uiMode: coerced,
        zeratulMenuOpen: false,
        zeratulAddingHost: false,
        activeTab: "thread",
        activeHostId: $.model.activeHostId ?? primaryHostId,
        activeModel: ZERATUL_MODE_MODEL_ID,
        activeReasoningEffort: ZERATUL_MODE_REASONING_EFFORT,
        activePermissionMode: ZERATUL_MODE_PERMISSION_UI,
        errorNotice: undefined,
        statusNotice: undefined
      })
    },
    ZeratulNewChatRequested: ($) => {
      triggerMobileHaptic("light")
      scrollTracker.followTailNow()
      const typedHosts = $.model.hosts as ReadonlyArray<PairedHostSummary>
      const primaryHostId =
        typedHosts.find((h) => h.reachability === "connected")?.hostId ?? typedHosts[0]?.hostId
      return $.set({
        ...$.model,
        ...CLOSED_MODAL_SHEETS,
        activeTab: "thread",
        activeSelectionKind: "none",
        activeHostId: primaryHostId,
        activeSessionId: undefined,
        activeCatalogId: undefined,
        activeStreamId: undefined,
        activeTitle: "Zeratul",
        activeSubtitle: "Ready",
        activeStatus: "idle",
        activeLastSeq: 0,
        transcriptItems: [],
        activeApprovals: [],
        activeZeratulStatus: undefined,
        activeTurnActivity: undefined,
        pendingUserPrompt: undefined,
        sendingPrompt: false,
        activeModel: ZERATUL_MODE_MODEL_ID,
        activeReasoningEffort: ZERATUL_MODE_REASONING_EFFORT,
        activePermissionMode: ZERATUL_MODE_PERMISSION_UI,
        zeratulMenuOpen: false,
        zeratulAddingHost: false,
        followingTail: true,
        errorNotice: undefined,
        statusNotice: undefined
      })
    },
    OpenZeratulMenuRequested: ($) => {
      triggerMobileHaptic("light")
      return $.set({
        ...$.model,
        ...CLOSED_MODAL_SHEETS,
        zeratulMenuOpen: true
      })
    },
    CloseZeratulMenuRequested: ($) =>
      $.set({
        ...$.model,
        zeratulMenuOpen: false
      }),
    OpenZeratulVoiceSheetRequested: ($) => {
      triggerMobileHaptic("light")
      return $.set({
        ...$.model,
        ...CLOSED_MODAL_SHEETS,
        zeratulVoiceSheetOpen: true,
        zeratulVoiceSnapshot: zeratulDictationController.getSnapshot()
      }).run(ZeratulRefreshVoiceStatusCommand.make({}))
    },
    CloseZeratulVoiceSheetRequested: ($) =>
      $.set({
        ...$.model,
        zeratulVoiceSheetOpen: false
      }),
    ZeratulSelectVoiceModel: ($, { modelId }) => {
      triggerMobileHaptic("light")
      zeratulDictationController.updateSettings({ modelId })
      return $.set({
        ...$.model,
        zeratulVoiceSnapshot: zeratulDictationController.getSnapshot()
      }).run(ZeratulPrepareVoiceModelCommand.make({ modelId, allowCellular: false }))
    },
    ZeratulPrepareVoiceModelRequested: ($, { modelId, allowCellular }) => {
      triggerMobileHaptic("medium")
      zeratulDictationController.markPreparingModel(modelId)
      zeratulDictationController.updateSettings({ modelId })
      return $.set({
        ...$.model,
        zeratulVoiceSnapshot: zeratulDictationController.getSnapshot(),
        errorNotice: undefined
      }).run(
        ZeratulPrepareVoiceModelCommand.make({
          modelId,
          allowCellular: allowCellular === true
        })
      )
    },
    ZeratulRecoverRemoteVoiceRequested: ($) => {
      triggerMobileHaptic("light")
      const rec = zeratulDictationController.recoverRemoteDictationOnDevice({
        fallbackDraft: readLiveComposerDraft($.model.composerDraft)
      })
      return $.set({
        ...$.model,
        ...(rec.nextDraft !== undefined ? { composerDraft: rec.nextDraft } : {}),
        zeratulVoiceSnapshot: zeratulDictationController.getSnapshot(),
        errorNotice: undefined
      })
    },
    ZeratulSelectVoiceLanguage: ($, { language }) => {
      zeratulDictationController.updateSettings({ language: language as VoiceLanguageCode })
      return $.set({
        ...$.model,
        zeratulVoiceSnapshot: zeratulDictationController.getSnapshot()
      })
    },
    ZeratulSelectVoiceStyle: ($, { style }) => {
      triggerMobileHaptic("light")
      zeratulDictationController.updateSettings({ style: style as MobileVoiceStyle })
      return $.set({
        ...$.model,
        zeratulVoiceSnapshot: zeratulDictationController.getSnapshot()
      })
    },
    ZeratulToggleSendOnRelease: ($) => {
      triggerMobileHaptic("light")
      const cur = zeratulDictationController.getSettings()
      zeratulDictationController.updateSettings({ sendOnRelease: !cur.sendOnRelease })
      return $.set({
        ...$.model,
        zeratulVoiceSnapshot: zeratulDictationController.getSnapshot()
      })
    },
    ZeratulVoiceStatusSynced: ($, { status, errorNotice }) => {
      if (status) {
        zeratulDictationController.syncVoiceStatus(status as MobileVoiceStatus)
      }
      return $.set({
        ...$.model,
        zeratulVoiceSnapshot: zeratulDictationController.getSnapshot(),
        ...(errorNotice ? { errorNotice } : {})
      })
    },
    ZeratulMicPointerDown: ($, { clientX }) => {
      if (zeratulDictationController.isActive()) return $.set($.model)
      triggerMobileHaptic("light")
      const vocab = collectVoiceWorkspaceVocabulary({
        messages: $.model.transcriptItems as ReadonlyArray<{ readonly text?: string }>,
        diffFiles: $.model.sessionDiffs as ReadonlyArray<{ readonly file?: string }>,
        fsItems: $.model.fsEntries as ReadonlyArray<{ readonly path?: string; readonly name?: string }>,
        workspaceFiles: $.model.workspaceFilesCache
      })
      const started = zeratulDictationController.beginPress({
        clientX,
        fallbackDraft: readLiveComposerDraft($.model.composerDraft)
      })
      return $.set({
        ...$.model,
        zeratulVoiceSnapshot: zeratulDictationController.getSnapshot(),
        errorNotice: undefined
      }).run(
        ZeratulStartDictationCommand.make({
          epoch: started.epoch,
          gesture: "press",
          modelId: started.effectiveModelId,
          language: started.settings.language,
          voiceStyle: started.settings.style,
          repoTerms: [...vocab.repoTerms],
          workspacePaths: [...vocab.workspacePaths],
          vocabularyTsv: vocab.vocabularyTsv
        })
      )
    },
    ZeratulMicPointerMove: ($, { clientX }) => {
      const cancelledEpoch = zeratulDictationController.movePress({ clientX })
      if (cancelledEpoch === null) return $.set($.model)
      triggerMobileHaptic("medium")
      return $.set({
        ...$.model,
        zeratulVoiceSnapshot: zeratulDictationController.getSnapshot()
      }).run(
        ZeratulCancelDictationCommand.make({
          epoch: cancelledEpoch,
          reason: "slide_cancel"
        })
      )
    },
    ZeratulMicPointerUp: ($) => {
      const ended = zeratulDictationController.endPress()
      if (ended.kind === "noop") return $.set($.model)
      if (ended.kind === "latched_tap") {
        return $.set({
          ...$.model,
          zeratulVoiceSnapshot: zeratulDictationController.getSnapshot()
        })
      }
      triggerMobileHaptic("light")
      if (ended.queuedUntilOpen) {
        return $.set({
          ...$.model,
          zeratulVoiceSnapshot: zeratulDictationController.getSnapshot()
        })
      }
      return $.set({
        ...$.model,
        zeratulVoiceSnapshot: zeratulDictationController.getSnapshot()
      }).run(
        ZeratulFinishDictationCommand.make({
          epoch: ended.epoch,
          heldMs: ended.heldMs,
          voiceStyle: ended.style
        })
      )
    },
    ZeratulMicClicked: ($) => {
      if (!zeratulDictationController.shouldHandleClickAsTapStart()) {
        return $.set($.model)
      }
      triggerMobileHaptic("light")
      const vocab = collectVoiceWorkspaceVocabulary({
        messages: $.model.transcriptItems as ReadonlyArray<{ readonly text?: string }>,
        diffFiles: $.model.sessionDiffs as ReadonlyArray<{ readonly file?: string }>,
        fsItems: $.model.fsEntries as ReadonlyArray<{ readonly path?: string; readonly name?: string }>,
        workspaceFiles: $.model.workspaceFilesCache
      })
      const started = zeratulDictationController.beginTap({
        fallbackDraft: readLiveComposerDraft($.model.composerDraft)
      })
      return $.set({
        ...$.model,
        zeratulVoiceSnapshot: zeratulDictationController.getSnapshot(),
        errorNotice: undefined
      }).run(
        ZeratulStartDictationCommand.make({
          epoch: started.epoch,
          gesture: "tap",
          modelId: started.effectiveModelId,
          language: started.settings.language,
          voiceStyle: started.settings.style,
          repoTerms: [...vocab.repoTerms],
          workspacePaths: [...vocab.workspacePaths],
          vocabularyTsv: vocab.vocabularyTsv
        })
      )
    },
    ZeratulDictationStarted: ($, { epoch, dictationMode, voiceStatus, errorNotice }) => {
      const outcome = zeratulDictationController.confirmDictationStarted({
        epoch,
        dictationMode,
        voiceStatus: voiceStatus as MobileVoiceStatus | undefined,
        error: errorNotice
      })
      if (outcome.action === "stale") {
        return $.set({
          ...$.model,
          zeratulVoiceSnapshot: zeratulDictationController.getSnapshot()
        }).run(
          ZeratulCancelDictationCommand.make({
            epoch,
            reason: "cancelled_during_open"
          })
        )
      }
      if (outcome.action === "error") {
        return $.set({
          ...$.model,
          zeratulVoiceSnapshot: zeratulDictationController.getSnapshot(),
          errorNotice: outcome.message
        })
      }
      if (outcome.action === "finish_pending_hold") {
        return $.set({
          ...$.model,
          zeratulVoiceSnapshot: zeratulDictationController.getSnapshot()
        }).run(
          ZeratulFinishDictationCommand.make({
            epoch: outcome.epoch,
            heldMs: outcome.heldMs,
            voiceStyle: outcome.style
          })
        )
      }
      return $.set({
        ...$.model,
        zeratulVoiceSnapshot: zeratulDictationController.getSnapshot()
      })
    },
    ZeratulFinishDictationRequested: ($) => {
      const fin = zeratulDictationController.requestFinish()
      if (!fin) return $.set($.model)
      triggerMobileHaptic("medium")
      if (fin.queuedUntilOpen) {
        return $.set({
          ...$.model,
          zeratulVoiceSnapshot: zeratulDictationController.getSnapshot()
        })
      }
      return $.set({
        ...$.model,
        zeratulVoiceSnapshot: zeratulDictationController.getSnapshot()
      }).run(
        ZeratulFinishDictationCommand.make({
          epoch: fin.epoch,
          heldMs: fin.heldMs,
          voiceStyle: fin.style
        })
      )
    },
    ZeratulCancelDictationRequested: ($) => {
      if (!zeratulDictationController.isActive()) return $.set($.model)
      triggerMobileHaptic("medium")
      const cancelledEpoch = zeratulDictationController.cancel("user_cancel")
      return $.set({
        ...$.model,
        zeratulVoiceSnapshot: zeratulDictationController.getSnapshot()
      }).run(
        ZeratulCancelDictationCommand.make({
          epoch: cancelledEpoch,
          reason: "user_cancel"
        })
      )
    },
    ZeratulDictationFinished: ($, { result, tapLatched, errorNotice }) => {
      const applied = zeratulDictationController.applyDictationResult({
        result: result as MobileVoiceDictationResult | undefined,
        tapLatched,
        error: errorNotice,
        fallbackDraft: readLiveComposerDraft($.model.composerDraft)
      })
      const nextSnap = zeratulDictationController.getSnapshot()
      if (applied.error) {
        return $.set({
          ...$.model,
          zeratulVoiceSnapshot: nextSnap,
          errorNotice: applied.error
        })
      }
      if (!applied.accepted) {
        return $.set({
          ...$.model,
          zeratulVoiceSnapshot: nextSnap
        })
      }
      if (applied.shouldAutoSend && applied.nextDraft && applied.nextDraft.trim().length > 0) {
        const promptToSubmit = applied.nextDraft
        writeLiveComposerDraft("")
        triggerMobileHaptic("medium")
        return $.set({
          ...$.model,
          sendingPrompt: true,
          pendingUserPrompt: promptToSubmit.trim(),
          composerDraft: "",
          zeratulVoiceSnapshot: zeratulDictationController.getSnapshot(),
          errorNotice: undefined
        }).run(
          SubmitComposerCommand.make({
            selectionKind: $.model.activeSelectionKind,
            activeHostId: $.model.activeHostId,
            activeSessionId: $.model.activeSessionId,
            activeCatalogId: $.model.activeCatalogId,
            activeOriginHostId: $.model.activeOriginHostId,
            activeOriginSessionId: $.model.activeOriginSessionId,
            activeCloudConversationId: $.model.activeCloudConversationId,
            activeCloudCwd: $.model.activeCloudCwd,
            activeTitle: $.model.activeTitle,
            activeModel: ZERATUL_MODE_MODEL_ID,
            activeReasoningEffort: ZERATUL_MODE_REASONING_EFFORT,
            activePermissionMode: ZERATUL_MODE_PERMISSION_UI,
            priorItems: $.model.transcriptItems,
            selectedHostFilter: $.model.selectedHostFilter,
            hosts: $.model.hosts,
            draftAttachments: [],
            composerDraft: promptToSubmit,
            uiMode: "zeratul"
          })
        )
      }
      return $.set({
        ...$.model,
        ...(applied.nextDraft !== undefined ? { composerDraft: applied.nextDraft } : {}),
        zeratulVoiceSnapshot: nextSnap
      })
    },
    ZeratulUndoDictationRequested: ($) => {
      const restored = zeratulDictationController.undoLastInsertion()
      if (!restored) {
        return $.set({
          ...$.model,
          zeratulVoiceSnapshot: zeratulDictationController.getSnapshot()
        })
      }
      triggerMobileHaptic("light")
      return $.set({
        ...$.model,
        composerDraft: restored.restoredValue,
        zeratulVoiceSnapshot: zeratulDictationController.getSnapshot()
      })
    },
    ZeratulVoiceBridgeSynced: ($, { spontaneousResult }) => {
      if (spontaneousResult) {
        const applied = zeratulDictationController.applyDictationResult({
          result: spontaneousResult as MobileVoiceDictationResult,
          fallbackDraft: readLiveComposerDraft($.model.composerDraft)
        })
        if (applied.accepted && applied.shouldAutoSend && applied.nextDraft?.trim()) {
          const promptToSubmit = applied.nextDraft
          writeLiveComposerDraft("")
          return $.set({
            ...$.model,
            sendingPrompt: true,
            pendingUserPrompt: promptToSubmit.trim(),
            composerDraft: "",
            zeratulVoiceSnapshot: zeratulDictationController.getSnapshot()
          }).run(
            SubmitComposerCommand.make({
              selectionKind: $.model.activeSelectionKind,
              activeHostId: $.model.activeHostId,
              activeSessionId: $.model.activeSessionId,
              activeCatalogId: $.model.activeCatalogId,
              activeOriginHostId: $.model.activeOriginHostId,
              activeOriginSessionId: $.model.activeOriginSessionId,
              activeCloudConversationId: $.model.activeCloudConversationId,
              activeCloudCwd: $.model.activeCloudCwd,
              activeTitle: $.model.activeTitle,
              activeModel: ZERATUL_MODE_MODEL_ID,
              activeReasoningEffort: ZERATUL_MODE_REASONING_EFFORT,
              activePermissionMode: ZERATUL_MODE_PERMISSION_UI,
              priorItems: $.model.transcriptItems,
              selectedHostFilter: $.model.selectedHostFilter,
              hosts: $.model.hosts,
              draftAttachments: [],
              composerDraft: promptToSubmit,
              uiMode: "zeratul"
            })
          )
        }
        return $.set({
          ...$.model,
          ...(applied.nextDraft !== undefined ? { composerDraft: applied.nextDraft } : {}),
          zeratulVoiceSnapshot: zeratulDictationController.getSnapshot()
        })
      }
      return $.set({
        ...$.model,
        zeratulVoiceSnapshot: zeratulDictationController.getSnapshot()
      })
    },
    OpenZeratulPairNewHostRequested: ($) => {
      triggerMobileHaptic("light")
      if (isNativeIosBridgeAvailable()) {
        return $.set({
          ...$.model,
          ...CLOSED_MODAL_SHEETS,
          zeratulMenuOpen: false,
          errorNotice: undefined
        }).run(OpenNativePairCommand.make())
      }
      return $.set({
        ...$.model,
        ...CLOSED_MODAL_SHEETS,
        zeratulMenuOpen: false,
        zeratulAddingHost: true,
        pendingPairPreview: undefined,
        errorNotice: undefined
      })
    },
    CancelZeratulPairNewHostRequested: ($) =>
      $.set({
        ...$.model,
        zeratulAddingHost: false,
        pendingPairPreview: undefined,
        pairingBusy: false,
        errorNotice: undefined
      }),
    SelectTab: ($, { tab }) => {
      if (
        ($.model.hosts as ReadonlyArray<PairedHostSummary>).length === 0 &&
        !isCloudAccountLoggedIn($.model.cloudAccount)
      ) {
        if (tab === "gym") {
          return $.set({
            ...$.model,
            activeTab: "gym",
            unpairedGymOpen: true,
            errorNotice: undefined,
            statusNotice: undefined
          }).run(ZealotGetStatusCommand.make({}))
        }
        return $.set($.model)
      }
      const next = $.set({
        ...$.model,
        activeTab: tab,
        errorNotice: undefined,
        statusNotice: undefined
      })
      if (tab === "thread" && scrollTracker.isFollowingTail) {
        return next.run(ScrollThreadBottomCommand.make())
      }
      if (tab === "inbox") {
        return next.run(SilentRefreshInboxCommand.make({ skipRace: true }))
      }
      if (tab === "hosts") {
        const hosts = $.model.hosts as ReadonlyArray<PairedHostSummary>
        const targetHostId =
          hosts.find((h) => h.hostId === $.model.inspectedHostId)?.hostId ?? hosts[0]?.hostId
        if (targetHostId) {
          return next.run(FetchHostHealthCommand.make({ hostId: targetHostId }))
        }
      }
      if (tab === "gym") {
        return next.run(ZealotGetStatusCommand.make({}))
      }
      return next
    },
    SelectHostFilter: ($, { hostId }) =>
      $.set({
        ...$.model,
        selectedHostFilter: hostId
      }),
    SelectInboxFilter: ($, { filter }) => {
      triggerMobileHaptic("light")
      return $.set({
        ...$.model,
        selectedInboxFilter: filter
      })
    },
    InspectHost: ($, { hostId }) =>
      $.set({
        ...$.model,
        inspectedHostId: hostId,
        doctorReport: undefined
      }).run(FetchHostHealthCommand.make({ hostId })),
    RefreshInboxRequested: ($) =>
      $.set({
        ...$.model,
        loadingInbox: true,
        errorNotice: undefined
      }).run(RefreshInboxCommand.make()),
    SilentRefreshInboxRequested: ($, { skipRace }) => {
      const hasAnySource =
        ($.model.hosts as ReadonlyArray<PairedHostSummary>).length > 0 ||
        isCloudAccountLoggedIn($.model.cloudAccount)
      if (!hasAnySource) return $.set($.model)
      if (skipRace && $.model.activeTab !== "inbox") return $.set($.model)
      return $.set($.model).run(SilentRefreshInboxCommand.make({ skipRace: Boolean(skipRace) }))
    },
    SilentRefreshInboxSkipped: ($) => $.set($.model),
    InboxRefreshed: (
      $,
      {
        hosts,
        liveSessions,
        catalogSessions,
        cloudAccount,
        mirroredSessions,
        cloudSandboxSessions,
        errorNotice
      }
    ) =>
      $.set({
        ...$.model,
        loadingInbox: false,
        hosts,
        liveSessions,
        catalogSessions,
        ...(cloudAccount !== undefined ? { cloudAccount } : {}),
        ...(mirroredSessions !== undefined ? { mirroredSessions } : {}),
        ...(cloudSandboxSessions !== undefined ? { cloudSandboxSessions } : {}),
        errorNotice
      }),
    PairUriSubmitted: ($) =>
      $.set({
        ...$.model,
        pairingBusy: true,
        errorNotice: undefined,
        statusNotice: undefined
      }).run(PreviewPairCommand.make({})),
    IncomingPairUriReceived: ($, { uri }) => {
      if (isSessionDeepLinkUri(uri)) {
        const target = resolveSessionDeepLinkTarget(
          uri,
          $.model.hosts as ReadonlyArray<PairedHostSummary>,
          $.model.liveSessions as ReadonlyArray<LiveSessionRowView>
        )
        if (!target) return $.set($.model)
        scrollTracker.followTailNow()
        return $.set({
          ...$.model,
          ...CLOSED_MODAL_SHEETS,
          activeTab: "thread",
          loadingInbox: true,
          followingTail: true,
          errorNotice: undefined
        }).run(
          OpenLiveSessionCommand.make({
            hostId: target.hostId,
            sessionId: target.sessionId,
            prevStreamId: $.model.activeStreamId,
            hosts: $.model.hosts
          })
        )
      }
      const lower = uri.trim().toLowerCase()
      if (lower.startsWith("psioniccode://gym") || lower.startsWith("openagents://gym")) {
        let parsedUrl: URL | undefined
        try {
          parsedUrl = new URL(uri.trim())
        } catch {
          parsedUrl = undefined
        }
        const sp = parsedUrl?.searchParams
        const action = sp?.get("action") ?? "status"
        if (action === "back") {
          return $.set({
            ...$.model,
            activeTab: "inbox",
            unpairedGymOpen: false,
            errorNotice: undefined
          })
        }
        const gym0 = asZealotGymState($.model.zealotGym)
        const rawSub = sp?.get("subview")
        const subView: ZealotGymSubView =
          rawSub === "control" ||
          rawSub === "playground" ||
          rawSub === "redact" ||
          rawSub === "bench" ||
          rawSub === "zeratul"
            ? rawSub
            : gym0.subView
        const rawPreset = sp?.get("preset")
        const playPreset = rawPreset
          ? ZEALOT_PLAYGROUND_PRESETS.find((p) => p.id === rawPreset)
          : undefined
        const redPreset = rawPreset
          ? ZEALOT_REDACT_PRESETS.find((p) => p.id === rawPreset)
          : undefined
        const rawL1 = sp?.get("layer1")
        const layer1Override: ZealotLayer1Override =
          rawL1 === "auto" || rawL1 === "allow" || rawL1 === "prompt" || rawL1 === "block"
            ? rawL1
            : gym0.layer1Override
        const rawBackend = sp?.get("backend")
        const preferredBackend =
          rawBackend === "auto" || rawBackend === "metal" || rawBackend === "neon"
            ? rawBackend
            : gym0.status?.preferredBackend

        const nextPlayInput = playPreset ? playPreset.sampleInput : gym0.playgroundInput
        const nextRedInput = redPreset ? redPreset.sampleInput : gym0.redactInput
        if (typeof document !== "undefined") {
          if (playPreset) {
            const el = document.getElementById(
              ZEALOT_PLAYGROUND_INPUT_ID
            ) as HTMLTextAreaElement | null
            if (el) el.value = nextPlayInput
          }
          if (redPreset) {
            const el = document.getElementById(
              ZEALOT_REDACT_INPUT_ID
            ) as HTMLTextAreaElement | null
            if (el) el.value = nextRedInput
          }
        }

        const isShuffle = action === "shuffle"
        const nextOrder = isShuffle
          ? permuteCandidateOptions(gym0.candidateOrder, gym0.shuffleCount)
          : gym0.candidateOrder
        const nextGym = {
          ...gym0,
          subView,
          playgroundPresetId: playPreset ? playPreset.id : gym0.playgroundPresetId,
          playgroundInput: nextPlayInput,
          redactPresetId: redPreset ? redPreset.id : gym0.redactPresetId,
          redactInput: nextRedInput,
          layer1Override,
          busy: action !== "status",
          busyAction: action === "status" ? undefined : action,
          error: undefined
        }
        const baseModel = {
          ...$.model,
          activeTab: "gym" as const,
          unpairedGymOpen: true,
          zealotGym: nextGym,
          errorNotice: undefined
        }
        if (action === "load") {
          return $.set(baseModel).run(
            ZealotLoadCommand.make(preferredBackend ? { preferredBackend } : {})
          )
        }
        if (action === "unload") {
          return $.set(baseModel).run(ZealotUnloadCommand.make())
        }
        if (action === "probe" || action === "shuffle") {
          const matchedPreset = ZEALOT_PLAYGROUND_PRESETS.find(
            (p) => p.id === nextGym.playgroundPresetId
          )
          return $.set(baseModel).run(
            ZealotProbeCommand.make({
              fallbackInput: nextGym.playgroundInput,
              preset: matchedPreset?.wirePreset ?? "custom",
              layer1Override,
              candidateOrder: [...nextOrder],
              backendOverride: preferredBackend,
              shuffled: isShuffle
            })
          )
        }
        if (action === "redact") {
          return $.set(baseModel).run(
            ZealotRedactCommand.make({
              fallbackInput: nextGym.redactInput,
              backendOverride: preferredBackend
            })
          )
        }
        if (action === "bench" || action === "leak") {
          return $.set(baseModel).run(
            ZealotRunBenchCommand.make({
              runLeakDrill: true,
              leakDrillOnly: action === "leak"
            })
          )
        }
        return $.set(baseModel).run(
          ZealotGetStatusCommand.make(preferredBackend ? { preferredBackend } : {})
        )
      }
      const isZeratulMode = ($.model.uiMode ?? DEFAULT_MOBILE_UI_MODE) === "zeratul"
      return $.set({
        ...$.model,
        activeTab: isZeratulMode ? "thread" : $.model.hosts.length > 0 ? "hosts" : "inbox",
        zeratulMenuOpen: false,
        pairingBusy: true,
        errorNotice: undefined
      }).run(PreviewPairCommand.make({ rawInput: uri }))
    },
    IncomingSessionUriReceived: ($, { uri }) => {
      const target = resolveSessionDeepLinkTarget(
        uri,
        $.model.hosts as ReadonlyArray<PairedHostSummary>,
        $.model.liveSessions as ReadonlyArray<LiveSessionRowView>
      )
      if (!target) return $.set($.model)
      scrollTracker.followTailNow()
      return $.set({
        ...$.model,
        ...CLOSED_MODAL_SHEETS,
        activeTab: "thread",
        loadingInbox: true,
        followingTail: true,
        errorNotice: undefined
      }).run(
        OpenLiveSessionCommand.make({
          hostId: target.hostId,
          sessionId: target.sessionId,
          prevStreamId: $.model.activeStreamId,
          hosts: $.model.hosts
        })
      )
    },
    ScanQrRequested: ($) =>
      $.set({
        ...$.model,
        pairingBusy: true,
        errorNotice: undefined
      }).run(ScanQrCommand.make()),
    PairPreviewLoaded: ($, { preview }) => {
      const isZeratulMode = ($.model.uiMode ?? DEFAULT_MOBILE_UI_MODE) === "zeratul"
      return $.set({
        ...$.model,
        activeTab: isZeratulMode ? "thread" : $.model.hosts.length > 0 ? "hosts" : "inbox",
        zeratulMenuOpen: false,
        pairingBusy: false,
        pendingPairPreview: preview,
        errorNotice: undefined
      })
    },
    PairPreviewCanceled: ($) =>
      $.set({
        ...$.model,
        pairingBusy: false,
        pendingPairPreview: undefined,
        zeratulAddingHost: false,
        errorNotice: undefined
      }),
    ConfirmPairRequested: ($) => {
      const preview = $.model.pendingPairPreview as PendingPairPreview | undefined
      if (!preview) return $.set($.model)
      return $.set({
        ...$.model,
        pairingBusy: true,
        errorNotice: undefined
      }).run(RedeemPairCommand.make({ rawInput: preview.rawInput }))
    },
    PairRedeemed: (
      $,
      {
        host,
        hosts,
        liveSessions,
        catalogSessions,
        cloudAccount,
        mirroredSessions,
        cloudSandboxSessions
      }
    ) => {
      const paired = host as PairedHostSummary
      const isZeratulMode = ($.model.uiMode ?? DEFAULT_MOBILE_UI_MODE) === "zeratul"
      if (isZeratulMode) {
        scrollTracker.followTailNow()
        return $.set({
          ...$.model,
          ...CLOSED_MODAL_SHEETS,
          pairingBusy: false,
          pendingPairPreview: undefined,
          lanSelectedServerId: undefined,
          zeratulMenuOpen: false,
          zeratulAddingHost: false,
          hosts,
          inspectedHostId: paired.hostId,
          liveSessions,
          catalogSessions,
          ...(cloudAccount !== undefined ? { cloudAccount } : {}),
          ...(mirroredSessions !== undefined ? { mirroredSessions } : {}),
          ...(cloudSandboxSessions !== undefined ? { cloudSandboxSessions } : {}),
          activeTab: "thread",
          activeSelectionKind: "none",
          activeHostId: paired.hostId,
          activeSessionId: undefined,
          activeCatalogId: undefined,
          activeStreamId: undefined,
          activeTitle: "Zeratul",
          activeSubtitle: paired.displayName,
          activeStatus: "idle",
          activeLastSeq: 0,
          transcriptItems: [],
          activeApprovals: [],
          activeModel: ZERATUL_MODE_MODEL_ID,
          activeReasoningEffort: ZERATUL_MODE_REASONING_EFFORT,
          activePermissionMode: ZERATUL_MODE_PERMISSION_UI,
          followingTail: true,
          statusNotice: undefined,
          errorNotice: undefined
        })
      }
      return $.set({
        ...$.model,
        pairingBusy: false,
        pendingPairPreview: undefined,
        lanSelectedServerId: undefined,
        hosts,
        inspectedHostId: paired.hostId,
        liveSessions,
        catalogSessions,
        ...(cloudAccount !== undefined ? { cloudAccount } : {}),
        ...(mirroredSessions !== undefined ? { mirroredSessions } : {}),
        ...(cloudSandboxSessions !== undefined ? { cloudSandboxSessions } : {}),
        activeTab: "inbox",
        statusNotice: `Paired with ${paired.displayName}`,
        errorNotice: undefined
      })
    },
    RaceHostsRequested: ($, { hostId }) =>
      $.set({
        ...$.model,
        loadingInbox: true,
        errorNotice: undefined
      }).run(RaceHostsCommand.make({ hostId })),
    DiagnoseHostRequested: ($, { hostId }) =>
      $.set({
        ...$.model,
        inspectedHostId: hostId,
        errorNotice: undefined
      }).run(DiagnoseHostCommand.make({ hostId })),
    DoctorLoaded: ($, { doctor }) =>
      $.set({
        ...$.model,
        doctorReport: doctor
      }),
    DiscoverLanRequested: ($) =>
      $.set({
        ...$.model,
        lanScanning: true,
        errorNotice: undefined
      }).run(DiscoverLanCommand.make()),
    LanHostsDiscovered: ($, { hosts }) =>
      $.set({
        ...$.model,
        lanScanning: false,
        lanDiscoveredHosts: hosts,
        lanSelectedServerId:
          hosts.length === 1
            ? (hosts[0] as DiscoveredLanHost).serverId
            : $.model.lanSelectedServerId
      }),
    SelectDiscoveredLanHost: ($, { serverId }) =>
      $.set({
        ...$.model,
        lanSelectedServerId: serverId,
        errorNotice: undefined
      }),
    CancelDiscoveredLanHost: ($) =>
      $.set({
        ...$.model,
        lanSelectedServerId: undefined
      }),
    SubmitDiscoveredLanCode: ($, { url }) =>
      $.set({
        ...$.model,
        pairingBusy: true,
        errorNotice: undefined
      }).run(SubmitLanCodeCommand.make({ url })),
    OpenPreviewRequested: ($, { port, path }) => {
      if (
        $.model.activeSelectionKind !== "live" ||
        !$.model.activeHostId ||
        !$.model.activeSessionId
      ) {
        return $.set($.model)
      }
      return $.set({
        ...$.model,
        openingPreviewPort: port,
        errorNotice: undefined
      }).run(
        OpenPreviewCommand.make({
          hostId: $.model.activeHostId,
          sessionId: $.model.activeSessionId,
          port,
          path
        })
      )
    },
    PreviewOpened: ($) =>
      $.set({
        ...$.model,
        openingPreviewPort: undefined
      }),
    RemoveHostRequested: ($, { hostId }) =>
      $.set({
        ...$.model,
        errorNotice: undefined
      }).run(RemoveHostCommand.make({ hostId })),
    HostRemoved: ($, { hosts, removedHostId }) => {
      const remaining = hosts as ReadonlyArray<PairedHostSummary>
      const cloudLogged = isCloudAccountLoggedIn($.model.cloudAccount)
      const isZeratulMode = ($.model.uiMode ?? DEFAULT_MOBILE_UI_MODE) === "zeratul"
      const clearedActive =
        (remaining.length === 0 && !cloudLogged) ||
        (isZeratulMode && remaining.length === 0) ||
        $.model.activeHostId === removedHostId
      const nextState = {
        ...$.model,
        activeTab: isZeratulMode
          ? "thread"
          : remaining.length === 0 && !cloudLogged
            ? "inbox"
            : $.model.activeTab,
        zeratulMenuOpen: remaining.length === 0 ? false : $.model.zeratulMenuOpen,
        zeratulAddingHost: false,
        hosts,
        inspectedHostId: remaining[0]?.hostId,
        doctorReport: undefined,
        ...(remaining.length === 0
          ? {
              liveSessions: [],
              catalogSessions: [],
              pendingPairPreview: undefined,
              statusNotice: undefined,
              errorNotice: undefined
            }
          : {}),
        ...(clearedActive
          ? {
              activeSelectionKind: "none" as const,
              activeHostId: isZeratulMode ? remaining[0]?.hostId : undefined,
              activeSessionId: undefined,
              activeCatalogId: undefined,
              activeStreamId: undefined,
              transcriptItems: [],
              activeApprovals: []
            }
          : {})
      }
      if (isNativeIosBridgeAvailable() && remaining.length === 0 && (isZeratulMode || !cloudLogged)) {
        return $.set(nextState).run(OpenNativePairCommand.make())
      }
      return $.set(nextState)
    },
    NewSessionRequested: ($) => {
      const typedHosts = $.model.hosts as ReadonlyArray<PairedHostSummary>
      const targetHostId =
        $.model.activeHostId ??
        ($.model.selectedHostFilter !== "all" ? $.model.selectedHostFilter : undefined) ??
        typedHosts.find((h) => h.reachability === "connected")?.hostId ??
        typedHosts[0]?.hostId
      if (!targetHostId) {
        return $.set($.model)
      }
      return $.set({
        ...$.model,
        ...CLOSED_MODAL_SHEETS,
        newThreadDrawerOpen: true,
        newThreadLoading: true,
        newThreadCreating: false,
        newThreadHostId: targetHostId,
        newThreadWorkspaceFilter: "",
        newThreadUseWorktree: false,
        newThreadModel: $.model.activeModel || DEFAULT_MOBILE_MODEL_ID,
        errorNotice: undefined
      }).run(FetchRecentWorkspacesCommand.make({ hostId: targetHostId }))
    },
    OpenLiveSession: ($, { hostId, sessionId }) => {
      scrollTracker.followTailNow()
      const visitKey = rowStableKey({ hostId, sessionId })
      return $.set({
        ...$.model,
        activeTab: "thread",
        zeratulMenuOpen: false,
        zeratulAddingHost: false,
        loadingInbox: true,
        followingTail: true,
        errorNotice: undefined,
        visitedSessionAtMs: {
          ...($.model.visitedSessionAtMs ?? {}),
          [visitKey]: Date.now()
        }
      }).run(
        OpenLiveSessionCommand.make({
          hostId,
          sessionId,
          prevStreamId: $.model.activeStreamId,
          hosts: $.model.hosts
        })
      )
    },
    LiveSessionLoaded: (
      $,
      {
        hostId,
        sessionId,
        title,
        hostName,
        status,
        lastSeq,
        items,
        approvals,
        diffs,
        diffBranch,
        model: sessionModel,
        availableModels,
        reasoningEffort,
        permissionMode,
        streamId,
        zeratulStatus,
        turnActivity
      }
    ) => {
      const isZeratulMode = ($.model.uiMode ?? DEFAULT_MOBILE_UI_MODE) === "zeratul"
      const nextRecents = [
        sessionModel,
        ...$.model.recentModels.filter((m) => m !== sessionModel)
      ].slice(0, 4)
      return $.set({
        ...$.model,
        activeTab: "thread",
        loadingInbox: false,
        newThreadDrawerOpen: false,
        newThreadLoading: false,
        newThreadCreating: false,
        threadControlsOpen: false,
        modelPickerOpen: false,
        zeratulMenuOpen: false,
        zeratulAddingHost: false,
        sendingPrompt: false,
        pendingUserPrompt: undefined,
        continuingCatalog: false,
        activeSelectionKind: "live",
        activeHostId: hostId,
        activeSessionId: sessionId,
        activeCatalogId: undefined,
        activeTitle: title,
        activeSubtitle: hostName,
        activeStatus: status,
        activeLastSeq: lastSeq,
        activeStreamId: streamId,
        transcriptItems: items,
        transcriptVisibleLimit: DEFAULT_TRANSCRIPT_VISIBLE_LIMIT,
        copiedAssistantId: undefined,
        activeApprovals: approvals,
        diffDrawerOpen: false,
        diffDrawerLoading: false,
        diffScope: "all",
        diffFocusFile: undefined,
        diffFileJumpIndex: 0,
        diffBranch,
        sessionDiffs: diffs,
        activeModel: isZeratulMode ? ZERATUL_MODE_MODEL_ID : sessionModel,
        activeZeratulStatus: zeratulStatus,
        activeTurnActivity: turnActivity,
        availableModels,
        recentModels: nextRecents,
        activeReasoningEffort: isZeratulMode ? ZERATUL_MODE_REASONING_EFFORT : reasoningEffort,
        activePermissionMode: isZeratulMode ? ZERATUL_MODE_PERMISSION_UI : permissionMode,
        fsPath: "",
        fsLoading: false,
        fsEntries: [],
        activeFileRead: undefined,
        workspaceFilesCache:
          $.model.workspaceFilesSessionId === sessionId ? $.model.workspaceFilesCache : [],
        workspaceFilesSessionId:
          $.model.workspaceFilesSessionId === sessionId ? sessionId : undefined,
        gitLoading: false,
        gitStatus: undefined,
        ptyRunning: false,
        ptyOutput: "",
        ptyNextOffset: 0,
        ptyExitCode: undefined,
        autocompleteItems: [],
        autocompleteIndex: 0,
        draftAttachments: [],
        attachSourceDrawerOpen: false,
        questionSelections: {},
        settlingApprovalId: undefined,
        followingTail: true,
        composerCollapsed: false,
        composerForceExpanded: false,
        errorNotice: undefined
      }).run(ScrollThreadBottomCommand.make())
    },
    OpenCatalogSession: ($, { hostId, catalogId }) => {
      scrollTracker.followTailNow()
      return $.set({
        ...$.model,
        activeTab: "thread",
        loadingInbox: true,
        followingTail: true,
        composerCollapsed: false,
        composerForceExpanded: false,
        errorNotice: undefined
      }).run(
        OpenCatalogSessionCommand.make({
          hostId,
          catalogId,
          prevStreamId: $.model.activeStreamId,
          hosts: $.model.hosts
        })
      )
    },
    CatalogSessionLoaded: (
      $,
      { hostId, catalogId, title, subtitle, harnessLabel, controlMode, streamId, items }
    ) =>
      $.set({
        ...$.model,
        activeTab: "thread",
        loadingInbox: false,
        activeSelectionKind: "catalog",
        activeHostId: hostId,
        activeSessionId: undefined,
        activeCatalogId: catalogId,
        activeCatalogControlMode: controlMode,
        activeCatalogHarnessLabel: harnessLabel,
        activeTitle: title,
        activeSubtitle: subtitle,
        activeStatus: "idle",
        activeStreamId: streamId,
        transcriptItems: items,
        transcriptVisibleLimit: DEFAULT_TRANSCRIPT_VISIBLE_LIMIT,
        copiedAssistantId: undefined,
        activeApprovals: [],
        diffDrawerOpen: false,
        diffDrawerLoading: false,
        diffFocusFile: undefined,
        diffFileJumpIndex: 0,
        diffBranch: undefined,
        sessionDiffs: collectLocalFallbackDiffs(
          items as ReadonlyArray<TranscriptItemView>,
          []
        ),
        questionSelections: {},
        settlingApprovalId: undefined,
        followingTail: true,
        composerCollapsed: false,
        composerForceExpanded: false,
        errorNotice: undefined
      }).run(ScrollThreadBottomCommand.make()),
    CatalogControlModePolled: ($, { catalogId, controlMode }) => {
      if ($.model.activeSelectionKind !== "catalog" || $.model.activeCatalogId !== catalogId) {
        return $.set($.model)
      }
      if ($.model.activeCatalogControlMode === controlMode) {
        return $.set($.model)
      }
      return $.set({
        ...$.model,
        activeCatalogControlMode: controlMode
      })
    },
    ContinueCatalogRequested: ($, { prompt, mode }) => {
      if (!$.model.activeHostId || !$.model.activeCatalogId) return $.set($.model)
      return $.set({
        ...$.model,
        continuingCatalog: true,
        errorNotice: undefined
      }).run(
        ContinueCatalogCommand.make({
          hostId: $.model.activeHostId,
          catalogId: $.model.activeCatalogId,
          prompt,
          mode,
          model: $.model.activeModel,
          prevStreamId: $.model.activeStreamId,
          priorItems: $.model.transcriptItems,
          hosts: $.model.hosts
        })
      )
    },
    SubmitComposerRequested: ($) => {
      const rawLiveDraft = readLiveComposerDraft($.model.composerDraft)
      const trimmedPrompt = rawLiveDraft.trim()
      const hasAttachments =
        ($.model.draftAttachments as ReadonlyArray<MobilePickedAttachment>).length > 0
      if (trimmedPrompt.length === 0 && !hasAttachments) {
        return $.set($.model)
      }
      // Synchronously clear the uncontrolled DOM textarea on submit capture so text typed
      // while the turn is in flight is NEVER wiped when PromptQueued resolves asynchronously.
      if (rawLiveDraft.length > 0) {
        writeLiveComposerDraft("")
      }
      const learned = zeratulDictationController.observeSubmittedComposerDraft(rawLiveDraft)
      if (learned.promotedCount > 0 && learned.vocabularyTsv.length > 0) {
        void mobileBridge.setVoiceVocabulary(learned.vocabularyTsv).catch(() => undefined)
      }
      zeratulDictationController.invalidateUndoOnManualEdit()
      triggerMobileHaptic("medium")
      const effectiveUiMode = $.model.uiMode ?? DEFAULT_MOBILE_UI_MODE
      const isZeratulMode = effectiveUiMode === "zeratul"
      return $.set({
        ...$.model,
        sendingPrompt: true,
        pendingUserPrompt: trimmedPrompt || undefined,
        composerDraft: "",
        zeratulVoiceSnapshot: zeratulDictationController.getSnapshot(),
        autocompleteItems: [],
        autocompleteIndex: 0,
        attachSourceDrawerOpen: false,
        errorNotice: undefined
      }).run(
        SubmitComposerCommand.make({
          selectionKind: $.model.activeSelectionKind,
          activeHostId: $.model.activeHostId,
          activeSessionId: $.model.activeSessionId,
          activeCatalogId: $.model.activeCatalogId,
          activeOriginHostId: $.model.activeOriginHostId,
          activeOriginSessionId: $.model.activeOriginSessionId,
          activeCloudConversationId: $.model.activeCloudConversationId,
          activeCloudCwd: $.model.activeCloudCwd,
          activeTitle: $.model.activeTitle,
          activeModel: isZeratulMode ? ZERATUL_MODE_MODEL_ID : $.model.activeModel,
          activeReasoningEffort: isZeratulMode
            ? ZERATUL_MODE_REASONING_EFFORT
            : $.model.activeReasoningEffort,
          activePermissionMode: isZeratulMode
            ? ZERATUL_MODE_PERMISSION_UI
            : $.model.activePermissionMode,
          priorItems: $.model.transcriptItems,
          selectedHostFilter: $.model.selectedHostFilter,
          hosts: $.model.hosts,
          draftAttachments: isZeratulMode ? [] : $.model.draftAttachments,
          composerDraft: rawLiveDraft,
          uiMode: effectiveUiMode
        })
      )
    },
    PromptQueued: ($) =>
      $.set({
        ...$.model,
        sendingPrompt: false,
        pendingUserPrompt: undefined,
        draftAttachments: [],
        outboxTick: $.model.outboxTick + 1
      }),
    AbortTurnRequested: ($) => {
      if (!$.model.activeHostId || !$.model.activeSessionId) return $.set($.model)
      triggerMobileHaptic("heavy")
      return $.set($.model).run(
        AbortTurnCommand.make({
          hostId: $.model.activeHostId,
          sessionId: $.model.activeSessionId
        })
      )
    },
    SettleApprovalRequested: ($, { hostId, sessionId, approvalId, decision, cardKind }) => {
      const targetApproval = ($.model.activeApprovals as ReadonlyArray<LiveApprovalView>).find(
        (a) => a.approvalID === approvalId
      )
      const resolvedKind: ApprovalCardKind =
        cardKind ?? (targetApproval ? resolveApprovalCardKind(targetApproval) : "permission")
      return $.set({
        ...$.model,
        settlingApprovalId: approvalId,
        errorNotice: undefined
      }).run(
        SettleApprovalCommand.make({
          hostId,
          sessionId,
          approvalId,
          decision,
          cardKind: resolvedKind,
          approval: targetApproval,
          questionSelections: $.model.questionSelections
        })
      )
    },
    ApprovalSettled: ($, { approvalId, alreadyHandled }) => {
      const remainingApprovals = (
        $.model.activeApprovals as ReadonlyArray<LiveApprovalView>
      ).filter((a) => a.approvalID !== approvalId)
      const nextSelections: Record<string, ReadonlyArray<string>> = {}
      for (const [k, v] of Object.entries($.model.questionSelections)) {
        if (!k.startsWith(`${approvalId}:`)) {
          nextSelections[k] = v
        }
      }
      return $.set({
        ...$.model,
        settlingApprovalId:
          $.model.settlingApprovalId === approvalId ? undefined : $.model.settlingApprovalId,
        activeApprovals: remainingApprovals,
        activeStatus:
          remainingApprovals.length === 0 && $.model.activeStatus === "waiting_approval"
            ? "running"
            : $.model.activeStatus,
        questionSelections: nextSelections,
        statusNotice: alreadyHandled ? "Handled elsewhere" : undefined,
        errorNotice: undefined
      })
    },
    ToggleQuestionOption: ($, { approvalId, questionIndex, optionValue, multiSelect }) => {
      const key = `${approvalId}:${questionIndex}`
      const current = $.model.questionSelections[key] ?? []
      const updated = toggleQuestionSelection(current, optionValue, multiSelect)
      return $.set({
        ...$.model,
        questionSelections: {
          ...$.model.questionSelections,
          [key]: [...updated]
        }
      })
    },
    SelectQuestionOther: ($, { approvalId, questionIndex, multiSelect }) => {
      const key = `${approvalId}:${questionIndex}`
      const current = $.model.questionSelections[key] ?? []
      if (current.includes(OTHER_OPTION_SENTINEL)) {
        return $.set($.model)
      }
      const updated = multiSelect ? [...current, OTHER_OPTION_SENTINEL] : [OTHER_OPTION_SENTINEL]
      return $.set({
        ...$.model,
        questionSelections: {
          ...$.model.questionSelections,
          [key]: updated
        }
      })
    },
    OpenDiffDrawerRequested: ($, { focusFile, scope }) => {
      const nextScope: MobileDiffScope = scope ?? $.model.diffScope
      const fallback = collectLocalFallbackDiffs(
        $.model.transcriptItems as ReadonlyArray<TranscriptItemView>,
        $.model.activeApprovals as ReadonlyArray<LiveApprovalView>
      )
      const seededDiffs =
        $.model.sessionDiffs.length > 0 ? $.model.sessionDiffs : [...fallback]
      const nextState = $.set({
        ...$.model,
        ...CLOSED_MODAL_SHEETS,
        diffDrawerOpen: true,
        diffDrawerLoading: Boolean($.model.activeHostId && $.model.activeSessionId),
        diffScope: nextScope,
        diffFocusFile: focusFile,
        diffFileJumpIndex: 0,
        sessionDiffs: seededDiffs
      })
      if ($.model.activeHostId && $.model.activeSessionId) {
        return nextState.run(
          FetchSessionDiffsCommand.make({
            hostId: $.model.activeHostId,
            sessionId: $.model.activeSessionId,
            scope: nextScope,
            fallbackDiffs: [...fallback]
          })
        )
      }
      return nextState
    },
    CloseDiffDrawerRequested: ($) =>
      $.set({
        ...$.model,
        diffDrawerOpen: false,
        diffFocusFile: undefined,
        diffFileJumpIndex: 0
      }),
    SelectDiffScopeRequested: ($, { scope }) => {
      const fallback = collectLocalFallbackDiffs(
        $.model.transcriptItems as ReadonlyArray<TranscriptItemView>,
        $.model.activeApprovals as ReadonlyArray<LiveApprovalView>
      )
      const nextState = $.set({
        ...$.model,
        diffScope: scope,
        diffFileJumpIndex: 0,
        diffDrawerLoading: Boolean($.model.activeHostId && $.model.activeSessionId)
      })
      if ($.model.activeHostId && $.model.activeSessionId) {
        return nextState.run(
          FetchSessionDiffsCommand.make({
            hostId: $.model.activeHostId,
            sessionId: $.model.activeSessionId,
            scope,
            fallbackDiffs: [...fallback]
          })
        )
      }
      return nextState
    },
    SessionDiffsLoaded: ($, { sessionId, branch, diffs }) => {
      if ($.model.activeSessionId !== sessionId) return $.set($.model)
      return $.set({
        ...$.model,
        diffDrawerLoading: false,
        diffBranch: branch ?? $.model.diffBranch,
        sessionDiffs: diffs
      })
    },
    ViewportResized: ($, { width }) => {
      if ($.props.presetModel !== undefined) return $.set($.model)
      if (width <= 0 || width === $.model.viewportWidth) return $.set($.model)
      return $.set({
        ...$.model,
        viewportWidth: width
      })
    },
    SseBatchArrived: ($, { frames }) => {
      const typedFrames = frames as ReadonlyArray<MobileSseFrameEvent>
      if ($.model.activeSelectionKind === "catalog" && $.model.activeCatalogId) {
        let nextItems = $.model.transcriptItems as ReadonlyArray<TranscriptItemView>
        let nextControlMode: ExternalControlMode =
          $.model.activeCatalogControlMode ?? "handoff_ready"
        let changed = false
        for (const frame of typedFrames) {
          if (frame.streamId !== $.model.activeStreamId) continue
          if (frame.kind === "event" && frame.data) {
            outboxQueue.notifyServerContact()
            const parsed = parseCatalogUpdatedSsePayload(frame.data)
            if (parsed && parsed.catalogId === $.model.activeCatalogId) {
              nextControlMode = parsed.controlMode
              nextItems = appendCatalogDeltaEvents(
                nextItems,
                parsed.deltaEvents
              ) as ReadonlyArray<TranscriptItemView>
              changed = true
            }
          }
        }
        if (!changed) return $.set($.model)
        const nextState = $.set({
          ...$.model,
          activeCatalogControlMode: nextControlMode,
          transcriptItems: [...nextItems],
          outboxTick: $.model.outboxTick + 1
        })
        return scrollTracker.isFollowingTail
          ? nextState.run(ScrollThreadBottomCommand.make())
          : nextState
      }
      const parsedEntries: Array<Record<string, unknown>> = []
      for (const frame of typedFrames) {
        if (frame.streamId !== $.model.activeStreamId) continue
        if (frame.kind === "event" && frame.data) {
          outboxQueue.notifyServerContact()
          try {
            parsedEntries.push(JSON.parse(frame.data) as Record<string, unknown>)
          } catch {
            // ignore malformed frame
          }
        }
      }
      if (parsedEntries.length === 0) return $.set($.model)
      const folded = foldLogEntriesIntoTranscript(
        $.model.transcriptItems as ReadonlyArray<TranscriptItemView>,
        $.model.activeApprovals as ReadonlyArray<LiveApprovalView>,
        $.model.activeLastSeq,
        parsedEntries,
        $.model.activeSessionId
      )
      const mergedDiffMap = new Map<string, MobileFileDiff>()
      for (const existing of $.model.sessionDiffs as ReadonlyArray<MobileFileDiff>) {
        mergedDiffMap.set(existing.file, existing)
      }
      for (const local of collectLocalFallbackDiffs(folded.items, folded.approvals)) {
        mergedDiffMap.set(local.file, local)
      }
      const nextStatus = folded.latestStatus ?? $.model.activeStatus
      if ($.model.activeSessionId) {
        const phase =
          folded.approvals.length > 0
            ? ("waiting_approval" as const)
            : nextStatus === "running"
              ? ("running" as const)
              : nextStatus === "error"
                ? ("error" as const)
                : nextStatus === "idle" && $.model.activeStatus !== "idle"
                  ? ("completed" as const)
                  : undefined
        if (phase) {
          liveActivityController.pushUpdate({
            sessionID: $.model.activeSessionId,
            hostId: $.model.activeHostId,
            title: $.model.activeTitle,
            phase
          })
        }
      }
      if (nextStatus === "running" && folded.items.length >= 2) {
        const recentSteps = folded.items
          .slice(-6)
          .map((it) => `${it.toolName ?? it.kind}:${(it.toolArgs ?? it.text).slice(0, 80)}`)
        void evaluateLiveTurnWatchdog(recentSteps)
          .then((wd) => {
            if (wd.badgeLabel && typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
              window.dispatchEvent(new CustomEvent("oa:zealot-watchdog-updated", { detail: wd }))
            }
          })
          .catch(() => undefined)
      }
      const prevItemCount = ($.model.transcriptItems as ReadonlyArray<unknown>).length
      const unreadDelta =
        !scrollTracker.isFollowingTail && folded.items.length > prevItemCount
          ? folded.items.length - prevItemCount
          : 0
      const nextState = $.set({
        ...$.model,
        activeLastSeq: folded.lastSeq,
        activeStatus: nextStatus,
        ...(folded.latestZeratulStatus !== undefined
          ? { activeZeratulStatus: folded.latestZeratulStatus }
          : {}),
        activeTurnActivity:
          nextStatus !== "running"
            ? undefined
            : folded.latestTurnActivity !== undefined
              ? (folded.latestTurnActivity || undefined)
              : $.model.activeTurnActivity,
        transcriptItems: [...folded.items],
        activeApprovals: [...folded.approvals],
        sessionDiffs: [...mergedDiffMap.values()],
        unreadBelowCount: scrollTracker.isFollowingTail
          ? 0
          : ($.model.unreadBelowCount ?? 0) + unreadDelta,
        outboxTick: $.model.outboxTick + 1
      })
      return scrollTracker.isFollowingTail ? nextState.run(ScrollThreadBottomCommand.make()) : nextState
    },
    NetworkChanged: ($) =>
      $.set({
        ...$.model,
        outboxTick: $.model.outboxTick + 1
      }).run(RefreshInboxCommand.make()),
    OutboxUpdated: ($) =>
      $.set({
        ...$.model,
        outboxTick: $.model.outboxTick + 1
      }),
    ThreadScrolled: ($, metrics) => {
      if (typeof document !== "undefined") {
        threadTailScroller.attach(document.getElementById("pm-thread-scroll"))
      }
      const next =
        metrics.evaluatedScrollDirection !== undefined &&
        metrics.evaluatedFollowingTail !== undefined &&
        metrics.evaluatedAtBottom !== undefined &&
        metrics.evaluatedDistanceFromBottom !== undefined
          ? {
              isFollowingTail: metrics.evaluatedFollowingTail,
              atBottom: metrics.evaluatedAtBottom,
              distanceFromBottom: metrics.evaluatedDistanceFromBottom,
              scrollDirection: metrics.evaluatedScrollDirection
            }
          : scrollTracker.onScroll(metrics)
      if (!next.isFollowingTail) {
        threadTailScroller.cancelSettle()
      }
      const hasDraft =
        readLiveComposerDraft($.model.composerDraft).trim().length > 0 ||
        (($.model.draftAttachments as ReadonlyArray<unknown> | undefined)?.length ?? 0) > 0
      const voiceActive = Boolean(
        ($.model.voiceState as MobileVoiceDuplexState | undefined)?.active
      )
      const composerFocused =
        typeof document !== "undefined" &&
        document.activeElement?.id === "pm-composer-input"
      const keepExpanded = hasDraft || voiceActive || composerFocused
      let nextCollapsed = $.model.composerCollapsed === true
      let nextForceExpanded = $.model.composerForceExpanded === true
      // Hysteresis deadband: auto-expand at <= 36px from bottom; only auto-collapse
      // once cleanly away from the bottom (> 120px) so rubber-band bounce or small
      // scrolls near the bottom never oscillate.
      if (next.atBottom || keepExpanded) {
        nextCollapsed = false
        nextForceExpanded = false
      } else if (!scrollTracker.isProgrammaticScrollHeld && next.distanceFromBottom > 120) {
        if (next.scrollDirection === "down") {
          nextCollapsed = true
          nextForceExpanded = false
        } else if (next.scrollDirection === "up" && !nextForceExpanded) {
          nextCollapsed = true
        }
      }
      if (
        next.isFollowingTail === $.model.followingTail &&
        nextCollapsed === ($.model.composerCollapsed === true) &&
        nextForceExpanded === ($.model.composerForceExpanded === true)
      ) {
        return $.set($.model)
      }
      return $.set({
        ...$.model,
        followingTail: next.isFollowingTail,
        composerCollapsed: nextCollapsed,
        composerForceExpanded: nextForceExpanded,
        ...(next.atBottom ? { unreadBelowCount: 0 } : {})
      })
    },
    JumpToLatestRequested: ($) => {
      scrollTracker.followTailNow()
      triggerMobileHaptic("light")
      return $.set({
        ...$.model,
        followingTail: true,
        unreadBelowCount: 0,
        composerCollapsed: false,
        composerForceExpanded: false
      }).run(ScrollThreadBottomCommand.make())
    },
    ExpandComposerRequested: ($) =>
      $.set({
        ...$.model,
        composerCollapsed: false,
        composerForceExpanded: true
      }),
    CollapseComposerRequested: ($) =>
      $.set({
        ...$.model,
        composerCollapsed: true,
        composerForceExpanded: false
      }),
    CloseNewThreadDrawerRequested: ($) =>
      $.set({
        ...$.model,
        newThreadDrawerOpen: false,
        newThreadLoading: false,
        newThreadCreating: false,
        newThreadWorkspaceFilter: "",
        modelPickerOpen: false
      }),
    SelectNewThreadHost: ($, { hostId }) =>
      $.set({
        ...$.model,
        newThreadHostId: hostId,
        newThreadLoading: true,
        newThreadWorkspaces: [],
        newThreadWorkspacePath: "",
        newThreadWorkspaceFilter: ""
      }).run(FetchRecentWorkspacesCommand.make({ hostId })),
    RecentWorkspacesLoaded: ($, { hostId, defaultCwd, workspaces }) => {
      if ($.model.newThreadHostId !== hostId) return $.set($.model)
      const typed = workspaces as ReadonlyArray<MobileWorkspaceSummary>
      const firstPath = typed[0]?.path ?? defaultCwd
      return $.set({
        ...$.model,
        newThreadLoading: false,
        newThreadWorkspaces: workspaces,
        newThreadWorkspacePath: firstPath
      })
    },
    SelectNewThreadWorkspace: ($, { workspacePath }) =>
      $.set({
        ...$.model,
        newThreadWorkspacePath: workspacePath
      }),
    SetNewThreadWorkspaceFilter: ($, { query }) =>
      $.set({
        ...$.model,
        newThreadWorkspaceFilter: query
      }),
    ToggleNewThreadWorktree: ($, { checked }) =>
      $.set({
        ...$.model,
        newThreadUseWorktree: checked
      }),
    SelectNewThreadModel: ($, { modelId }) => {
      const nextRecents = [modelId, ...$.model.recentModels.filter((m) => m !== modelId)].slice(
        0,
        4
      )
      return $.set({
        ...$.model,
        newThreadModel: modelId,
        recentModels: nextRecents,
        modelPickerOpen: false
      })
    },
    ConfirmNewThreadRequested: ($) => {
      const typedHosts = $.model.hosts as ReadonlyArray<PairedHostSummary>
      const hostId =
        $.model.newThreadHostId ||
        typedHosts.find((h) => h.reachability === "connected")?.hostId ||
        typedHosts[0]?.hostId
      if (!hostId) return $.set($.model)
      return $.set({
        ...$.model,
        newThreadCreating: true,
        errorNotice: undefined
      }).run(
        CreateLiveSessionCommand.make({
          hostId,
          cwd: $.model.newThreadWorkspacePath || undefined,
          useWorktree: $.model.newThreadUseWorktree,
          model: $.model.newThreadModel || DEFAULT_MOBILE_MODEL_ID,
          prevStreamId: $.model.activeStreamId,
          hosts: $.model.hosts
        })
      )
    },
    OpenThreadControlsRequested: ($, { panel }) => {
      const targetPanel: MobileThreadPanel = panel ?? $.model.threadControlsPanel
      const next = $.set({
        ...$.model,
        ...CLOSED_MODAL_SHEETS,
        sendingPrompt: false,
        threadControlsOpen: true,
        threadControlsPanel: targetPanel,
        fsLoading: targetPanel === "files" && Boolean($.model.activeHostId && $.model.activeSessionId),
        gitLoading: targetPanel === "git" && Boolean($.model.activeHostId && $.model.activeSessionId),
        errorNotice: undefined
      })
      if ($.model.activeHostId && $.model.activeSessionId) {
        if (targetPanel === "files") {
          return next.run(
            FetchSessionFsListCommand.make({
              hostId: $.model.activeHostId,
              sessionId: $.model.activeSessionId,
              path: $.model.fsPath
            })
          )
        }
        if (targetPanel === "git") {
          return next.run(
            FetchSessionGitStatusCommand.make({
              hostId: $.model.activeHostId,
              sessionId: $.model.activeSessionId
            })
          )
        }
        if (targetPanel === "terminal") {
          return next.run(
            FetchSessionPtyCommand.make({
              hostId: $.model.activeHostId,
              sessionId: $.model.activeSessionId
            })
          )
        }
      }
      return next
    },
    CloseThreadControlsRequested: ($) =>
      $.set({
        ...$.model,
        threadControlsOpen: false,
        modelPickerOpen: false
      }),
    SelectThreadControlsPanel: ($, { panel }) => {
      const next = $.set({
        ...$.model,
        threadControlsPanel: panel,
        modelPickerOpen: false,
        fsLoading: panel === "files" && Boolean($.model.activeHostId && $.model.activeSessionId),
        gitLoading: panel === "git" && Boolean($.model.activeHostId && $.model.activeSessionId)
      })
      if ($.model.activeHostId && $.model.activeSessionId) {
        if (panel === "files") {
          return next.run(
            FetchSessionFsListCommand.make({
              hostId: $.model.activeHostId,
              sessionId: $.model.activeSessionId,
              path: $.model.fsPath
            })
          )
        }
        if (panel === "git") {
          return next.run(
            FetchSessionGitStatusCommand.make({
              hostId: $.model.activeHostId,
              sessionId: $.model.activeSessionId
            })
          )
        }
        if (panel === "terminal") {
          return next.run(
            FetchSessionPtyCommand.make({
              hostId: $.model.activeHostId,
              sessionId: $.model.activeSessionId
            })
          )
        }
      }
      return next
    },
    OpenModelPickerRequested: ($) => {
      triggerMobileHaptic("light")
      return $.model.newThreadDrawerOpen || $.model.threadControlsOpen
        ? $.set({
            ...$.model,
            modelPickerOpen: true
          })
        : $.set({
            ...$.model,
            ...CLOSED_MODAL_SHEETS,
            onePickerOpen: true,
            onePickerSearch: ""
          })
    },
    CloseModelPickerRequested: ($) =>
      $.set({
        ...$.model,
        modelPickerOpen: false,
        onePickerOpen: false
      }),
    CloseOnePickerRequested: ($) =>
      $.set({
        ...$.model,
        onePickerOpen: false,
        onePickerSearch: ""
      }),
    OnePickerSearchChanged: ($, { query }) =>
      $.set({
        ...$.model,
        onePickerSearch: query
      }),
    OpenContextDrawerRequested: ($) => {
      triggerMobileHaptic("light")
      return $.set({
        ...$.model,
        ...CLOSED_MODAL_SHEETS,
        contextDrawerOpen: true
      })
    },
    CloseContextDrawerRequested: ($) =>
      $.set({
        ...$.model,
        contextDrawerOpen: false
      }),
    CompactContextRequested: ($) => {
      triggerMobileHaptic("medium")
      const closed = $.set({
        ...$.model,
        contextDrawerOpen: false,
        statusNotice: "Compacting context…"
      })
      if ($.model.activeSelectionKind !== "live" || !$.model.activeHostId || !$.model.activeSessionId) {
        return closed
      }
      return closed.run(
        SubmitComposerCommand.make({
          selectionKind: $.model.activeSelectionKind,
          activeHostId: $.model.activeHostId,
          activeSessionId: $.model.activeSessionId,
          activeCatalogId: $.model.activeCatalogId,
          activeOriginHostId: $.model.activeOriginHostId,
          activeOriginSessionId: $.model.activeOriginSessionId,
          activeCloudConversationId: $.model.activeCloudConversationId,
          activeCloudCwd: $.model.activeCloudCwd,
          activeTitle: $.model.activeTitle,
          activeModel: $.model.activeModel,
          activeReasoningEffort: $.model.activeReasoningEffort,
          activePermissionMode: $.model.activePermissionMode,
          priorItems: $.model.transcriptItems,
          selectedHostFilter: $.model.selectedHostFilter,
          hosts: $.model.hosts,
          draftAttachments: [],
          composerDraft: "/compact"
        })
      )
    },
    OpenCatchUpRequested: ($) => {
      triggerMobileHaptic("light")
      return $.set({
        ...$.model,
        ...CLOSED_MODAL_SHEETS,
        catchUpOpen: true,
        catchUpIndex: 0
      })
    },
    CloseCatchUpRequested: ($) =>
      $.set({
        ...$.model,
        catchUpOpen: false
      }),
    OpenThreadActionsRequested: ($) => {
      triggerMobileHaptic("light")
      return $.set({
        ...$.model,
        ...CLOSED_MODAL_SHEETS,
        threadActionsOpen: true
      })
    },
    CloseThreadActionsRequested: ($) =>
      $.set({
        ...$.model,
        threadActionsOpen: false
      }),
    CatchUpKeepItem: ($, { rowKey }) => {
      triggerMobileHaptic("medium")
      const dismissed = new Set($.model.catchUpDismissedKeys ?? [])
      dismissed.add(rowKey)
      return $.set({
        ...$.model,
        catchUpDismissedKeys: [...dismissed]
      })
    },
    CatchUpArchiveItem: ($, { rowKey, title }) => {
      triggerMobileHaptic("medium")
      const nowMs = Date.now()
      const dismissed = new Set($.model.catchUpDismissedKeys ?? [])
      dismissed.add(rowKey)
      const prevOverrides = $.model.triageOverrides ?? {}
      const sepIdx = rowKey.indexOf(":")
      const hostPart = sepIdx >= 0 ? rowKey.slice(0, sepIdx) : ""
      const sessionPart = sepIdx >= 0 ? rowKey.slice(sepIdx + 1) : rowKey
      const undo: UndoTriageState = {
        rowKey,
        sessionId: sessionPart,
        hostId: hostPart,
        title: title.trim() || sessionPart,
        action: "archive",
        previousTriageState: (prevOverrides[rowKey] as InboxTriageState | undefined) ?? "active",
        previousHadOverride: Object.prototype.hasOwnProperty.call(prevOverrides, rowKey),
        previousSnoozedUntilMs: ($.model.snoozeUntilOverrides ?? {})[rowKey],
        expiresAtMs: nowMs + 6_000
      }
      return $.set({
        ...$.model,
        catchUpDismissedKeys: [...dismissed],
        triageOverrides: { ...prevOverrides, [rowKey]: "archived" },
        undoTriage: undo
      })
    },
    CatchUpOpenSession: ($, { hostId, sessionId }) => {
      triggerMobileHaptic("medium")
      scrollTracker.followTailNow()
      const visitKey = rowStableKey({ hostId, sessionId })
      return $.set({
        ...$.model,
        ...CLOSED_MODAL_SHEETS,
        activeTab: "thread",
        loadingInbox: true,
        followingTail: true,
        unreadBelowCount: 0,
        errorNotice: undefined,
        visitedSessionAtMs: {
          ...($.model.visitedSessionAtMs ?? {}),
          [visitKey]: Date.now()
        }
      }).run(
        OpenLiveSessionCommand.make({
          hostId,
          sessionId,
          prevStreamId: $.model.activeStreamId,
          hosts: $.model.hosts
        })
      )
    },
    ToggleErrorDetails: ($, { errorId }) => {
      const cur = new Set($.model.expandedErrorIds ?? [])
      if (cur.has(errorId)) {
        cur.delete(errorId)
      } else {
        cur.add(errorId)
      }
      return $.set({
        ...$.model,
        expandedErrorIds: [...cur]
      })
    },
    DismissErrorItem: ($, { errorId }) => {
      triggerMobileHaptic("light")
      const cur = new Set($.model.dismissedErrorIds ?? [])
      cur.add(errorId)
      return $.set({
        ...$.model,
        dismissedErrorIds: [...cur]
      })
    },
    DismissErrorBanner: ($) => {
      triggerMobileHaptic("light")
      return $.set({
        ...$.model,
        errorNotice: undefined
      })
    },
    RetryLastTurnRequested: ($) => {
      triggerMobileHaptic("medium")
      const items = $.model.transcriptItems as ReadonlyArray<TranscriptItemView>
      let lastUserPrompt = ""
      for (let i = items.length - 1; i >= 0; i -= 1) {
        if (items[i]?.kind === "user" && items[i]!.text.trim().length > 0) {
          lastUserPrompt = items[i]!.text.trim()
          break
        }
      }
      if (!lastUserPrompt) {
        const draftFallback = readLiveComposerDraft($.model.composerDraft).trim()
        if (draftFallback.length > 0) {
          lastUserPrompt = draftFallback
          writeLiveComposerDraft("")
        }
      }
      const cleared = $.set({
        ...$.model,
        errorNotice: undefined,
        sendingPrompt: lastUserPrompt.length > 0,
        pendingUserPrompt: lastUserPrompt.length > 0 ? lastUserPrompt : undefined,
        ...(lastUserPrompt.length > 0 ? { composerDraft: "" } : {})
      })
      if (!lastUserPrompt) {
        return cleared
      }
      const effectiveUiMode = $.model.uiMode ?? DEFAULT_MOBILE_UI_MODE
      const isZeratulMode = effectiveUiMode === "zeratul"
      return cleared.run(
        SubmitComposerCommand.make({
          selectionKind: $.model.activeSelectionKind,
          activeHostId: $.model.activeHostId,
          activeSessionId: $.model.activeSessionId,
          activeCatalogId: $.model.activeCatalogId,
          activeOriginHostId: $.model.activeOriginHostId,
          activeOriginSessionId: $.model.activeOriginSessionId,
          activeCloudConversationId: $.model.activeCloudConversationId,
          activeCloudCwd: $.model.activeCloudCwd,
          activeTitle: $.model.activeTitle,
          activeModel: isZeratulMode ? ZERATUL_MODE_MODEL_ID : $.model.activeModel,
          activeReasoningEffort: isZeratulMode
            ? ZERATUL_MODE_REASONING_EFFORT
            : $.model.activeReasoningEffort,
          activePermissionMode: isZeratulMode
            ? ZERATUL_MODE_PERMISSION_UI
            : $.model.activePermissionMode,
          priorItems: $.model.transcriptItems,
          selectedHostFilter: $.model.selectedHostFilter,
          hosts: $.model.hosts,
          draftAttachments: [],
          composerDraft: lastUserPrompt,
          uiMode: effectiveUiMode
        })
      )
    },
    ArchiveActiveSessionRequested: ($) => {
      triggerMobileHaptic("medium")
      if (!$.model.activeHostId || !$.model.activeSessionId) {
        return $.set({ ...$.model, activeTab: "inbox", errorNotice: undefined })
      }
      const rowKey = rowStableKey({
        hostId: $.model.activeHostId,
        sessionId: $.model.activeSessionId
      })
      const prevOverrides = $.model.triageOverrides ?? {}
      const undo: UndoTriageState = {
        rowKey,
        sessionId: $.model.activeSessionId,
        hostId: $.model.activeHostId,
        title: $.model.activeTitle || $.model.activeSessionId,
        action: "archive",
        previousTriageState: (prevOverrides[rowKey] as InboxTriageState | undefined) ?? "active",
        previousHadOverride: Object.prototype.hasOwnProperty.call(prevOverrides, rowKey),
        previousSnoozedUntilMs: ($.model.snoozeUntilOverrides ?? {})[rowKey],
        expiresAtMs: Date.now() + 6_000
      }
      return $.set({
        ...$.model,
        activeTab: "inbox",
        errorNotice: undefined,
        triageOverrides: { ...prevOverrides, [rowKey]: "archived" },
        undoTriage: undo
      })
    },
    ToggleFavoriteModel: ($, { modelId }) => {
      const exists = $.model.favoriteModels.includes(modelId)
      const nextFavs = exists
        ? $.model.favoriteModels.filter((m) => m !== modelId)
        : [...$.model.favoriteModels, modelId]
      return $.set({
        ...$.model,
        favoriteModels: nextFavs
      })
    },
    ConfigureModelRequested: ($, { modelId }) => {
      triggerMobileHaptic("light")
      const nextRecents = [modelId, ...$.model.recentModels.filter((m) => m !== modelId)].slice(
        0,
        4
      )
      const next = $.set({
        ...$.model,
        activeModel: modelId,
        ...(modelId !== PSIONIC_ZERATUL_MODEL_ID ? { activeZeratulStatus: undefined } : {}),
        recentModels: nextRecents,
        modelPickerOpen: false,
        onePickerOpen: false
      })
      if ($.model.activeHostId && $.model.activeSessionId) {
        return next.run(
          ConfigureSessionCommand.make({
            hostId: $.model.activeHostId,
            sessionId: $.model.activeSessionId,
            model: modelId,
            fallbackModel: modelId,
            fallbackEffort: $.model.activeReasoningEffort,
            fallbackMode: $.model.activePermissionMode
          })
        )
      }
      return next
    },
    ConfigureEffortRequested: ($, { effort }) => {
      triggerMobileHaptic("light")
      const next = $.set({
        ...$.model,
        activeReasoningEffort: effort
      })
      if ($.model.activeHostId && $.model.activeSessionId) {
        return next.run(
          ConfigureSessionCommand.make({
            hostId: $.model.activeHostId,
            sessionId: $.model.activeSessionId,
            reasoningEffort: effort,
            fallbackModel: $.model.activeModel,
            fallbackEffort: effort,
            fallbackMode: $.model.activePermissionMode
          })
        )
      }
      return next
    },
    ConfigurePermissionRequested: ($, { mode }) => {
      const next = $.set({
        ...$.model,
        activePermissionMode: mode
      })
      if ($.model.activeHostId && $.model.activeSessionId) {
        return next.run(
          ConfigureSessionCommand.make({
            hostId: $.model.activeHostId,
            sessionId: $.model.activeSessionId,
            permissionMode: mode,
            fallbackModel: $.model.activeModel,
            fallbackEffort: $.model.activeReasoningEffort,
            fallbackMode: mode
          })
        )
      }
      return next
    },
    SessionConfigUpdated: (
      $,
      { sessionId, model, reasoningEffort, permissionMode, staleSessionDetached }
    ) => {
      if ($.model.activeSessionId !== sessionId) return $.set($.model)
      if (staleSessionDetached) {
        return $.set({
          ...$.model,
          activeSelectionKind: "none",
          activeSessionId: undefined,
          activeStreamId: undefined,
          activeTitle: "Thread",
          activeStatus: "idle",
          activeTurnActivity: undefined,
          activeZeratulStatus: undefined,
          transcriptItems: [],
          activeApprovals: [],
          sessionDiffs: [],
          activeModel: model,
          activeReasoningEffort: reasoningEffort,
          activePermissionMode: permissionMode,
          errorNotice: undefined
        })
      }
      return $.set({
        ...$.model,
        activeModel: model,
        activeReasoningEffort: reasoningEffort,
        activePermissionMode: permissionMode
      })
    },
    BrowseFsDirectoryRequested: ($, { path: nextPath }) => {
      const next = $.set({
        ...$.model,
        fsPath: nextPath,
        fsLoading: true,
        activeFileRead: undefined
      })
      if ($.model.activeHostId && $.model.activeSessionId) {
        return next.run(
          FetchSessionFsListCommand.make({
            hostId: $.model.activeHostId,
            sessionId: $.model.activeSessionId,
            path: nextPath
          })
        )
      }
      return next
    },
    SessionFsListLoaded: ($, { sessionId, path: loadedPath, entries }) => {
      if ($.model.activeSessionId !== sessionId) return $.set($.model)
      return $.set({
        ...$.model,
        fsPath: loadedPath,
        fsLoading: false,
        fsEntries: entries,
        activeFileRead: undefined
      })
    },
    ReadFsFileRequested: ($, { path: filePath }) => {
      if (!$.model.activeHostId || !$.model.activeSessionId) return $.set($.model)
      return $.set({
        ...$.model,
        fsLoading: true,
        errorNotice: undefined
      }).run(
        FetchSessionFsReadCommand.make({
          hostId: $.model.activeHostId,
          sessionId: $.model.activeSessionId,
          path: filePath
        })
      )
    },
    SessionFsReadLoaded: ($, { sessionId, preview }) => {
      if ($.model.activeSessionId !== sessionId) return $.set($.model)
      return $.set({
        ...$.model,
        fsLoading: false,
        activeFileRead: preview
      })
    },
    CloseFilePreviewRequested: ($) =>
      $.set({
        ...$.model,
        activeFileRead: undefined
      }),
    MentionFileRequested: ($, { path: relPath }) =>
      $.set($.model).run(
        MentionFileInComposerCommand.make({
          path: relPath,
          currentDraft: readLiveComposerDraft($.model.composerDraft)
        })
      ),
    RefreshGitStatusRequested: ($) => {
      if (!$.model.activeHostId || !$.model.activeSessionId) return $.set($.model)
      return $.set({
        ...$.model,
        gitLoading: true,
        errorNotice: undefined
      }).run(
        FetchSessionGitStatusCommand.make({
          hostId: $.model.activeHostId,
          sessionId: $.model.activeSessionId
        })
      )
    },
    SessionGitStatusLoaded: ($, { sessionId, status }) => {
      if ($.model.activeSessionId !== sessionId) return $.set($.model)
      return $.set({
        ...$.model,
        gitLoading: false,
        gitStatus: status
      })
    },
    OpenGitFileDiffRequested: ($, { path: filePath }) => {
      const fallback = collectLocalFallbackDiffs(
        $.model.transcriptItems as ReadonlyArray<TranscriptItemView>,
        $.model.activeApprovals as ReadonlyArray<LiveApprovalView>
      )
      const next = $.set({
        ...$.model,
        ...CLOSED_MODAL_SHEETS,
        diffDrawerOpen: true,
        diffDrawerLoading: Boolean($.model.activeHostId && $.model.activeSessionId),
        diffScope: "all",
        diffFocusFile: filePath,
        diffFileJumpIndex: 0
      })
      if ($.model.activeHostId && $.model.activeSessionId) {
        return next.run(
          FetchSessionDiffsCommand.make({
            hostId: $.model.activeHostId,
            sessionId: $.model.activeSessionId,
            scope: "all",
            fallbackDiffs: [...fallback]
          })
        )
      }
      return next
    },
    RunPtyCommandRequested: ($) => {
      if (!$.model.activeHostId || !$.model.activeSessionId) return $.set($.model)
      return $.set({
        ...$.model,
        ptyRunning: true,
        errorNotice: undefined
      }).run(
        ExecuteSessionPtyCommand.make({
          hostId: $.model.activeHostId,
          sessionId: $.model.activeSessionId
        })
      )
    },
    SessionPtyLoaded: ($, { sessionId, output, nextOffset, exitCode, running }) => {
      if ($.model.activeSessionId !== sessionId) return $.set($.model)
      return $.set({
        ...$.model,
        ptyRunning: running,
        ptyOutput: output,
        ptyNextOffset: nextOffset,
        ptyExitCode: exitCode
      })
    },
    ComposerInputChanged: ($) =>
      $.set($.model).run(
        UpdateComposerAutocompleteCommand.make({
          activeHostId: $.model.activeHostId,
          activeSessionId: $.model.activeSessionId,
          cachedFiles: $.model.workspaceFilesCache,
          cachedSessionId: $.model.workspaceFilesSessionId
        })
      ),
    ComposerAutocompleteUpdated: ($, { items, workspaceFiles, workspaceFilesSessionId }) =>
      $.set({
        ...$.model,
        autocompleteItems: items,
        autocompleteIndex: 0,
        ...(workspaceFiles !== undefined
          ? {
              workspaceFilesCache: workspaceFiles,
              workspaceFilesSessionId
            }
          : {})
      }),
    MoveAutocompleteSelection: ($, { delta }) => {
      const total = $.model.autocompleteItems.length
      if (total === 0) return $.set($.model)
      const nextIdx = (($.model.autocompleteIndex + delta) % total + total) % total
      return $.set({
        ...$.model,
        autocompleteIndex: nextIdx
      })
    },
    ApplyAutocompleteSelection: ($, { index }) => {
      const target = $.model.autocompleteItems[index]
      if (!target) {
        return $.set({
          ...$.model,
          autocompleteItems: [],
          autocompleteIndex: 0
        })
      }
      return $.set($.model).run(
        ApplyComposerAutocompleteCommand.make({
          item: target,
          currentDraft: readLiveComposerDraft($.model.composerDraft)
        })
      )
    },
    DismissAutocomplete: ($) =>
      $.set({
        ...$.model,
        autocompleteItems: [],
        autocompleteIndex: 0
      }),
    ComposerAutocompleteApplied: ($, { draft }) =>
      $.set({
        ...$.model,
        composerDraft: draft,
        autocompleteItems: [],
        autocompleteIndex: 0
      }),
    FileMentionApplied: ($, { draft }) =>
      $.set({
        ...$.model,
        composerDraft: draft,
        threadControlsOpen: false,
        modelPickerOpen: false
      }),
    SlashCommandCompleted: ($, { notice }) =>
      $.set({
        ...$.model,
        sendingPrompt: false,
        statusNotice: notice
      }),
    OpenAttachSheetRequested: ($) => {
      if (
        $.model.activeSelectionKind === "cloud_mirror" ||
        $.model.activeSelectionKind === "cloud_sandbox"
      ) {
        return $.set($.model)
      }
      triggerMobileHaptic("light")
      return $.set({
        ...$.model,
        ...CLOSED_MODAL_SHEETS,
        attachSourceDrawerOpen: true,
        errorNotice: undefined
      }).run(LoadRecentPhotosCommand.make({ requestAccess: false }))
    },
    CloseAttachSheetRequested: ($) =>
      $.set({
        ...$.model,
        attachSourceDrawerOpen: false
      }),
    RequestRecentPhotosAccess: ($) => {
      triggerMobileHaptic("light")
      return $.set($.model).run(LoadRecentPhotosCommand.make({ requestAccess: true }))
    },
    RecentPhotosLoaded: ($, { permission, photos }) =>
      $.set({
        ...$.model,
        photoPermission: permission,
        recentPhotos: [...photos]
      }),
    PickRecentPhotoRequested: ($, { assetId }) => {
      triggerMobileHaptic("medium")
      return $.set({
        ...$.model,
        attachSourceDrawerOpen: false,
        errorNotice: undefined
      }).run(PickRecentPhotoCommand.make({ assetId }))
    },
    PickAttachmentsRequested: ($, { source }) =>
      $.set({
        ...$.model,
        attachSourceDrawerOpen: false,
        errorNotice: undefined
      }).run(PickAttachmentsCommand.make({ source })),
    AttachmentsPicked: ($, { items }) => {
      const existing = $.model.draftAttachments as ReadonlyArray<MobilePickedAttachment>
      const incoming = items as ReadonlyArray<MobilePickedAttachment>
      if (incoming.length === 0) return $.set($.model)
      const byId = new Map<string, MobilePickedAttachment>()
      for (const att of existing) byId.set(att.id, att)
      for (const att of incoming) byId.set(att.id, att)
      const merged = [...byId.values()].slice(0, 8)
      return $.set({
        ...$.model,
        draftAttachments: merged,
        errorNotice: undefined
      })
    },
    RemoveDraftAttachment: ($, { attachmentId }) =>
      $.set({
        ...$.model,
        draftAttachments: (
          $.model.draftAttachments as ReadonlyArray<MobilePickedAttachment>
        ).filter((att) => att.id !== attachmentId)
      }),
    DrainPendingSharesRequested: ($) =>
      $.set($.model).run(DrainPendingSharesCommand.make({ hosts: $.model.hosts })),
    PendingSharesDrained: (
      $,
      { count, focusHostId, focusSessionId, deepLinkHostId, deepLinkSessionId }
    ) => {
      if (deepLinkHostId && deepLinkSessionId) {
        scrollTracker.followTailNow()
        return $.set({
          ...$.model,
          ...CLOSED_MODAL_SHEETS,
          activeTab: "thread",
          loadingInbox: true,
          followingTail: true,
          ...(count > 0
            ? {
                outboxTick: $.model.outboxTick + 1,
                statusNotice: count === 1 ? "Queued shared item" : `Queued ${count} shared items`
              }
            : {}),
          errorNotice: undefined
        }).run(
          OpenLiveSessionCommand.make({
            hostId: deepLinkHostId,
            sessionId: deepLinkSessionId,
            prevStreamId: $.model.activeStreamId,
            hosts: $.model.hosts
          })
        )
      }
      if (count <= 0) return $.set($.model)
      const shouldFocusQueued =
        $.model.activeSelectionKind === "none" && Boolean(focusHostId && focusSessionId)
      const next = $.set({
        ...$.model,
        outboxTick: $.model.outboxTick + 1,
        statusNotice: count === 1 ? "Queued shared item" : `Queued ${count} shared items`,
        ...(shouldFocusQueued && focusHostId && focusSessionId
          ? {
              activeTab: "thread" as const,
              activeSelectionKind: "live" as const,
              activeHostId: focusHostId,
              activeSessionId: focusSessionId,
              activeTitle: "Shared thread"
            }
          : {})
      })
      return next.run(RefreshInboxCommand.make())
    },
    CloudLoginRequested: ($) =>
      $.set({
        ...$.model,
        cloudAuthBusy: true,
        errorNotice: undefined,
        statusNotice: undefined
      }).run(CloudLoginCommand.make()),
    CloudLogoutRequested: ($) =>
      $.set({
        ...$.model,
        cloudAuthBusy: true,
        errorNotice: undefined,
        statusNotice: undefined
      }).run(CloudLogoutCommand.make()),
    CloudAccountUpdated: (
      $,
      {
        cloudAccount,
        hosts,
        liveSessions,
        catalogSessions,
        mirroredSessions,
        cloudSandboxSessions
      }
    ) => {
      const loggedIn = isCloudAccountLoggedIn(cloudAccount)
      const typedHosts = hosts as ReadonlyArray<PairedHostSummary>
      const clearCloudActive =
        !loggedIn &&
        ($.model.activeSelectionKind === "cloud_mirror" ||
          $.model.activeSelectionKind === "cloud_sandbox")
      const nextState = {
        ...$.model,
        cloudAuthBusy: false,
        cloudAccount,
        hosts,
        liveSessions,
        catalogSessions,
        mirroredSessions,
        cloudSandboxSessions,
        activeTab: typedHosts.length === 0 && !loggedIn ? "inbox" : $.model.activeTab,
        ...(clearCloudActive
          ? {
              activeSelectionKind: "none" as const,
              activeOriginHostId: undefined,
              activeOriginSessionId: undefined,
              activeContinuedConversationId: undefined,
              activeCloudConversationId: undefined,
              activeCloudCwd: undefined,
              transcriptItems: [],
              activeApprovals: []
            }
          : {}),
        errorNotice: undefined
      }
      if (isNativeIosBridgeAvailable() && !loggedIn && typedHosts.length === 0) {
        return $.set(nextState).run(OpenNativePairCommand.make())
      }
      return $.set(nextState)
    },
    ToggleCloudAdvanced: ($, { open }) =>
      $.set({
        ...$.model,
        cloudAdvancedOpen: open
      }),
    OpenMirroredSession: ($, { originHostId, originSessionId }) => {
      scrollTracker.followTailNow()
      const visitKey = rowStableKey({ hostId: originHostId, sessionId: originSessionId })
      return $.set({
        ...$.model,
        activeTab: "thread",
        loadingInbox: true,
        followingTail: true,
        errorNotice: undefined,
        visitedSessionAtMs: {
          ...($.model.visitedSessionAtMs ?? {}),
          [visitKey]: Date.now()
        }
      }).run(
        OpenMirroredSessionCommand.make({
          originHostId,
          originSessionId,
          prevStreamId: $.model.activeStreamId
        })
      )
    },
    MirroredSessionLoaded: (
      $,
      {
        originHostId,
        originSessionId,
        title,
        hostName,
        cwd,
        model: sessionModel,
        continuedConversationId,
        items
      }
    ) =>
      $.set({
        ...$.model,
        ...CLOSED_MODAL_SHEETS,
        activeTab: "thread",
        loadingInbox: false,
        sendingPrompt: false,
        continuingInCloud: false,
        activeSelectionKind: "cloud_mirror",
        activeHostId: undefined,
        activeSessionId: undefined,
        activeCatalogId: undefined,
        activeOriginHostId: originHostId,
        activeOriginSessionId: originSessionId,
        activeContinuedConversationId: continuedConversationId,
        activeCloudConversationId: undefined,
        activeCloudCwd: cwd,
        activeTitle: title,
        activeSubtitle: `${hostName} · Sleeping`,
        activeStatus: "idle",
        activeStreamId: undefined,
        activeModel: sessionModel,
        transcriptItems: items,
        transcriptVisibleLimit: DEFAULT_TRANSCRIPT_VISIBLE_LIMIT,
        copiedAssistantId: undefined,
        activeApprovals: [],
        sessionDiffs: [],
        draftAttachments: [],
        followingTail: true,
        errorNotice: undefined
      }).run(ScrollThreadBottomCommand.make()),
    ContinueInCloudRequested: ($, { originHostId, originSessionId }) =>
      $.set({
        ...$.model,
        continuingInCloud: true,
        errorNotice: undefined
      }).run(
        ContinueInCloudCommand.make({
          originHostId,
          originSessionId,
          title: $.model.activeTitle,
          cwd: $.model.activeCloudCwd ?? "cloud-sandbox",
          model: $.model.activeModel || DEFAULT_CLOUD_MODEL,
          prevStreamId: $.model.activeStreamId
        })
      ),
    OpenCloudSandbox: ($, { conversationId, title, cwd, model: sessionModel, seedItems }) => {
      scrollTracker.followTailNow()
      const visitKey = rowStableKey({ hostId: "cloud_sandbox", sessionId: conversationId })
      return $.set({
        ...$.model,
        activeTab: "thread",
        loadingInbox: true,
        followingTail: true,
        errorNotice: undefined,
        visitedSessionAtMs: {
          ...($.model.visitedSessionAtMs ?? {}),
          [visitKey]: Date.now()
        }
      }).run(
        OpenCloudSandboxCommand.make({
          conversationId,
          title,
          cwd,
          model: sessionModel,
          seedItems,
          prevStreamId: $.model.activeStreamId
        })
      )
    },
    CloudSandboxLoaded: ($, { conversationId, title, subtitle, cwd, model: sessionModel, items }) =>
      $.set({
        ...$.model,
        ...CLOSED_MODAL_SHEETS,
        activeTab: "thread",
        loadingInbox: false,
        sendingPrompt: false,
        continuingInCloud: false,
        activeSelectionKind: "cloud_sandbox",
        activeHostId: undefined,
        activeSessionId: undefined,
        activeCatalogId: undefined,
        activeCloudConversationId: conversationId,
        activeCloudCwd: cwd,
        activeTitle: title,
        activeSubtitle: subtitle,
        activeStatus: "idle",
        activeStreamId: undefined,
        activeModel: sessionModel,
        transcriptItems: items,
        transcriptVisibleLimit: DEFAULT_TRANSCRIPT_VISIBLE_LIMIT,
        copiedAssistantId: undefined,
        activeApprovals: [],
        sessionDiffs: [],
        draftAttachments: [],
        followingTail: true,
        errorNotice: undefined
      }).run(ScrollThreadBottomCommand.make()),
    OpenVoiceSheetRequested: ($) =>
      $.set({
        ...$.model,
        ...CLOSED_MODAL_SHEETS,
        voiceSheetOpen: true,
        voiceState: voiceController.getSnapshot(),
        errorNotice: undefined
      }),
    CloseVoiceSheetRequested: ($) =>
      $.set({
        ...$.model,
        voiceSheetOpen: false
      }),
    ToggleVoiceDuplexRequested: ($) => {
      const cur = voiceController.getSnapshot()
      triggerMobileHaptic(cur.active ? "heavy" : "medium")
      const typedHosts = $.model.hosts as ReadonlyArray<PairedHostSummary>
      const activeHost = typedHosts.find((h) => h.hostId === $.model.activeHostId) ?? typedHosts[0]
      const pairedUrls = activeHost ? activeHost.candidateUrls.map((c) => c.url) : []
      return $.set({ ...$.model, errorNotice: undefined }).run(
        ToggleVoiceDuplexCommand.make({
          stopActive: cur.active,
          hostId: activeHost?.hostId,
          sessionID: $.model.activeSessionId,
          pairedUrls
        })
      )
    },
    ToggleVoiceMuteRequested: ($) => {
      const cur = voiceController.getSnapshot()
      const nextState = voiceController.setMuted(!cur.muted)
      return $.set({
        ...$.model,
        voiceState: nextState
      })
    },
    VoiceStateSynced: ($, { state }) =>
      $.set({
        ...$.model,
        voiceState: state
      }),
    ClientMcpQueueUpdated: ($) => {
      const nextPrompt = clientMcpCoordinator.getActivePrompt()
      return $.set({
        ...$.model,
        ...(nextPrompt !== undefined ? CLOSED_MODAL_SHEETS : {}),
        clientMcpPrompt: nextPrompt
      })
    },
    ConfirmClientMcpRequested: ($, { callId }) =>
      $.set({
        ...$.model,
        clientMcpBusy: true,
        errorNotice: undefined
      }).run(SettleClientMcpCommand.make({ callId, approve: true })),
    DenyClientMcpRequested: ($, { callId }) =>
      $.set({
        ...$.model,
        clientMcpBusy: true
      }).run(SettleClientMcpCommand.make({ callId, approve: false })),
    ClientMcpSettled: ($) =>
      $.set({
        ...$.model,
        clientMcpBusy: false,
        clientMcpPrompt: clientMcpCoordinator.getActivePrompt()
      }),
    // GH-15060 Inline diff review
    SelectDiffLine: ($, { file, side, line, extend }) => {
      const cur = ($.model.diffReview as DiffReviewDraftState | undefined) ?? createDiffReviewDraftState()
      return $.set({
        ...$.model,
        diffReview: selectDiffReviewLine(cur, { file, side, line, extend })
      })
    },
    DiffReviewDraftChanged: ($, { text }) => {
      const cur = ($.model.diffReview as DiffReviewDraftState | undefined) ?? createDiffReviewDraftState()
      return $.set({
        ...$.model,
        diffReview: updateDiffReviewDraftText(cur, text)
      })
    },
    SaveDiffReviewCommentRequested: ($) => {
      const cur = ($.model.diffReview as DiffReviewDraftState | undefined) ?? createDiffReviewDraftState()
      const diffs = $.model.sessionDiffs as ReadonlyArray<MobileFileDiff>
      const targetDiff = cur.selectedRange
        ? diffs.find((d) => d.file === cur.selectedRange!.file)
        : undefined
      const patch = targetDiff ? engineFileDiffToUnifiedPatch(targetDiff) : undefined
      const patchByFile =
        targetDiff && patch ? { [targetDiff.file]: patch } : undefined
      return $.set({
        ...$.model,
        diffReview: saveDiffReviewComment(cur, patchByFile ? { patchByFile } : undefined)
      })
    },
    CancelDiffReviewDraftRequested: ($) => {
      const cur = ($.model.diffReview as DiffReviewDraftState | undefined) ?? createDiffReviewDraftState()
      return $.set({
        ...$.model,
        diffReview: cancelDiffReviewDraft(cur)
      })
    },
    EditDiffReviewCommentRequested: ($, { commentId }) => {
      const cur = ($.model.diffReview as DiffReviewDraftState | undefined) ?? createDiffReviewDraftState()
      return $.set({
        ...$.model,
        diffReview: editDiffReviewComment(cur, commentId)
      })
    },
    DeleteDiffReviewCommentRequested: ($, { commentId }) => {
      const cur = ($.model.diffReview as DiffReviewDraftState | undefined) ?? createDiffReviewDraftState()
      return $.set({
        ...$.model,
        diffReview: deleteDiffReviewComment(cur, commentId)
      })
    },
    ToggleDiffHideTests: ($) =>
      $.set({
        ...$.model,
        diffHideTests: !($.model.diffHideTests ?? false),
        diffFileJumpIndex: 0
      }),
    StepDiffFileJump: ($, { delta }) => {
      const fallback = collectLocalFallbackDiffs(
        $.model.transcriptItems as ReadonlyArray<TranscriptItemView>,
        $.model.activeApprovals as ReadonlyArray<LiveApprovalView>
      )
      const rawDiffs = $.model.sessionDiffs as ReadonlyArray<MobileFileDiff>
      const effectiveDiffs = rawDiffs.length > 0 ? rawDiffs : fallback
      const visible = filterDiffFilesByTests(effectiveDiffs, $.model.diffHideTests ?? false)
      return $.set({
        ...$.model,
        diffFileJumpIndex: stepFileJumpIndex(
          $.model.diffFileJumpIndex ?? 0,
          visible.length,
          delta
        )
      })
    },
    SelectDiffFileJump: ($, { index }) => {
      const fallback = collectLocalFallbackDiffs(
        $.model.transcriptItems as ReadonlyArray<TranscriptItemView>,
        $.model.activeApprovals as ReadonlyArray<LiveApprovalView>
      )
      const rawDiffs = $.model.sessionDiffs as ReadonlyArray<MobileFileDiff>
      const effectiveDiffs = rawDiffs.length > 0 ? rawDiffs : fallback
      const visible = filterDiffFilesByTests(effectiveDiffs, $.model.diffHideTests ?? false)
      const clamped = visible.length > 0 ? Math.max(0, Math.min(index, visible.length - 1)) : 0
      return $.set({
        ...$.model,
        diffFileJumpIndex: clamped
      })
    },
    LoadEarlierTranscriptRequested: ($) => {
      const el =
        typeof document !== "undefined" ? document.getElementById("pm-thread-scroll") : null
      const prevScrollHeight = el?.scrollHeight ?? 0
      const prevScrollTop = el?.scrollTop ?? 0
      const currentLimit = $.model.transcriptVisibleLimit ?? DEFAULT_TRANSCRIPT_VISIBLE_LIMIT
      return $.set({
        ...$.model,
        transcriptVisibleLimit: currentLimit + 80
      }).run(PreserveEarlierScrollCommand.make({ prevScrollHeight, prevScrollTop }))
    },
    CopyAssistantMessageRequested: ($, { itemId, text }) =>
      $.set({
        ...$.model,
        copiedAssistantId: itemId
      }).run(CopyAssistantMessageCommand.make({ itemId, text })),
    ClearCopiedAssistantBadge: ($, { itemId }) =>
      $.model.copiedAssistantId === itemId
        ? $.set({ ...$.model, copiedAssistantId: undefined })
        : $.set($.model),
    ReusePromptInComposerRequested: ($, { text }) => {
      writeLiveComposerDraft(text, true)
      return $.set({
        ...$.model,
        composerDraft: text,
        composerForceExpanded: true
      })
    },
    SendDiffReviewRequested: ($) => {
      const cur = ($.model.diffReview as DiffReviewDraftState | undefined) ?? createDiffReviewDraftState()
      const serialized = serializeDiffReviewForPrompt(cur.comments)
      if (!serialized) return $.set($.model)
      const prevDraft = readLiveComposerDraft($.model.composerDraft)
      const nextDraft = prevDraft.trim().length > 0 ? `${prevDraft.trimEnd()}\n\n${serialized}` : serialized
      writeLiveComposerDraft(nextDraft, true)
      return $.set({
        ...$.model,
        composerDraft: nextDraft,
        diffReview: clearDiffReviewComments(cur),
        diffDrawerOpen: false,
        statusNotice: `Attached ${cur.comments.length} review comment${cur.comments.length === 1 ? "" : "s"}`
      })
    },
    ApprovalGateVerdictResolved: ($) =>
      $.set({
        ...$.model,
        outboxTick: $.model.outboxTick + 1
      }),
    ZealotWatchdogBadgeUpdated: ($, { label }) =>
      label && $.model.activeStatus === "running"
        ? $.set({
            ...$.model,
            activeTurnActivity: label
          })
        : $.set($.model),
    RequestOfflineDiffSummary: ($) => {
      const diffs = $.model.sessionDiffs as ReadonlyArray<MobileFileDiff>
      const patchText =
        diffs
          .map((d) => d.patch ?? `--- a/${d.file}\n+++ b/${d.file}\n+${d.after.slice(0, 240)}`)
          .join("\n") || "+++ b/workspace\n+empty diff"
      return $.set($.model).run(SummarizeMobileDiffCommand.make({ diffText: patchText }))
    },
    RequestThreadRecap: ($) => {
      const items = $.model.transcriptItems as ReadonlyArray<TranscriptItemView>
      const transcriptSummary =
        items
          .slice(-8)
          .map((it) => it.text.trim())
          .filter((t) => t.length > 0)
          .join(" ") || ($.model.activeTitle || "Active mobile thread")
      return $.set($.model).run(GenerateThreadRecapCommand.make({ transcriptSummary }))
    },
    OfflineWorkflowNoticeSettled: ($, { notice }) =>
      $.set({
        ...$.model,
        statusNotice: notice
      }),
    // GH-15061 Tool batching & 2-row composer
    ToggleToolBatch: ($, { batchId }) => {
      const cur = new Map<string, boolean>(
        Object.entries(($.model.toolBatchExpand as Record<string, boolean> | undefined) ?? {})
      )
      const next = toggleToolBatchExpanded(cur, batchId)
      return $.set({
        ...$.model,
        toolBatchExpand: Object.fromEntries(next.entries())
      })
    },
    ComposerDraftUpdated: ($, { value, cursorOffset }) => {
      if (value !== zeratulDictationController.getExpectedPostInsertDraft()) {
        zeratulDictationController.invalidateUndoOnManualEdit()
      }
      const nextVoiceSnap = zeratulDictationController.getSnapshot()
      const trigger = extractComposerTrigger(value, cursorOffset)
      if (trigger) {
        return $.set({
          ...$.model,
          composerDraft: value,
          zeratulVoiceSnapshot: nextVoiceSnap
        }).run(
          UpdateComposerAutocompleteCommand.make({
            activeHostId: $.model.activeHostId,
            activeSessionId: $.model.activeSessionId,
            cachedFiles: $.model.workspaceFilesCache,
            cachedSessionId: $.model.workspaceFilesSessionId,
            inputValue: value,
            cursorOffset
          })
        )
      }
      return $.set({
        ...$.model,
        composerDraft: value,
        zeratulVoiceSnapshot: nextVoiceSnap,
        ...(($.model.autocompleteItems as ReadonlyArray<unknown>).length > 0
          ? { autocompleteItems: [], autocompleteIndex: 0 }
          : {})
      })
    },
    ComposerMentionTriggered: ($) => {
      const prev = readLiveComposerDraft($.model.composerDraft)
      const next = prev.endsWith("@") || prev.length === 0 ? `${prev}@` : `${prev} @`
      writeLiveComposerDraft(next, true)
      return $.set({
        ...$.model,
        composerDraft: next
      }).run(
        UpdateComposerAutocompleteCommand.make({
          activeHostId: $.model.activeHostId,
          activeSessionId: $.model.activeSessionId,
          cachedFiles: $.model.workspaceFilesCache,
          cachedSessionId: $.model.workspaceFilesSessionId,
          inputValue: next,
          cursorOffset: next.length
        })
      )
    },
    CycleComposerPermissionMode: ($, { nextUi }) => {
      triggerMobileHaptic("light")
      const next = $.set({
        ...$.model,
        activePermissionMode: nextUi
      })
      if (
        $.model.activeSelectionKind === "live" &&
        $.model.activeHostId &&
        $.model.activeSessionId
      ) {
        return next.run(
          ConfigureSessionCommand.make({
            hostId: $.model.activeHostId,
            sessionId: $.model.activeSessionId,
            permissionMode: nextUi,
            fallbackModel: $.model.activeModel,
            fallbackEffort: $.model.activeReasoningEffort,
            fallbackMode: nextUi
          })
        )
      }
      return next
    },
    // GH-15062 & GH-15064 Inbox shelves, search, triage & archived bulk actions
    InboxSearchChanged: ($, { query }) =>
      $.set({
        ...$.model,
        inboxSearchQuery: query
      }),
    ClearInboxSearch: ($) =>
      $.set({
        ...$.model,
        inboxSearchQuery: "",
        inboxSearchHits: []
      }),
    ToggleInboxShelf: ($, { shelfId }) => {
      const prevOverrides = $.model.shelfCollapseOverrides ?? {}
      const defaultCollapsed = shelfId === "snoozed" || shelfId === "local_harnesses"
      const curCollapsed = prevOverrides[shelfId] ?? defaultCollapsed
      const nextCollapsed = !curCollapsed
      const curLegacy = $.model.collapsedShelves ?? []
      const nextLegacy = nextCollapsed
        ? curLegacy.includes(shelfId)
          ? curLegacy
          : [...curLegacy, shelfId]
        : curLegacy.filter((s) => s !== shelfId)
      return $.set({
        ...$.model,
        shelfCollapseOverrides: { ...prevOverrides, [shelfId]: nextCollapsed },
        collapsedShelves: nextLegacy
      })
    },
    ShowMoreSettled: ($) =>
      $.set({
        ...$.model,
        settledVisibleCount:
          ($.model.settledVisibleCount ?? SETTLED_INITIAL_PAGE_SIZE) + SETTLED_PAGE_INCREMENT
      }),
    ToggleInboxShowArchived: ($) =>
      $.set({
        ...$.model,
        inboxShowArchived: !($.model.inboxShowArchived ?? false)
      }),
    TriageInboxRow: ($, { rowKey, action, title }) => {
      triggerMobileHaptic("medium")
      const nowMs = Date.now()
      const prevOverrides = $.model.triageOverrides ?? {}
      const prevSnoozeOverrides = $.model.snoozeUntilOverrides ?? {}
      const prevSettledOverrides = $.model.settledAtOverrides ?? {}
      const prevHadOverride = Object.prototype.hasOwnProperty.call(prevOverrides, rowKey)
      const prevState = (prevOverrides[rowKey] as InboxTriageState | undefined) ?? "active"
      const prevSnoozedUntilMs = prevSnoozeOverrides[rowKey]
      const nextState: InboxTriageState =
        action === "restore"
          ? "active"
          : action === "archive"
            ? "archived"
            : action === "snooze"
              ? "snoozed"
              : "settled"
      const sepIdx = rowKey.indexOf(":")
      const hostPart = sepIdx >= 0 ? rowKey.slice(0, sepIdx) : ""
      const sessionPart = sepIdx >= 0 ? rowKey.slice(sepIdx + 1) : rowKey
      const nextSnoozeOverrides = { ...prevSnoozeOverrides }
      const nextSettledOverrides = { ...prevSettledOverrides }
      if (action === "snooze") {
        nextSnoozeOverrides[rowKey] = nowMs + DEFAULT_SNOOZE_DURATION_MS
      } else {
        delete nextSnoozeOverrides[rowKey]
      }
      if (action === "settle") {
        nextSettledOverrides[rowKey] = nowMs
      } else if (action === "restore") {
        delete nextSettledOverrides[rowKey]
      }
      const undo: UndoTriageState = {
        rowKey,
        sessionId: sessionPart,
        hostId: hostPart,
        title: title?.trim() || sessionPart,
        action,
        previousTriageState: prevState,
        previousHadOverride: prevHadOverride,
        previousSnoozedUntilMs: prevSnoozedUntilMs,
        expiresAtMs: nowMs + 6_000
      }
      return $.set({
        ...$.model,
        triageOverrides: { ...prevOverrides, [rowKey]: nextState },
        snoozeUntilOverrides: nextSnoozeOverrides,
        settledAtOverrides: nextSettledOverrides,
        undoTriage: undo
      })
    },
    UndoTriageRequested: ($) => {
      const undo = $.model.undoTriage as UndoTriageState | undefined
      if (!undo) return $.set($.model)
      const nextOverrides = { ...($.model.triageOverrides ?? {}) }
      if (undo.previousHadOverride === false) {
        delete nextOverrides[undo.rowKey]
      } else {
        nextOverrides[undo.rowKey] = undo.previousTriageState
      }
      const nextSnoozeOverrides = { ...($.model.snoozeUntilOverrides ?? {}) }
      if (undo.previousSnoozedUntilMs !== undefined) {
        nextSnoozeOverrides[undo.rowKey] = undo.previousSnoozedUntilMs
      } else {
        delete nextSnoozeOverrides[undo.rowKey]
      }
      return $.set({
        ...$.model,
        triageOverrides: nextOverrides,
        snoozeUntilOverrides: nextSnoozeOverrides,
        undoTriage: undefined
      })
    },
    DismissUndoTriage: ($) =>
      $.set({
        ...$.model,
        undoTriage: undefined
      }),
    ToggleArchivedSelection: ($, { rowKey }) => {
      const next = toggleArchivedSelection(new Set($.model.selectedArchivedIds ?? []), rowKey)
      return $.set({
        ...$.model,
        selectedArchivedIds: [...next]
      })
    },
    SelectAllArchivedRequested: ($) => {
      const overrides = $.model.triageOverrides ?? {}
      const archivedKeys = Object.entries(overrides)
        .filter(([, st]) => st === "archived")
        .map(([k]) => k)
      return $.set({
        ...$.model,
        selectedArchivedIds: archivedKeys
      })
    },
    ClearArchivedSelectionRequested: ($) =>
      $.set({
        ...$.model,
        selectedArchivedIds: []
      }),
    BulkUnarchiveRequested: ($) => {
      const selected = [...($.model.selectedArchivedIds ?? [])]
      if (selected.length === 0) return $.set($.model)
      return $.set({
        ...$.model,
        errorNotice: undefined,
        statusNotice: "Restoring..."
      }).run(BulkUnarchiveCommand.make({ rowKeys: selected }))
    },
    BulkUnarchiveCompleted: ($, { ids }) => {
      const nextOverrides = { ...($.model.triageOverrides ?? {}) }
      for (const id of ids) nextOverrides[id] = "active"
      return $.set({
        ...$.model,
        triageOverrides: nextOverrides,
        selectedArchivedIds: [],
        statusNotice: `Restored ${ids.length}`
      }).run(RefreshInboxCommand.make())
    },
    // GH-15063 New thread draft
    NewThreadBaseBranchChanged: ($, { branch }) =>
      $.set({
        ...$.model,
        newThreadBaseBranch: branch
      }),
    NewThreadDraftPromptChanged: ($, { prompt }) =>
      $.set({
        ...$.model,
        newThreadDraftPrompt: prompt
      }),
    // GH-15065 Terminal VT sheet
    OpenTerminalVtSheet: ($) => {
      const existing = $.model.terminalVtState as
        | { tabs: ReadonlyArray<VtTabViewModel>; activePtyId?: string; fontPx: number; ctrlActive: boolean; altActive: boolean }
        | undefined
      const initialTabs: ReadonlyArray<VtTabViewModel> =
        existing && existing.tabs.length > 0
          ? existing.tabs
          : [
              {
                ptyId: "pty-1",
                label: "Shell 1",
                buffer: applyVtChunk(createVtScreenBuffer(80, 24), $.model.ptyOutput || "$ ready\r\n"),
                cols: 80,
                rows: 24,
                running: $.model.ptyRunning,
                exitCode: $.model.ptyExitCode
              }
            ]
      return $.set({
        ...$.model,
        ...CLOSED_MODAL_SHEETS,
        terminalVtOpen: true,
        terminalVtState: {
          tabs: initialTabs,
          activePtyId: existing?.activePtyId ?? initialTabs[0]?.ptyId,
          fontPx: existing?.fontPx ?? PTY_DEFAULT_FONT_PX,
          ctrlActive: existing?.ctrlActive ?? false,
          altActive: existing?.altActive ?? false
        }
      })
    },
    CloseTerminalVtSheet: ($) =>
      $.set({
        ...$.model,
        terminalVtOpen: false
      }),
    TerminalVtSelectTab: ($, { ptyId }) => {
      const st = $.model.terminalVtState as
        | { tabs: ReadonlyArray<VtTabViewModel>; activePtyId?: string; fontPx: number; ctrlActive: boolean; altActive: boolean }
        | undefined
      if (!st) return $.set($.model)
      return $.set({
        ...$.model,
        terminalVtState: { ...st, activePtyId: ptyId }
      })
    },
    TerminalVtNewTab: ($) => {
      const hostId = $.model.activeHostId
      const sessionId = $.model.activeSessionId
      const online = ($.model.hosts as ReadonlyArray<PairedHostSummary>).some(
        (h) => h.hostId === hostId && h.reachability !== "offline"
      )
      if (!hostId || !sessionId || !online) {
        return $.set({
          ...$.model,
          errorNotice: "Connect to host to open a terminal tab"
        })
      }
      return $.set({ ...$.model, errorNotice: undefined }).run(
        TerminalVtNewTabCommand.make({ hostId, sessionId, cols: 80, rows: 24 })
      )
    },
    TerminalVtTabCreated: ($, { ptyId, cols, rows, label }) => {
      const st = $.model.terminalVtState as
        | { tabs: ReadonlyArray<VtTabViewModel>; activePtyId?: string; fontPx: number; ctrlActive: boolean; altActive: boolean }
        | undefined
      const tabs = st?.tabs ?? []
      const nextTab: VtTabViewModel = {
        ptyId,
        label: label ?? `Shell ${tabs.length + 1}`,
        buffer: createVtScreenBuffer(cols, rows),
        cols,
        rows,
        running: true
      }
      return $.set({
        ...$.model,
        terminalVtState: {
          tabs: [...tabs, nextTab],
          activePtyId: ptyId,
          fontPx: st?.fontPx ?? PTY_DEFAULT_FONT_PX,
          ctrlActive: false,
          altActive: false
        }
      })
    },
    TerminalVtCloseTab: ($, { ptyId }) => {
      const hostId = $.model.activeHostId
      const sessionId = $.model.activeSessionId
      const online = ($.model.hosts as ReadonlyArray<PairedHostSummary>).some(
        (h) => h.hostId === hostId && h.reachability !== "offline"
      )
      if (!hostId || !sessionId || !online) {
        return $.set({
          ...$.model,
          errorNotice: "Connect to host to close terminal tab"
        })
      }
      return $.set({ ...$.model, errorNotice: undefined }).run(
        TerminalVtCloseTabCommand.make({ hostId, sessionId, ptyId })
      )
    },
    TerminalVtTabClosed: ($, { ptyId }) => {
      const st = $.model.terminalVtState as
        | { tabs: ReadonlyArray<VtTabViewModel>; activePtyId?: string; fontPx: number; ctrlActive: boolean; altActive: boolean }
        | undefined
      if (!st) return $.set($.model)
      const nextTabs = st.tabs.filter((t) => t.ptyId !== ptyId)
      return $.set({
        ...$.model,
        terminalVtState: {
          ...st,
          tabs: nextTabs,
          activePtyId: st.activePtyId === ptyId ? nextTabs[0]?.ptyId : st.activePtyId
        }
      })
    },
    TerminalVtAdjustFont: ($, { delta }) => {
      const st = $.model.terminalVtState as
        | { tabs: ReadonlyArray<VtTabViewModel>; activePtyId?: string; fontPx: number; ctrlActive: boolean; altActive: boolean }
        | undefined
      if (!st) return $.set($.model)
      return $.set({
        ...$.model,
        terminalVtState: { ...st, fontPx: clampPtyFontPx(st.fontPx + delta) }
      })
    },
    TerminalVtSpecialKey: ($, { key }) => {
      const st = $.model.terminalVtState as
        | { tabs: ReadonlyArray<VtTabViewModel>; activePtyId?: string; fontPx: number; ctrlActive: boolean; altActive: boolean }
        | undefined
      if (!st) return $.set($.model)
      if (key === "ctrl") {
        return $.set({ ...$.model, terminalVtState: { ...st, ctrlActive: !st.ctrlActive } })
      }
      if (key === "alt") {
        return $.set({ ...$.model, terminalVtState: { ...st, altActive: !st.altActive } })
      }
      const nextState = { ...st, ctrlActive: false, altActive: false }
      const bytes = encodeTerminalSpecialKeyBytes(key, st.ctrlActive, st.altActive)
      const hostId = $.model.activeHostId
      const sessionId = $.model.activeSessionId
      const online = ($.model.hosts as ReadonlyArray<PairedHostSummary>).some(
        (h) => h.hostId === hostId && h.reachability !== "offline"
      )
      if (!bytes || !st.activePtyId || !hostId || !sessionId || !online) {
        return $.set({
          ...$.model,
          terminalVtState: nextState,
          ...(bytes && !online ? { errorNotice: "Offline; terminal input dropped" } : {})
        })
      }
      return $.set({ ...$.model, terminalVtState: nextState }).run(
        TerminalVtSendInputCommand.make({ hostId, sessionId, ptyId: st.activePtyId, data: bytes })
      )
    },
    TerminalVtSendInput: ($, { text }) => {
      const st = $.model.terminalVtState as
        | { tabs: ReadonlyArray<VtTabViewModel>; activePtyId?: string; fontPx: number; ctrlActive: boolean; altActive: boolean }
        | undefined
      if (!st || !st.activePtyId) return $.set($.model)
      const nextState = { ...st, ctrlActive: false, altActive: false }
      const hostId = $.model.activeHostId
      const sessionId = $.model.activeSessionId
      const online = ($.model.hosts as ReadonlyArray<PairedHostSummary>).some(
        (h) => h.hostId === hostId && h.reachability !== "offline"
      )
      if (!hostId || !sessionId || !online) {
        return $.set({
          ...$.model,
          terminalVtState: nextState,
          errorNotice: "Offline; terminal input dropped"
        })
      }
      return $.set({ ...$.model, terminalVtState: nextState }).run(
        TerminalVtSendInputCommand.make({ hostId, sessionId, ptyId: st.activePtyId, data: text })
      )
    },
    TerminalVtInputResult: ($, { ok, message }) =>
      ok
        ? $.set($.model)
        : $.set({
            ...$.model,
            errorNotice: message ?? "Terminal input failed"
          }),
    // GH-15066 Git writeback & fuzzy file filter
    GitCommitMessageChanged: ($, { value }) =>
      $.set({ ...$.model, gitCommitMessage: value }),
    GitCommitRequested: ($) => {
      const hostId = $.model.activeHostId
      const sessionId = $.model.activeSessionId
      const message = ($.model.gitCommitMessage ?? "").trim()
      const online = ($.model.hosts as ReadonlyArray<PairedHostSummary>).some(
        (h) => h.hostId === hostId && h.reachability !== "offline"
      )
      if (!hostId || !sessionId || !online) {
        return $.set({ ...$.model, gitLastError: "Offline; cannot commit" })
      }
      if (!message) {
        return $.set({ ...$.model, gitLastError: "Enter a commit message" })
      }
      return $.set({ ...$.model, gitLastError: undefined }).run(
        GitWritebackCommand.make({ hostId, sessionId, action: "commit", message })
      )
    },
    GitPushRequested: ($, { confirmDefaultBranch }) => {
      const hostId = $.model.activeHostId
      const sessionId = $.model.activeSessionId
      const online = ($.model.hosts as ReadonlyArray<PairedHostSummary>).some(
        (h) => h.hostId === hostId && h.reachability !== "offline"
      )
      if (!hostId || !sessionId || !online) {
        return $.set({ ...$.model, gitLastError: "Offline; cannot push" })
      }
      return $.set({ ...$.model, gitLastError: undefined }).run(
        GitWritebackCommand.make({
          hostId,
          sessionId,
          action: "push",
          confirmDefaultBranch
        })
      )
    },
    GitPullRequested: ($) => {
      const hostId = $.model.activeHostId
      const sessionId = $.model.activeSessionId
      const online = ($.model.hosts as ReadonlyArray<PairedHostSummary>).some(
        (h) => h.hostId === hostId && h.reachability !== "offline"
      )
      if (!hostId || !sessionId || !online) {
        return $.set({ ...$.model, gitLastError: "Offline; cannot pull" })
      }
      return $.set({ ...$.model, gitLastError: undefined }).run(
        GitWritebackCommand.make({ hostId, sessionId, action: "pull" })
      )
    },
    GitCheckoutBranchRequested: ($, { branch }) => {
      const hostId = $.model.activeHostId
      const sessionId = $.model.activeSessionId
      const online = ($.model.hosts as ReadonlyArray<PairedHostSummary>).some(
        (h) => h.hostId === hostId && h.reachability !== "offline"
      )
      if (!hostId || !sessionId || !online) {
        return $.set({ ...$.model, gitLastError: "Offline; cannot switch branch" })
      }
      return $.set({ ...$.model, gitLastError: undefined }).run(
        GitWritebackCommand.make({ hostId, sessionId, action: "checkout", branch })
      )
    },
    GitWritebackSucceeded: ($, { action, branch, notice }) =>
      $.set({
        ...$.model,
        ...(action === "commit" ? { gitCommitMessage: "" } : {}),
        ...(action === "push" ? { gitConfirmDefaultPush: false } : {}),
        ...(branch ? { diffBranch: branch } : {}),
        gitLastError: undefined,
        statusNotice: notice
      }),
    GitWritebackFailed: ($, { message, confirmDefaultBranch }) =>
      $.set({
        ...$.model,
        gitLastError: message,
        ...(confirmDefaultBranch !== undefined ? { gitConfirmDefaultPush: confirmDefaultBranch } : {}),
        errorNotice: message
      }),
    FilesFuzzyQueryChanged: ($, { query }) =>
      $.set({ ...$.model, filesFuzzyQuery: query }),
    FileJumpLineInputChanged: ($, { value }) =>
      $.set({ ...$.model, fileJumpLineInput: value }),
    FileJumpToLineRequested: ($) => {
      const parsed = Number.parseInt(($.model.fileJumpLineInput ?? "").trim(), 10)
      return $.set({
        ...$.model,
        fileActiveLine: Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
      })
    },
    // GH-15067 Subagents & queued follow-ups
    OpenSubagentDrawer: ($) =>
      $.set({ ...$.model, subagentDrawerOpen: true }),
    CloseSubagentDrawer: ($) =>
      $.set({ ...$.model, subagentDrawerOpen: false }),
    StopSubagentRequested: ($, { taskId }) => {
      const hostId = $.model.activeHostId
      const sessionId = $.model.activeSessionId
      const online = ($.model.hosts as ReadonlyArray<PairedHostSummary>).some(
        (h) => h.hostId === hostId && h.reachability !== "offline"
      )
      if (!hostId || !sessionId || !online) {
        return $.set({
          ...$.model,
          errorNotice: "Offline; cannot stop subagent"
        })
      }
      return $.set({ ...$.model, errorNotice: undefined }).run(
        StopSubagentCommand.make({ hostId, sessionId, taskId })
      )
    },
    SubagentStopCompleted: ($, { taskId, notice }) => {
      const tasks = ($.model.subagents as ReadonlyArray<SubagentTaskSummary> | undefined) ?? []
      return $.set({
        ...$.model,
        subagents: tasks.map((t) => (t.taskId === taskId ? { ...t, status: "stopped" as const } : t)),
        statusNotice: notice
      })
    },
    ToggleQueuedExpanded: ($) =>
      $.set({ ...$.model, queuedExpanded: !($.model.queuedExpanded ?? false) }),
    EditQueuedFollowUp: ($, { clientMessageId }) => {
      const pulled = outboxQueue.pullForEdit(clientMessageId)
      if (!pulled) return $.set($.model)
      writeLiveComposerDraft(pulled.prompt, true)
      const restoredAttachments: ReadonlyArray<MobilePickedAttachment> = pulled.attachments.map(
        (att) => ({
          id: att.id,
          fileName: att.fileName,
          mediaType: att.mediaType,
          byteLength: att.byteLength,
          base64Data: att.base64Data,
          previewDataUrl: att.mediaType.startsWith("image/")
            ? `data:${att.mediaType};base64,${att.base64Data}`
            : undefined
        })
      )
      return $.set({
        ...$.model,
        composerDraft: pulled.prompt,
        draftAttachments:
          restoredAttachments.length > 0
            ? restoredAttachments
            : ($.model.draftAttachments as ReadonlyArray<MobilePickedAttachment>),
        outboxTick: $.model.outboxTick + 1,
        statusNotice: "Loaded into composer"
      })
    },
    SteerQueuedFollowUp: ($, { clientMessageId }) => {
      const hostId = $.model.activeHostId
      const sessionId = $.model.activeSessionId
      if (!hostId || !sessionId) return $.set($.model)
      const item = outboxQueue
        .listForSession(hostId, sessionId)
        .find((q) => q.clientMessageId === clientMessageId)
      if (!item) return $.set($.model)
      const online = ($.model.hosts as ReadonlyArray<PairedHostSummary>).some(
        (h) => h.hostId === item.hostId && h.reachability !== "offline"
      )
      if (!online) {
        return $.set({
          ...$.model,
          errorNotice: "Offline; cannot steer follow-up"
        })
      }
      return $.set({ ...$.model, errorNotice: undefined }).run(
        SteerQueuedFollowUpCommand.make({
          clientMessageId: item.clientMessageId,
          hostId: item.hostId,
          sessionId: item.sessionId,
          prompt: item.prompt
        })
      )
    },
    RemoveQueuedFollowUp: ($, { clientMessageId }) => {
      outboxQueue.remove(clientMessageId)
      return $.set({ ...$.model, outboxTick: $.model.outboxTick + 1 })
    },
    ReorderQueuedFollowUps: ($, { orderedIds }) => {
      outboxQueue.reorder(orderedIds)
      return $.set({ ...$.model, outboxTick: $.model.outboxTick + 1 })
    },
    // GH-15068 Host health & scheduled tasks
    EvictHostIdleCachesRequested: ($) =>
      $.set({
        ...$.model,
        hostEvictingCaches: false,
        statusNotice: "Idle caches cleared"
      }),
    ToggleHostHealthAdvanced: ($, { open }) =>
      $.set({ ...$.model, hostHealthAdvancedOpen: open }),
    HostHealthLoaded: ($, { resources, scheduledTasks }) =>
      $.set({
        ...$.model,
        ...(resources !== undefined ? { hostResources: resources } : {}),
        ...(scheduledTasks !== undefined ? { hostScheduledTasks: scheduledTasks } : {})
      }),
    ToggleScheduledTask: ($, { taskId }) => {
      const hosts = $.model.hosts as ReadonlyArray<PairedHostSummary>
      const host = hosts.find((h) => h.hostId === $.model.inspectedHostId) ?? hosts[0]
      if (!host || host.reachability === "offline") {
        return $.set({ ...$.model, errorNotice: "Offline; cannot update task" })
      }
      return $.set({ ...$.model, errorNotice: undefined }).run(
        ScheduledTaskActionCommand.make({ hostId: host.hostId, taskId, action: "toggle" })
      )
    },
    RunScheduledTask: ($, { taskId }) => {
      const hosts = $.model.hosts as ReadonlyArray<PairedHostSummary>
      const host = hosts.find((h) => h.hostId === $.model.inspectedHostId) ?? hosts[0]
      if (!host || host.reachability === "offline") {
        return $.set({ ...$.model, errorNotice: "Offline; cannot run task" })
      }
      return $.set({ ...$.model, errorNotice: undefined }).run(
        ScheduledTaskActionCommand.make({ hostId: host.hostId, taskId, action: "run" })
      )
    },
    ApproveScheduledTask: ($, { taskId }) => {
      const hosts = $.model.hosts as ReadonlyArray<PairedHostSummary>
      const host = hosts.find((h) => h.hostId === $.model.inspectedHostId) ?? hosts[0]
      if (!host || host.reachability === "offline") {
        return $.set({ ...$.model, errorNotice: "Offline; cannot approve task" })
      }
      return $.set({ ...$.model, errorNotice: undefined }).run(
        ScheduledTaskActionCommand.make({ hostId: host.hostId, taskId, action: "approve" })
      )
    },
    ScheduledTaskActionCompleted: ($, { taskId, action, task, notice }) => {
      const tasks = ($.model.hostScheduledTasks as ReadonlyArray<ScheduledTaskItemView> | undefined) ?? []
      const nextTasks =
        task && typeof task === "object"
          ? tasks.map((t) => (t.id === taskId ? (task as ScheduledTaskItemView) : t))
          : action === "toggle"
            ? tasks.map((t) => (t.id === taskId ? { ...t, enabled: !t.enabled } : t))
            : action === "approve"
              ? tasks.map((t) =>
                  t.id === taskId ? { ...t, approvalStatus: "approved" as const } : t
                )
              : tasks
      return $.set({
        ...$.model,
        hostScheduledTasks: nextTasks,
        statusNotice: notice
      })
    },
    // GH-15069 Question collapse, plan save & preview error bar
    ToggleQuestionCollapsed: ($, { approvalId }) => {
      const cur = $.model.collapsedQuestionIds ?? []
      const next = cur.includes(approvalId)
        ? cur.filter((id) => id !== approvalId)
        : [...cur, approvalId]
      return $.set({ ...$.model, collapsedQuestionIds: next })
    },
    SavePlanMarkdownRequested: ($, { approvalId }) => {
      const appr = ($.model.activeApprovals as ReadonlyArray<LiveApprovalView>).find(
        (a) => a.approvalID === approvalId
      )
      if (appr) {
        const md = parsePlanApprovalMarkdown(appr)
        const meta = buildPlanMarkdownDownloadMeta(md)
        if (typeof document !== "undefined" && typeof Blob !== "undefined" && typeof URL !== "undefined") {
          const blob = new Blob([meta.content], { type: meta.mimeType })
          const url = URL.createObjectURL(blob)
          const a = document.createElement("a")
          a.href = url
          a.download = meta.filename
          a.click()
          URL.revokeObjectURL(url)
        }
      }
      return $.set({ ...$.model, statusNotice: "Saved plan.md" })
    },
    SendPreviewErrorToChat: ($, { message, stack }) => {
      const snippet = stack ? `${message}\n\n${stack}` : message
      const prev = readLiveComposerDraft($.model.composerDraft)
      const next = prev.trim().length > 0 ? `${prev.trimEnd()}\n\n${snippet}` : snippet
      writeLiveComposerDraft(next, true)
      return $.set({
        ...$.model,
        composerDraft: next,
        previewErrors: [],
        statusNotice: "Error added to draft"
      })
    },
    DismissPreviewErrorBar: ($) =>
      $.set({ ...$.model, previewErrors: [] }),
    OtaCheckRequested: ($, { silent }) => {
      const now = Date.now()
      const throttleMs =
        $.model.otaAutoUpdateDev === true
          ? OTA_DEV_POLL_INTERVAL_MS - 500
          : OTA_VISIBILITY_THROTTLE_MS
      if (silent && now - ($.model.otaLastCheckedMs ?? 0) < throttleMs) {
        return $.set($.model)
      }
      if ($.model.otaChecking === true || $.model.otaApplying === true) {
        return $.set($.model)
      }
      return $.set({
        ...$.model,
        otaChecking: silent ? $.model.otaChecking : true,
        otaLastCheckedMs: now,
        ...(silent ? {} : { errorNotice: undefined, statusNotice: undefined })
      }).run(OtaCheckAndStageCommand.make({ silent }))
    },
    OtaStatusLoaded: ($, { status, checkedAtMs, silent }) => {
      const nextStatus = (status ?? $.model.otaStatus) as MobileOtaStatus | undefined
      const baseModel = {
        ...$.model,
        otaStatus: nextStatus,
        otaChecking: silent ? $.model.otaChecking : false,
        otaLastCheckedMs: checkedAtMs ?? $.model.otaLastCheckedMs
      }
      const hasStaged =
        nextStatus !== undefined &&
        nextStatus.stagedGeneration > nextStatus.activeGeneration &&
        nextStatus.stagedGeneration > nextStatus.embeddedGeneration
      if (baseModel.otaAutoUpdateDev === true && hasStaged && baseModel.otaApplying !== true) {
        const voiceActive =
          (baseModel.voiceState as MobileVoiceDuplexState | undefined)?.active === true ||
          zeratulDictationController.isActive()
        const draftEl =
          typeof document !== "undefined"
            ? (document.getElementById("pm-composer-input") as HTMLTextAreaElement | null)
            : null
        const hasUnsentDraft =
          (baseModel.composerDraft ?? "").trim().length > 0 ||
          (draftEl?.value.trim().length ?? 0) > 0 ||
          (baseModel.draftAttachments as ReadonlyArray<MobilePickedAttachment>).length > 0 ||
          outboxQueue.size() > 0
        if (!voiceActive && !hasUnsentDraft) {
          return $.set({
            ...baseModel,
            otaApplying: true
          }).run(
            OtaApplyStagedCommand.make({
              voiceActive: false,
              turnActive: false,
              approvalPending: false,
              hasUnsentDraft: false
            })
          )
        }
      }
      return $.set(baseModel)
    },
    ToggleDevAutoOtaRequested: ($) => {
      const nextEnabled = !($.model.otaAutoUpdateDev === true)
      writeDevAutoOtaEnabled(nextEnabled)
      const nextState = $.set({
        ...$.model,
        otaAutoUpdateDev: nextEnabled
      })
      return nextEnabled ? nextState.run(OtaCheckAndStageCommand.make({ silent: true })) : nextState
    },
    OtaApplyRequested: ($) => {
      if ($.model.otaApplying === true) return $.set($.model)
      const voiceActive =
        ($.model.voiceState as MobileVoiceDuplexState | undefined)?.active === true ||
        zeratulDictationController.isActive()
      const turnActive = $.model.activeStatus === "running" || $.model.sendingPrompt
      const approvalPending =
        ($.model.activeApprovals as ReadonlyArray<LiveApprovalView>).length > 0 ||
        $.model.clientMcpPrompt !== undefined
      const draftEl =
        typeof document !== "undefined" && typeof document.getElementById === "function"
          ? (document.getElementById("pm-composer-input") as HTMLTextAreaElement | null)
          : null
      const scrollEl =
        typeof document !== "undefined" && typeof document.getElementById === "function"
          ? document.getElementById("pm-thread-scroll")
          : null
      const rawDraftText = draftEl?.value ?? $.model.composerDraft ?? ""
      const hasAttachmentsOrOutbox =
        ($.model.draftAttachments as ReadonlyArray<MobilePickedAttachment>).length > 0 ||
        outboxQueue.size() > 0
      const hasUnsentDraft = rawDraftText.trim().length > 0 || hasAttachmentsOrOutbox
      const currentOta = $.model.otaStatus as MobileOtaStatus | undefined
      const psb1Continuation =
        rawDraftText.trim().length > 0 && !hasAttachmentsOrOutbox && currentOta
          ? {
              schemaVersion: 1 as const,
              runtimeFingerprint: currentOta.runtimeFingerprint,
              schemaWatermark: PSIONIC_MOBILE_PMU1_SCHEMA_V1,
              composerDraft: rawDraftText,
              scrollOffsetPt: Math.max(0, Math.round(scrollEl?.scrollTop ?? 0)),
              isFollowingTail: scrollTracker.isFollowingTail,
              activeSessionCursor: $.model.activeSessionId ?? ""
            }
          : undefined
      return $.set({
        ...$.model,
        otaApplying: true,
        errorNotice: undefined,
        statusNotice: undefined
      }).run(
        OtaApplyStagedCommand.make({
          voiceActive,
          turnActive,
          approvalPending,
          hasUnsentDraft,
          ...(psb1Continuation ? { psb1Continuation } : {})
        })
      )
    },
    OtaApplyCompleted: ($, { applied, status, deferredReason, errorNotice }) => {
      const deferNotice =
        !applied && !errorNotice && deferredReason
          ? deferredReason === "session_busy_or_draft_unsent"
            ? "Finish active turn or draft before reloading"
            : "No staged update ready"
          : undefined
      return $.set({
        ...$.model,
        otaApplying: false,
        otaStatus: status ?? $.model.otaStatus,
        ...(errorNotice ? { errorNotice } : {}),
        ...(deferNotice ? { statusNotice: deferNotice } : {})
      })
    },
    OpenUnpairedGymRequested: ($) =>
      $.set({
        ...$.model,
        activeTab: "gym",
        unpairedGymOpen: true,
        errorNotice: undefined
      }).run(ZealotGetStatusCommand.make({})),
    CloseUnpairedGymRequested: ($) =>
      $.set({
        ...$.model,
        activeTab: "inbox",
        unpairedGymOpen: false,
        errorNotice: undefined
      }),
    ZealotRefreshStatusRequested: ($) => {
      if ($.model.activeTab !== "gym" && !$.model.unpairedGymOpen) {
        return $.set($.model)
      }
      return $.set($.model).run(ZealotGetStatusCommand.make({}))
    },
    ZealotSelectSubView: ($, { subView }) => {
      const gym = asZealotGymState($.model.zealotGym)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          subView,
          error: undefined,
          shareNotice: undefined
        }
      })
    },
    ZealotSelectBackend: ($, { backend }) => {
      const gym = asZealotGymState($.model.zealotGym)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          status: gym.status ? { ...gym.status, preferredBackend: backend } : gym.status,
          error: undefined
        }
      }).run(ZealotGetStatusCommand.make({ preferredBackend: backend }))
    },
    ZealotStatusSynced: ($, { status }) => {
      const gym = asZealotGymState($.model.zealotGym)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          busy: false,
          busyAction: undefined,
          status: status as MobileZealotStatus,
          error: undefined
        }
      })
    },
    ZealotProgressArrived: ($, { progress }) => {
      const gym = asZealotGymState($.model.zealotGym)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          downloadProgress: progress as MobileZealotDownloadProgressEvent
        }
      })
    },
    ZealotDownloadRequested: ($) => {
      const gym = asZealotGymState($.model.zealotGym)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          busy: true,
          busyAction: "download",
          error: undefined
        }
      }).run(ZealotDownloadCommand.make())
    },
    ZealotLoadRequested: ($) => {
      const gym = asZealotGymState($.model.zealotGym)
      const preferredBackend = gym.status?.preferredBackend
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          busy: true,
          busyAction: "load",
          error: undefined
        }
      }).run(
        ZealotLoadCommand.make(preferredBackend ? { preferredBackend } : {})
      )
    },
    ZealotUnloadRequested: ($) => {
      const gym = asZealotGymState($.model.zealotGym)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          busy: true,
          busyAction: "unload",
          error: undefined
        }
      }).run(ZealotUnloadCommand.make())
    },
    ZealotDeleteRequested: ($) => {
      const gym = asZealotGymState($.model.zealotGym)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          busy: true,
          busyAction: "delete",
          downloadProgress: undefined,
          probeResult: undefined,
          redactResult: undefined,
          error: undefined
        }
      }).run(ZealotDeleteCommand.make())
    },
    ZealotLeakDrillRequested: ($) => {
      const gym = asZealotGymState($.model.zealotGym)
      const startedAtMs = Date.now()
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          busy: true,
          busyAction: "leak",
          benchProgress: {
            mode: "leak",
            startedAtMs,
            headline: "Leak drill",
            detail: "Running 10x Load/Unload",
            backend: gym.status?.activeBackend ?? gym.status?.preferredBackend ?? "auto",
            steps: [
              {
                id: "leak",
                label: "10x Load/Unload",
                status: "running",
                detail: "Measuring dirty RSS drift"
              }
            ]
          },
          error: undefined
        }
      }).run(
        ZealotRunBenchCommand.make({
          runLeakDrill: true,
          leakDrillOnly: true,
          startedAtMs
        })
      )
    },
    ZealotSelectPlaygroundPreset: ($, { presetId }) => {
      const gym = asZealotGymState($.model.zealotGym)
      const preset = ZEALOT_PLAYGROUND_PRESETS.find((p) => p.id === presetId)
      if (!preset) return $.set($.model)
      if (typeof document !== "undefined") {
        const el = document.getElementById(
          ZEALOT_PLAYGROUND_INPUT_ID
        ) as HTMLTextAreaElement | null
        if (el) el.value = preset.sampleInput
      }
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          playgroundPresetId: preset.id,
          playgroundInput: preset.sampleInput,
          liveShuffleMaxDelta: undefined,
          error: undefined
        }
      })
    },
    ZealotSelectLayer1Override: ($, { override }) => {
      const gym = asZealotGymState($.model.zealotGym)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          layer1Override: override as ZealotLayer1Override,
          error: undefined
        }
      })
    },
    ZealotRunProbeRequested: ($, { shuffleNext }) => {
      const gym = asZealotGymState($.model.zealotGym)
      const isShuffle = shuffleNext === true
      const nextOrder = isShuffle
        ? permuteCandidateOptions(gym.candidateOrder, gym.shuffleCount)
        : gym.candidateOrder
      const matchedPreset = ZEALOT_PLAYGROUND_PRESETS.find(
        (p) => p.id === gym.playgroundPresetId
      )
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          busy: true,
          busyAction: isShuffle ? "shuffle" : "probe",
          error: undefined
        }
      }).run(
        ZealotProbeCommand.make({
          fallbackInput: gym.playgroundInput,
          preset: matchedPreset?.wirePreset ?? "custom",
          layer1Override: gym.layer1Override,
          candidateOrder: [...nextOrder],
          backendOverride: gym.status?.preferredBackend,
          shuffled: isShuffle
        })
      )
    },
    ZealotProbeCompleted: ($, { probe, candidateOrder, shuffled }) => {
      const gym = asZealotGymState($.model.zealotGym)
      const typedProbe = probe as MobileZealotProbeResult
      const uiDelta = shuffled
        ? computeCandidateShuffleDelta(
            gym.probeResult?.candidates.options,
            typedProbe.candidates.options
          )
        : undefined
      const combinedDelta =
        uiDelta !== undefined
          ? Math.max(uiDelta, typedProbe.candidates.shuffleMaxAbsDelta)
          : typedProbe.candidates.shuffleMaxAbsDelta
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          busy: false,
          busyAction: undefined,
          candidateOrder,
          shuffleCount: shuffled ? gym.shuffleCount + 1 : gym.shuffleCount,
          liveShuffleMaxDelta: combinedDelta,
          probeResult: typedProbe,
          error: undefined
        }
      })
    },
    ZealotSelectRedactPreset: ($, { presetId }) => {
      const gym = asZealotGymState($.model.zealotGym)
      const preset = ZEALOT_REDACT_PRESETS.find((p) => p.id === presetId)
      if (!preset) return $.set($.model)
      if (typeof document !== "undefined") {
        const el = document.getElementById(
          ZEALOT_REDACT_INPUT_ID
        ) as HTMLTextAreaElement | null
        if (el) el.value = preset.sampleInput
      }
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          redactPresetId: preset.id,
          redactInput: preset.sampleInput,
          error: undefined
        }
      })
    },
    ZealotPasteRedactRequested: ($) =>
      $.set($.model).run(ZealotPasteRedactCommand.make()),
    ZealotPastedRedactInput: ($, { content }) => {
      const gym = asZealotGymState($.model.zealotGym)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          redactInput: content,
          error: undefined
        }
      })
    },
    ZealotRunRedactRequested: ($) => {
      const gym = asZealotGymState($.model.zealotGym)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          busy: true,
          busyAction: "redact",
          error: undefined
        }
      }).run(
        ZealotRedactCommand.make({
          fallbackInput: gym.redactInput,
          backendOverride: gym.status?.preferredBackend
        })
      )
    },
    ZealotRedactCompleted: ($, { probe, input }) => {
      const gym = asZealotGymState($.model.zealotGym)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          busy: false,
          busyAction: undefined,
          redactInput: input,
          redactResult: probe as MobileZealotProbeResult,
          error: undefined
        }
      })
    },
    ZealotRunBenchRequested: ($) => {
      const gym = asZealotGymState($.model.zealotGym)
      const startedAtMs = Date.now()
      const ensureLoaded = gym.status?.loaded !== true
      const backend = gym.status?.activeBackend ?? gym.status?.preferredBackend ?? "auto"
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          busy: true,
          busyAction: "bench",
          benchProgress: {
            mode: "bench",
            startedAtMs,
            headline: ensureLoaded ? "Loading weights" : "Preflight probe",
            detail: ensureLoaded
              ? "Mapping 95.4 MiB ZQ8 weights and shaders"
              : "Running live hardware warmup probe",
            progressPct: ensureLoaded ? 8 : 20,
            backend,
            steps: [
              {
                id: "load",
                label: "Load weights",
                status: ensureLoaded ? "running" : "done",
                detail: ensureLoaded ? "Mapping ZQ8 bundle" : "Loaded"
              },
              {
                id: "probe",
                label: "Preflight probe",
                status: ensureLoaded ? "pending" : "running",
                detail: ensureLoaded ? "Queued" : "Testing kernel"
              },
              {
                id: "leak",
                label: "10x Leak drill",
                status: "pending",
                detail: "Queued"
              },
              {
                id: "sweep",
                label: "Sweep & Rung -1",
                status: "pending",
                detail: "128–4096 tok, parity, 64 cases"
              }
            ]
          },
          shareNotice: undefined,
          error: undefined
        }
      }).run(
        ZealotRunBenchCommand.make({
          runLeakDrill: true,
          leakDrillOnly: false,
          ensureLoaded,
          preferredBackend: gym.status?.preferredBackend,
          startedAtMs
        })
      )
    },
    ZealotBenchProgressUpdated: ($, { progress }) => {
      const gym = asZealotGymState($.model.zealotGym)
      if (!gym.busy) return $.set($.model)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          benchProgress: progress as ZealotBenchProgress
        }
      })
    },
    ZealotBenchCompleted: ($, { receipt, status, leakOnly }) => {
      const gym = asZealotGymState($.model.zealotGym)
      const typedReceipt = receipt as MobileZealotBenchReceipt
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          busy: false,
          busyAction: undefined,
          benchProgress: undefined,
          status: status ? (status as MobileZealotStatus) : gym.status,
          benchReceipt: leakOnly ? gym.benchReceipt : typedReceipt,
          leakDrillReceipt: typedReceipt.leakDrill ?? gym.leakDrillReceipt,
          error: undefined
        }
      })
    },
    ZealotRunMaxSpeedRequested: ($) => {
      const gym = asZealotGymState($.model.zealotGym)
      const startedAtMs = Date.now()
      const ensureLoaded = gym.status?.loaded !== true
      const backend = gym.status?.activeBackend ?? gym.status?.preferredBackend ?? "auto"
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          busy: true,
          busyAction: "max_speed",
          benchProgress: {
            mode: "max_speed",
            startedAtMs,
            headline: ensureLoaded ? "Loading weights" : "Warmup probe",
            detail: ensureLoaded
              ? "Mapping ZQ8 weights and shaders"
              : "Running initial warmup probe",
            progressPct: ensureLoaded ? 6 : 12,
            backend,
            completedRuns: 0,
            targetRuns: ZEALOT_MAX_SPEED_MAX_RUNS,
            steps: [
              {
                id: "load",
                label: "Load weights",
                status: ensureLoaded ? "running" : "done",
                detail: ensureLoaded ? "Mapping ZQ8 bundle" : "Loaded"
              },
              {
                id: "warmup",
                label: "Warmup probe",
                status: ensureLoaded ? "pending" : "running",
                detail: ensureLoaded ? "Queued" : "Compiling shader pipeline"
              },
              {
                id: "burst",
                label: "Sustained burst",
                status: "pending",
                detail: `Up to ${ZEALOT_MAX_SPEED_MAX_RUNS} runs`
              }
            ]
          },
          shareNotice: undefined,
          error: undefined
        }
      }).run(
        ZealotRunMaxSpeedCommand.make({
          preferredBackend: gym.status?.preferredBackend,
          ensureLoaded,
          startedAtMs
        })
      )
    },
    ZealotMaxSpeedCompleted: ($, { receipt, status }) => {
      const gym = asZealotGymState($.model.zealotGym)
      const typedReceipt = receipt as MobileZealotMaxSpeedReceipt
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          busy: false,
          busyAction: undefined,
          benchProgress: undefined,
          status: status ? (status as MobileZealotStatus) : gym.status,
          maxSpeedReceipt: typedReceipt,
          error: undefined
        }
      })
    },
    ZeratulSelectMode: ($, { mode }) => {
      const gym = asZealotGymState($.model.zealotGym)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          zeratulMode: mode as ZeratulTabMode,
          error: undefined
        }
      })
    },
    ZeratulSelectPack: ($, { packId }) => {
      const gym = asZealotGymState($.model.zealotGym)
      const pack = findZeratulCodebasePack(packId)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          zeratulPackId: pack.id,
          error: undefined
        }
      })
    },
    ZeratulRunBurstRequested: ($) => {
      const gym = asZealotGymState($.model.zealotGym)
      const hosts = $.model.hosts as ReadonlyArray<PairedHostSummary>
      const connectedHosts = hosts.filter(
        (h) => h.reachability !== "offline" && h.reachability !== "auth_expired"
      )
      const selectedHost =
        connectedHosts.find((h) => h.hostId === gym.zeratulHostId) ??
        connectedHosts.find((h) => h.hostId === $.model.activeHostId) ??
        connectedHosts[0]
      const pack = findZeratulCodebasePack(gym.zeratulPackId, selectedHost?.displayName)
      const startedAtMs = Date.now()
      const tryAutoLoad =
        gym.status?.sha256Verified === true && gym.status?.loaded !== true
      const backend =
        gym.status?.activeBackend ?? gym.status?.preferredBackend ?? "auto"
      const initialSource: ZeratulExecutionSource = isNativeMobileShell()
        ? "on_device_96m"
        : "local_sim"
      const initialRun: ZeratulBurstRun = {
        packId: pack.id,
        packTitle: pack.title,
        packGoal: pack.goal,
        hostId: selectedHost?.hostId,
        hostName: selectedHost?.displayName,
        status: "running",
        startedAtMs,
        elapsedWallMs: 0,
        totalKernelMs: 0,
        backend,
        executionSource: initialSource,
        simulated: initialSource === "local_sim",
        completedFiles: 0,
        totalFiles: pack.files.length > 0 ? pack.files.length : 10,
        activeFilePath: pack.files[0]?.path,
        activeCartridgeIndex: 0,
        decisionsPerSec: 0,
        linesPerSec: 0,
        fileDecisions: [],
        guardsApplied: false,
        showMicroContext: false
      }
      const activeSessionForHost =
        selectedHost && $.model.activeHostId === selectedHost.hostId
          ? $.model.activeSessionId
          : undefined
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          busy: true,
          busyAction: "zeratul_burst",
          zeratulRun: initialRun,
          error: undefined
        }
      }).run(
        ZeratulRunBurstCommand.make({
          packId: pack.id,
          hostId: selectedHost?.hostId,
          hostName: selectedHost?.displayName,
          activeSessionId: activeSessionForHost,
          modelId: gym.zeratulModelId ?? $.model.activeModel,
          preferredBackend: gym.status?.preferredBackend,
          tryAutoLoad,
          startedAtMs
        })
      )
    },
    ZeratulBurstProgressUpdated: ($, { run }) => {
      const gym = asZealotGymState($.model.zealotGym)
      if (!gym.busy || gym.busyAction !== "zeratul_burst") {
        return $.set($.model)
      }
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          zeratulRun: run as ZeratulBurstRun
        }
      })
    },
    ZeratulBurstCompleted: ($, { run, status }) => {
      const gym = asZealotGymState($.model.zealotGym)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          busy: false,
          busyAction: undefined,
          status: status ? (status as MobileZealotStatus) : gym.status,
          zeratulRun: run as ZeratulBurstRun,
          error: undefined
        }
      })
    },
    ZeratulApplyGuardsRequested: ($) => {
      const gym = asZealotGymState($.model.zealotGym)
      if (!gym.zeratulRun) return $.set($.model)
      const nextApplied = !gym.zeratulRun.guardsApplied
      triggerMobileHaptic("light")
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          zeratulRun: {
            ...gym.zeratulRun,
            guardsApplied: nextApplied,
            showMicroContext: nextApplied ? true : gym.zeratulRun.showMicroContext
          }
        }
      })
    },
    ZeratulToggleMicroContextRequested: ($) => {
      const gym = asZealotGymState($.model.zealotGym)
      if (!gym.zeratulRun) return $.set($.model)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          zeratulRun: {
            ...gym.zeratulRun,
            showMicroContext: !gym.zeratulRun.showMicroContext
          }
        }
      })
    },
    ZeratulToggleFileRequested: ($, { fileId }) => {
      const gym = asZealotGymState($.model.zealotGym)
      if (!gym.zeratulRun) return $.set($.model)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          zeratulRun: {
            ...gym.zeratulRun,
            expandedFileId:
              gym.zeratulRun.expandedFileId === fileId ? undefined : fileId
          }
        }
      })
    },
    ZeratulSelectIssuePreset: ($, { presetId }) => {
      const gym = asZealotGymState($.model.zealotGym)
      const preset = findZeratulIssuePreset(presetId)
      if (typeof document !== "undefined") {
        const el = document.getElementById(ZERATUL_ISSUE_INPUT_ID) as HTMLTextAreaElement | null
        if (el) el.value = preset.prompt
      }
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          zeratulIssuePresetId: preset.id,
          zeratulIssuePrompt: preset.prompt,
          error: undefined
        }
      })
    },
    ZeratulSelectHost: ($, { hostId }) => {
      const gym = asZealotGymState($.model.zealotGym)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          zeratulHostId: hostId,
          error: undefined
        }
      })
    },
    ZeratulSelectModel: ($, { modelId }) => {
      const gym = asZealotGymState($.model.zealotGym)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          zeratulModelId: modelId,
          error: undefined
        }
      })
    },
    ZeratulDemoRunRequested: ($) => {
      const gym = asZealotGymState($.model.zealotGym)
      const hosts = $.model.hosts as ReadonlyArray<PairedHostSummary>
      const connectedHosts = hosts.filter(
        (h) => h.reachability !== "offline" && h.reachability !== "auth_expired"
      )
      const selectedHost =
        connectedHosts.find((h) => h.hostId === gym.zeratulHostId) ??
        connectedHosts.find((h) => h.hostId === $.model.activeHostId) ??
        connectedHosts[0]

      const liveSessionModels = ($.model.liveSessions as ReadonlyArray<LiveSessionRowView>)
        .map((s) => s.model)
        .filter((m) => typeof m === "string" && m.trim().length > 0)
      const mergedAvailable = [...new Set([...$.model.availableModels, ...liveSessionModels])]
      const modelOptions = buildMobileModelOptions(
        mergedAvailable,
        gym.zeratulModelId || $.model.activeModel || DEFAULT_MOBILE_MODEL_ID
      )
      const grouped = classifyTargetModels(modelOptions)
      const chosenOption =
        modelOptions.find((m) => m.id === gym.zeratulModelId) ??
        grouped.localModels[0] ??
        modelOptions.find((m) => m.id === $.model.activeModel) ??
        modelOptions[0]
      const modelId = chosenOption?.id ?? DEFAULT_MOBILE_MODEL_ID
      const modelLabel = chosenOption?.name ?? modelId

      const preset = findZeratulIssuePreset(gym.zeratulIssuePresetId)
      let prompt = gym.zeratulIssuePrompt || preset.prompt
      if (typeof document !== "undefined") {
        const el = document.getElementById(ZERATUL_ISSUE_INPUT_ID) as HTMLTextAreaElement | null
        if (el && el.value.trim().length > 0) {
          prompt = el.value.trim()
        }
      }

      const tryAutoLoad =
        gym.status?.sha256Verified === true && gym.status?.loaded !== true
      const backend =
        gym.status?.activeBackend ?? gym.status?.preferredBackend ?? "auto"
      const initialDemo: ZeratulDemoRun = {
        mode: selectedHost ? "live" : "offline",
        prompt,
        hostId: selectedHost?.hostId,
        hostName: selectedHost?.displayName,
        modelId,
        modelLabel,
        stage: "scanning",
        status: "running",
        executionSource: "on_device_lexical",
        backend,
        scannedCount: 0,
        totalScanFiles: selectedHost ? 12 : ZERATUL_OFFLINE_SAMPLE_FILES.length,
        totalRepoFiles: selectedHost ? 0 : ZERATUL_OFFLINE_SAMPLE_FILES.length,
        activeScanPath: selectedHost ? "Connecting to host workspace…" : ZERATUL_OFFLINE_SAMPLE_FILES[0]?.path,
        s1LatencyMs: 0,
        rawTokens: 0,
        handoffTokens: 0,
        reductionPct: 0,
        scrubbedSpansTotal: 0,
        blockedFilesTotal: 0,
        rankedFiles: [],
        handoffBrief: "",
        showHandoffBrief: false,
        showDiff: true,
        toolCallCount: 0,
        assistantReply: "",
        diffHunks: []
      }
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          zeratulIssuePrompt: prompt,
          zeratulHostId: selectedHost?.hostId,
          zeratulModelId: modelId,
          busy: true,
          busyAction: "zeratul_demo",
          zeratulDemoRun: initialDemo,
          error: undefined
        }
      }).run(
        ZeratulRunDemoCommand.make({
          fallbackPrompt: prompt,
          hostId: selectedHost?.hostId,
          hostName: selectedHost?.displayName,
          modelId,
          modelLabel,
          preferredBackend: gym.status?.preferredBackend,
          tryAutoLoad
        })
      )
    },
    ZeratulDemoProgressUpdated: ($, { run }) => {
      const gym = asZealotGymState($.model.zealotGym)
      if (!gym.busy || gym.busyAction !== "zeratul_demo") {
        return $.set($.model)
      }
      const nextRun = run as ZeratulDemoRun
      const prevRun = gym.zeratulDemoRun
      const preservedRun: ZeratulDemoRun =
        prevRun && prevRun.prompt === nextRun.prompt
          ? {
              ...nextRun,
              showHandoffBrief: prevRun.showHandoffBrief,
              showDiff: prevRun.showDiff
            }
          : nextRun
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          zeratulDemoRun: preservedRun
        }
      })
    },
    ZeratulDemoCompleted: ($, { run, status }) => {
      const gym = asZealotGymState($.model.zealotGym)
      const nextRun = run as ZeratulDemoRun
      const prevRun = gym.zeratulDemoRun
      const preservedRun: ZeratulDemoRun =
        prevRun && prevRun.prompt === nextRun.prompt
          ? {
              ...nextRun,
              showHandoffBrief: prevRun.showHandoffBrief,
              showDiff: prevRun.showDiff
            }
          : nextRun
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          busy: false,
          busyAction: undefined,
          status: status ? (status as MobileZealotStatus) : gym.status,
          zeratulDemoRun: preservedRun,
          error: undefined
        }
      })
    },
    ZeratulDemoToggleBriefRequested: ($) => {
      const gym = asZealotGymState($.model.zealotGym)
      if (!gym.zeratulDemoRun) return $.set($.model)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          zeratulDemoRun: {
            ...gym.zeratulDemoRun,
            showHandoffBrief: !gym.zeratulDemoRun.showHandoffBrief
          }
        }
      })
    },
    ZeratulDemoToggleDiffRequested: ($) => {
      const gym = asZealotGymState($.model.zealotGym)
      if (!gym.zeratulDemoRun) return $.set($.model)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          zeratulDemoRun: {
            ...gym.zeratulDemoRun,
            showDiff: !gym.zeratulDemoRun.showDiff
          }
        }
      })
    },
    ZealotExportReceiptRequested: ($) => {
      const gym = asZealotGymState($.model.zealotGym)
      const exportPayload = gym.benchReceipt
        ? gym.maxSpeedReceipt
          ? { ...gym.benchReceipt, maxSpeed: gym.maxSpeedReceipt }
          : gym.benchReceipt
        : gym.maxSpeedReceipt
      if (!exportPayload) return $.set($.model)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          busy: true,
          busyAction: "share",
          error: undefined
        }
      }).run(
        ZealotExportReceiptCommand.make({
          jsonPayload: JSON.stringify(exportPayload, null, 2)
        })
      )
    },
    ZealotReceiptExported: ($, { shared }) => {
      const gym = asZealotGymState($.model.zealotGym)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          busy: false,
          busyAction: undefined,
          shareNotice: shared ? "Shared JSON" : "Saved JSON",
          error: undefined
        }
      })
    },
    ZealotOperationFailed: ($, { message }) => {
      const gym = asZealotGymState($.model.zealotGym)
      return $.set({
        ...$.model,
        zealotGym: {
          ...gym,
          busy: false,
          busyAction: undefined,
          benchProgress: undefined,
          zeratulRun:
            gym.zeratulRun?.status === "running"
              ? { ...gym.zeratulRun, status: "error" }
              : gym.zeratulRun,
          zeratulDemoRun:
            gym.zeratulDemoRun?.status === "running"
              ? { ...gym.zeratulDemoRun, status: "error", errorMessage: message }
              : gym.zeratulDemoRun,
          error: message
        }
      })
    },
    OpenCoalesceOnboardingRequested: ($) =>
      $.set({
        ...$.model,
        coalesceOnboardingOpen: true,
        coalesceOnboarding: coerceMobileOnboardingState($.model.coalesceOnboarding)
      }),
    CloseCoalesceOnboardingRequested: ($) =>
      $.set({ ...$.model, coalesceOnboardingOpen: false }),
    OnboardingSelectedPath: ($, { path }) => {
      const prev = coerceMobileOnboardingState($.model.coalesceOnboarding)
      return $.set({
        ...$.model,
        coalesceOnboarding: { ...prev, selectedPath: path as MobileOnboardingPath }
      })
    },
    OnboardingSelectedTheme: ($, { theme }) => {
      const prev = coerceMobileOnboardingState($.model.coalesceOnboarding)
      return $.set({
        ...$.model,
        colorTheme: theme,
        coalesceOnboarding: { ...prev, colorTheme: theme }
      })
    },
    OnboardingToggledCellular: ($, { allow }) => {
      const prev = coerceMobileOnboardingState($.model.coalesceOnboarding)
      return $.set({
        ...$.model,
        coalesceOnboarding: { ...prev, allowCellularOverride: allow }
      })
    },
    OnboardingToggledAdvanced: ($, { open }) => {
      const prev = coerceMobileOnboardingState($.model.coalesceOnboarding)
      return $.set({
        ...$.model,
        coalesceOnboarding: { ...prev, advancedOpen: open }
      })
    },
    RemoteQuickstartRequested: ($, { hostId, hostName }) =>
      $.run(RemoteHostQuickstartCommand.make({ hostId, hostName, op: "start" })),
    RemoteQuickstartJobActionRequested: ($, { hostId, hostName, jobId, action }) =>
      $.run(RemoteHostQuickstartCommand.make({ hostId, hostName, op: action, jobId })),
    RemoteQuickstartEjectRequested: ($, { hostId, hostName }) =>
      $.run(RemoteHostQuickstartCommand.make({ hostId, hostName, op: "eject" })),
    RemoteQuickstartSynced: ($, { view }) => {
      const prev = coerceMobileOnboardingState($.model.coalesceOnboarding)
      return $.set({
        ...$.model,
        coalesceOnboarding: {
          ...prev,
          remoteQuickstart: view as typeof prev.remoteQuickstart
        }
      })
    },
    OperationFailed: ($, { message, restoredDraft }) =>
      $.set({
        ...$.model,
        loadingInbox: false,
        newThreadLoading: false,
        newThreadCreating: false,
        fsLoading: false,
        gitLoading: false,
        ptyRunning: false,
        pairingBusy: false,
        lanScanning: false,
        openingPreviewPort: undefined,
        cloudAuthBusy: false,
        continuingInCloud: false,
        sendingPrompt: false,
        pendingUserPrompt: undefined,
        continuingCatalog: false,
        settlingApprovalId: undefined,
        clientMcpBusy: false,
        clientMcpPrompt: clientMcpCoordinator.getActivePrompt(),
        otaChecking: false,
        otaApplying: false,
        ...(restoredDraft !== undefined ? { composerDraft: restoredDraft } : {}),
        errorNotice: message
      })
  },
  view: (h, model) => {
    const uiMode: MobileUiMode = model.uiMode ?? DEFAULT_MOBILE_UI_MODE
    const onboardingState = coerceMobileOnboardingState(model.coalesceOnboarding)
    const activeColorTheme: UiColorThemeId =
      model.colorTheme ?? onboardingState.colorTheme ?? "psionic"
    const isZeratulMode = uiMode === "zeratul"
    const hosts = model.hosts as ReadonlyArray<PairedHostSummary>
    const liveSessions = model.liveSessions as ReadonlyArray<LiveSessionRowView>
    const catalogSessions = model.catalogSessions as ReadonlyArray<CatalogSessionRowView>
    const mirroredSessions = model.mirroredSessions as ReadonlyArray<DecryptedMirroredSessionView>
    const cloudSandboxSessions =
      model.cloudSandboxSessions as ReadonlyArray<CloudSandboxSessionInput>
    const cloudAccount: CloudAccountSummaryView =
      (model.cloudAccount as CloudAccountSummaryView | undefined) ?? {
        loggedIn: false,
        origin: "https://openagents.com",
        usdCreditsFormatted: "$0.00",
        balanceUsdMicros: 0,
        e2eeVaultUnlocked: false
      }
    const transcriptItems = model.transcriptItems as ReadonlyArray<TranscriptItemView>
    const activeApprovals = model.activeApprovals as ReadonlyArray<LiveApprovalView>
    const pendingPreview = model.pendingPairPreview as PendingPairPreview | undefined
    const doctor = model.doctorReport as HostDoctorReport | undefined
    const otaStatus = model.otaStatus as MobileOtaStatus | undefined
    const otaHasStagedUpdate =
      otaStatus !== undefined && otaStatus.stagedGeneration > otaStatus.activeGeneration
    const otaDisplayGen = otaStatus
      ? Math.max(otaStatus.activeGeneration, otaStatus.embeddedGeneration, 1)
      : 1

    const renderOtaUpdatePill = () =>
      otaHasStagedUpdate && otaStatus && model.otaAutoUpdateDev !== true
        ? h.button
            .key("ota-update-pill")
            .class("pm-ota-pill")
            .attrs({
              type: "button",
              ...(model.otaApplying === true ? { disabled: "" } : {}),
              "data-testid": "ota-update-pill"
            })
            .on("click", () => MobileMsg.OtaApplyRequested())
            .children(
              h.span.class("pm-ota-pill-main").children(
                RingGlyph(h, {
                  state: model.otaApplying === true ? "working" : "semantic",
                  tone: "ok",
                  size: 10,
                  decorative: true
                }),
                h.span(`Update ready (gen ${otaStatus.stagedGeneration})`)
              ),
              h.span
                .class("pm-ota-pill-action")
                .children(model.otaApplying === true ? "Reloading…" : "· Reload")
            )
        : null
    const zealotGym = asZealotGymState(model.zealotGym)

    const anyHostConnected = hosts.some((host) => host.reachability === "connected")
    const headerWorking =
      model.loadingInbox ||
      model.pairingBusy ||
      model.cloudAuthBusy ||
      model.continuingInCloud ||
      model.sendingPrompt ||
      model.newThreadCreating ||
      zealotGym.busy
    const hasClientMcpModal = model.clientMcpPrompt !== undefined
    const showVoiceModal = !hasClientMcpModal && model.voiceSheetOpen
    const showNewThreadModal = !hasClientMcpModal && !showVoiceModal && model.newThreadDrawerOpen
    const showThreadControlsModal =
      !hasClientMcpModal && !showVoiceModal && !showNewThreadModal && model.threadControlsOpen
    const showAttachModal =
      !hasClientMcpModal &&
      !showVoiceModal &&
      !showNewThreadModal &&
      !showThreadControlsModal &&
      model.attachSourceDrawerOpen
    const showDiffModal =
      !hasClientMcpModal &&
      !showVoiceModal &&
      !showNewThreadModal &&
      !showThreadControlsModal &&
      !showAttachModal &&
      model.diffDrawerOpen
    const showTerminalVtModal =
      !hasClientMcpModal &&
      !showVoiceModal &&
      !showNewThreadModal &&
      !showThreadControlsModal &&
      !showAttachModal &&
      !showDiffModal &&
      (model.terminalVtOpen ?? false)
    const showSubagentModal =
      !hasClientMcpModal &&
      !showVoiceModal &&
      !showNewThreadModal &&
      !showThreadControlsModal &&
      !showAttachModal &&
      !showDiffModal &&
      !showTerminalVtModal &&
      (model.subagentDrawerOpen ?? false)
    const showOnePickerModal =
      !hasClientMcpModal &&
      !showVoiceModal &&
      !showNewThreadModal &&
      !showThreadControlsModal &&
      !showAttachModal &&
      !showDiffModal &&
      !showTerminalVtModal &&
      !showSubagentModal &&
      (model.onePickerOpen ?? false)
    const showContextModal =
      !hasClientMcpModal &&
      !showVoiceModal &&
      !showNewThreadModal &&
      !showThreadControlsModal &&
      !showAttachModal &&
      !showDiffModal &&
      !showTerminalVtModal &&
      !showSubagentModal &&
      !showOnePickerModal &&
      (model.contextDrawerOpen ?? false)
    const showCatchUpModal =
      !hasClientMcpModal &&
      !showVoiceModal &&
      !showNewThreadModal &&
      !showThreadControlsModal &&
      !showAttachModal &&
      !showDiffModal &&
      !showTerminalVtModal &&
      !showSubagentModal &&
      !showOnePickerModal &&
      !showContextModal &&
      (model.catchUpOpen ?? false)
    const showThreadActionsModal =
      !hasClientMcpModal &&
      !showVoiceModal &&
      !showNewThreadModal &&
      !showThreadControlsModal &&
      !showAttachModal &&
      !showDiffModal &&
      !showTerminalVtModal &&
      !showSubagentModal &&
      !showOnePickerModal &&
      !showContextModal &&
      !showCatchUpModal &&
      (model.threadActionsOpen ?? false)
    const anyModalOpen =
      hasClientMcpModal ||
      showVoiceModal ||
      showNewThreadModal ||
      showThreadControlsModal ||
      showAttachModal ||
      showDiffModal ||
      showTerminalVtModal ||
      showSubagentModal ||
      showOnePickerModal ||
      showContextModal ||
      showCatchUpModal ||
      showThreadActionsModal ||
      model.modelPickerOpen
    const threadContextEstimate = estimateThreadContextUsage(transcriptItems, model.activeModel)
    const voiceStateSnapshot =
      (model.voiceState as MobileVoiceDuplexState | undefined) ?? voiceController.getSnapshot()
    const voiceElapsedLabel =
      voiceStateSnapshot.active && voiceStateSnapshot.startedAtMs
        ? (() => {
            const secs = Math.max(0, Math.floor((Date.now() - voiceStateSnapshot.startedAtMs!) / 1_000))
            const mm = String(Math.floor(secs / 60)).padStart(2, "0")
            const ss = String(secs % 60).padStart(2, "0")
            return `${mm}:${ss}`
          })()
        : undefined
    const draftAttachments = model.draftAttachments as ReadonlyArray<MobilePickedAttachment>
    const autocompleteItems = model.autocompleteItems as ReadonlyArray<ComposerAutocompleteItem>
    const modelOptions = buildMobileModelOptions(
      model.availableModels,
      model.newThreadDrawerOpen ? model.newThreadModel : model.activeModel
    )

    const filteredLive =
      model.selectedHostFilter === "all"
        ? liveSessions
        : liveSessions.filter((s) => s.hostId === model.selectedHostFilter)
    const filteredMirrored =
      model.selectedHostFilter === "all"
        ? mirroredSessions
        : mirroredSessions.filter((s) => s.originHostId === model.selectedHostFilter)
    const filteredCatalog =
      model.selectedHostFilter === "all"
        ? catalogSessions
        : catalogSessions.filter((s) => s.hostId === model.selectedHostFilter)

    const mergedHybridRows = mergeHybridWorkspaceInbox({
      pairedHosts: hosts,
      liveSessions: filteredLive,
      mirroredSessions: filteredMirrored,
      cloudSandboxSessions: model.selectedHostFilter === "all" ? cloudSandboxSessions : []
    })

    const queuedOutboxItems =
      model.activeSelectionKind === "live" && model.activeHostId && model.activeSessionId
        ? outboxQueue.listForSession(model.activeHostId, model.activeSessionId)
        : []

    const renderActionButton = (opts: {
      readonly primary?: boolean | undefined
      readonly key?: string | undefined
      readonly size?: "xs" | "sm" | "md" | undefined
      readonly block?: boolean | undefined
      readonly loading?: boolean | undefined
      readonly selected?: boolean | undefined
      readonly disabled?: boolean | undefined
      readonly onClick?: MobileMsg | undefined
      readonly ariaLabel?: string | undefined
      readonly testId?: string | undefined
      readonly className?: string | undefined
      readonly label: string
    }) =>
      opts.primary
        ? ArcadeArwesButton(h, {
            key: opts.key,
            size: opts.size === "xs" || opts.size === "sm" ? "sm" : opts.size,
            block: opts.block,
            loading: opts.loading,
            disabled: opts.disabled,
            onClick: opts.onClick,
            ariaLabel: opts.ariaLabel,
            className: opts.className,
            testId: opts.testId,
            internalSquareSize: opts.size === "sm" || opts.size === "xs" ? 8 : 10,
            attrs: {
              "data-variant": "solid",
              ...(opts.disabled ? { "aria-disabled": "true" } : {})
            },
            label: opts.label
          })
        : ArcadeButton(h, {
            key: opts.key,
            preset: "hud",
            size: opts.size,
            block: opts.block,
            loading: opts.loading,
            selected: opts.selected,
            disabled: opts.disabled,
            onClick: opts.onClick,
            ariaLabel: opts.ariaLabel,
            className: opts.className,
            testId: opts.testId,
            attrs: {
              "data-variant": "ghost",
              ...(opts.disabled ? { "aria-disabled": "true" } : {})
            },
            text: opts.label
          })

    const renderHudSection = (
      heading: string,
      listNode: ReturnType<typeof RowList<MobileMsg>>
    ) =>
      h.div.class("pm-hud-section").children(
        h.h2.class("pm-section-heading").children(heading),
        h.div.class("pm-hud-bay").children(
          SciFiFrame(h, { variant: "corners", strokeWidth: 1, cornerLength: 10 }),
          listNode
        )
      )

    const hostResources = model.hostResources as HostResourcesView | undefined
    const hostScheduledTasks =
      (model.hostScheduledTasks as ReadonlyArray<ScheduledTaskItemView> | undefined) ?? []
    const inboxSearchQuery = model.inboxSearchQuery ?? ""
    const inboxShowArchived = model.inboxShowArchived ?? false
    const selectedArchivedIds = new Set(model.selectedArchivedIds ?? [])
    const undoTriage = model.undoTriage as UndoTriageState | undefined
    const triageOverrides = model.triageOverrides ?? {}
    const snoozeUntilOverrides = model.snoozeUntilOverrides ?? {}
    const settledAtOverrides = model.settledAtOverrides ?? {}
    const visitedSessionAtMs = model.visitedSessionAtMs ?? {}
    const shelfCollapseOverrides = model.shelfCollapseOverrides ?? {}
    const settledVisibleCount = model.settledVisibleCount ?? SETTLED_INITIAL_PAGE_SIZE
    const inboxSearchHits =
      (model.inboxSearchHits as ReadonlyArray<InboxSearchHit> | undefined) ?? []

    const liveByStableKey = new Map<string, LiveSessionRowView>()
    for (const s of filteredLive) {
      liveByStableKey.set(rowStableKey({ hostId: s.hostId, sessionId: s.sessionId }), s)
    }
    const mirrorByStableKey = new Map<string, DecryptedMirroredSessionView>()
    for (const m of filteredMirrored) {
      mirrorByStableKey.set(
        rowStableKey({ hostId: m.originHostId, sessionId: m.originSessionId }),
        m
      )
    }

    const inboxNowMs = Date.now()

    type MobileInboxRow = InboxRowTelemetry & {
      readonly sourceKind: "paired_host" | "cloud_mirror" | "cloud_sandbox" | "external_catalog"
      readonly originHostId: string
      readonly originSessionId: string
    }

    const settledCatalogCutoffMs = inboxNowMs - 24 * 60 * 60 * 1_000
    const promotedCatalogIds = new Set<string>()
    const promotedExternalRows: Array<MobileInboxRow> = []
    for (const c of filteredCatalog) {
      const isObservedActive = c.controlMode === "observed_active"
      const isRecentSettled =
        !isObservedActive && c.updatedAtMs > 0 && c.updatedAtMs >= settledCatalogCutoffMs
      if (!isObservedActive && !isRecentSettled) continue
      const stableKey = rowStableKey({ hostId: c.hostId, sessionId: c.catalogId })
      promotedCatalogIds.add(`${c.hostId}:${c.catalogId}`)
      const rawOverride = triageOverrides[stableKey]
      const override: InboxTriageState | undefined =
        rawOverride === "active" ||
        rawOverride === "snoozed" ||
        rawOverride === "settled" ||
        rawOverride === "archived"
          ? rawOverride
          : undefined
      promotedExternalRows.push({
        hostId: c.hostId,
        hostName: c.hostName,
        sessionId: c.catalogId,
        title: c.title,
        status: isObservedActive ? "running" : "idle",
        model: c.model,
        cwd: c.cwd,
        updatedAt: c.updatedAt,
        updatedAtMs: c.updatedAtMs > 0 ? c.updatedAtMs : undefined,
        turns: c.turnCount,
        latestSeq: c.messageCount,
        pendingApprovals: [],
        harness: c.harness,
        sourceKind: "external_catalog",
        originHostId: c.hostId,
        originSessionId: c.catalogId,
        runStartedAtMs: isObservedActive && c.updatedAtMs > 0 ? c.updatedAtMs : undefined,
        lastVisitedAtMs: visitedSessionAtMs[stableKey],
        settledAtMs: settledAtOverrides[stableKey] ?? (isRecentSettled ? c.updatedAtMs : undefined),
        triageState: override ?? (isObservedActive ? "active" : "settled"),
        snoozedUntilMs: snoozeUntilOverrides[stableKey]
      })
    }

    const hybridInboxRows: ReadonlyArray<MobileInboxRow> = mergedHybridRows.map((row) => {
      const hostId = row.hostId ?? row.originHostId ?? "cloud"
      const stableKey = rowStableKey({ hostId, sessionId: row.sessionId })
      const liveMeta = liveByStableKey.get(stableKey)
      const mirrorMeta = mirrorByStableKey.get(stableKey)
      const rawOverride = triageOverrides[stableKey]
      const override: InboxTriageState | undefined =
        rawOverride === "active" ||
        rawOverride === "snoozed" ||
        rawOverride === "settled" ||
        rawOverride === "archived"
          ? rawOverride
          : undefined as InboxTriageState | undefined
      const effectiveStatus: InboxRowTelemetry["status"] =
        row.sourceKind === "cloud_mirror"
          ? "idle"
          : row.status === "waiting_approval"
            ? "waiting_approval"
            : row.status === "running"
              ? "running"
              : row.status === "error"
                ? "error"
                : row.status === "stopped"
                  ? "stopped"
                  : "idle"
      const pendingApprovals: ReadonlyArray<InboxApprovalSummary> =
        liveMeta?.pendingApprovals.map((a) => ({
          approvalId: a.approvalID,
          summary: a.summary,
          toolName: a.toolName,
          kind: a.kind
        })) ?? []
      return {
        hostId,
        hostName: row.hostName,
        sessionId: row.sessionId,
        title: row.title,
        status: effectiveStatus,
        model: row.model,
        cwd: row.cwd,
        updatedAt: row.updatedAt,
        updatedAtMs: row.updatedAtMs > 0 ? row.updatedAtMs : undefined,
        createdAt: liveMeta?.createdAt,
        turns: row.turns,
        latestSeq: row.latestSeq,
        pendingApprovals,
        gitBranch: liveMeta?.gitBranch ?? mirrorMeta?.gitBranch,
        isWorktree: liveMeta?.isWorktree,
        harness: liveMeta?.harness ?? mirrorMeta?.harness,
        sourceKind: row.sourceKind,
        originHostId: row.originHostId,
        originSessionId: row.originSessionId,
        diffAdditions: liveMeta?.diffAdditions,
        diffDeletions: liveMeta?.diffDeletions,
        runStartedAtMs:
          liveMeta?.runStartedAtMs ??
          (effectiveStatus === "running" && row.updatedAtMs > 0 ? row.updatedAtMs : undefined),
        lastVisitedAtMs: visitedSessionAtMs[stableKey],
        settledAtMs: settledAtOverrides[stableKey],
        triageState: override ?? liveMeta?.triageState,
        snoozedUntilMs: snoozeUntilOverrides[stableKey] ?? liveMeta?.snoozedUntilMs
      }
    })

    const inboxRowsTelemetry: ReadonlyArray<MobileInboxRow> = [
      ...hybridInboxRows,
      ...promotedExternalRows
    ]

    const remainingCatalog = filteredCatalog.filter(
      (c) => !promotedCatalogIds.has(`${c.hostId}:${c.catalogId}`)
    )

    const activeInboxFilter: InboxHarnessFilter = model.selectedInboxFilter ?? "all"
    const harnessFilteredInboxRows = inboxShowArchived
      ? inboxRowsTelemetry
      : filterInboxRowsByHarness(inboxRowsTelemetry, activeInboxFilter, inboxNowMs)
    const harnessFilteredCatalog = inboxShowArchived
      ? remainingCatalog
      : filterLocalHarnessesByHarness(remainingCatalog, activeInboxFilter)

    const filteredInboxRows = filterInboxRowsByQuery(harnessFilteredInboxRows, inboxSearchQuery)
    const filteredCatalogMatches =
      inboxSearchQuery.trim().length > 0
        ? harnessFilteredCatalog.filter((c) => {
            const q = inboxSearchQuery.trim().toLowerCase()
            return (
              c.title.toLowerCase().includes(q) ||
              c.harness.toLowerCase().includes(q) ||
              c.cwd.toLowerCase().includes(q)
            )
          })
        : harnessFilteredCatalog

    const inboxShelves = partitionInboxShelves(filteredInboxRows, filteredCatalogMatches, {
      showArchived: inboxShowArchived,
      nowMs: inboxNowMs,
      shiftGuard: inboxShiftGuard
    })
    const archivedRows = inboxRowsTelemetry.filter((r) => r.triageState === "archived")
    const catchUpDismissedSet = new Set(model.catchUpDismissedKeys ?? [])
    const catchUpQueue = buildCatchUpQueue(inboxRowsTelemetry, catchUpDismissedSet)
    const hasNeedsInput = inboxShelves.some((s) => s.id === "needs_input" && s.rows.length > 0)
    const hasHistoryRows = inboxShelves.some(
      (s) => (s.id === "snoozed" || s.id === "settled") && s.rows.length > 0
    )

    const resolveInboxRowSelect = (row: MobileInboxRow): MobileMsg =>
      row.sourceKind === "external_catalog"
        ? MobileMsg.OpenCatalogSession({
            hostId: row.hostId,
            catalogId: row.originSessionId
          })
        : row.sourceKind === "cloud_mirror"
        ? MobileMsg.OpenMirroredSession({
            originHostId: row.originHostId,
            originSessionId: row.originSessionId
          })
        : row.sourceKind === "cloud_sandbox"
          ? MobileMsg.OpenCloudSandbox({
              conversationId: row.sessionId,
              title: row.title,
              cwd: row.cwd || "cloud-sandbox",
              model: row.model || DEFAULT_CLOUD_MODEL,
              seedItems: undefined
            })
          : MobileMsg.OpenLiveSession({
              hostId: row.hostId,
              sessionId: row.sessionId
            })

    const resolveInboxRowTestId = (row: MobileInboxRow, shelfId: string): string => {
      if (shelfId === "needs_input") {
        return `open-attn-${row.sessionId}`
      }
      if (row.sourceKind === "external_catalog") {
        return `open-catalog-${row.originSessionId || row.sessionId}`
      }
      if (row.sourceKind === "cloud_mirror") {
        return `open-mirrored-${row.originSessionId || row.sessionId}`
      }
      if (row.sourceKind === "cloud_sandbox") {
        return `open-cloud-${row.sessionId}`
      }
      return `open-live-${row.sessionId}`
    }

    const renderInbox = () =>
      h.section
        .class("pm-pane")
        .attrs({ "data-testid": "inbox-pane" })
        .on("pointerdown", () => {
          inboxShiftGuard.beginInteraction(Date.now())
          return undefined
        })
        .on("pointerup", () => {
          inboxShiftGuard.endInteraction(Date.now())
          return undefined
        })
        .on("pointercancel", () => {
          inboxShiftGuard.endInteraction(Date.now())
          return undefined
        })
        .children(
          hostResources && (hostResources.level === "WARN" || hostResources.level === "CRITICAL")
            ? renderHostPressureWarningPill(h, {
                level: hostResources.level,
                footprintBytes: hostResources.footprintBytes,
                onOpenHostInspector: MobileMsg.SelectTab({ tab: "hosts" })
              })
            : null,
          hosts.length > 0 || cloudAccount.loggedIn
            ? renderInboxSearchBar(h, {
                query: inboxSearchQuery,
                searching: false,
                showArchived: inboxShowArchived,
                showArchivedButton: inboxShowArchived,
                onInput: (query) => MobileMsg.InboxSearchChanged({ query }),
                onClear: MobileMsg.ClearInboxSearch(),
                onToggleArchived: MobileMsg.ToggleInboxShowArchived()
              })
            : null,
          (hosts.length > 0 || cloudAccount.loggedIn) && !inboxShowArchived
            ? renderInboxHarnessFilterStrip(h, {
                activeFilter: activeInboxFilter,
                onSelectFilter: (filter) => MobileMsg.SelectInboxFilter({ filter }),
                trailingChips: [
                  ...(catchUpQueue.length >= 2
                    ? [
                        h.button
                          .key("inbox-catchup-pill")
                          .class("pm-inbox-filter-chip pm-inbox-catchup-pill")
                          .attrs({
                            type: "button",
                            "data-testid": "inbox-catchup-btn"
                          })
                          .on("click", MobileMsg.OpenCatchUpRequested())
                          .children(`Catch Up · ${catchUpQueue.length}`)
                      ]
                    : []),
                  ...(hosts.length > 1
                    ? [
                        h.button
                          .key("filter-host-all")
                          .class("pm-inbox-filter-chip")
                          .attrs({
                            type: "button",
                            "aria-pressed": model.selectedHostFilter === "all" ? "true" : "false",
                            "data-active": model.selectedHostFilter === "all" ? "true" : "false",
                            "data-testid": "inbox-host-filter-all"
                          })
                          .on("click", MobileMsg.SelectHostFilter({ hostId: "all" }))
                          .children("All hosts"),
                        ...hosts.map((host) =>
                          h.button
                            .key(`filter-host-${host.hostId}`)
                            .class("pm-inbox-filter-chip")
                            .attrs({
                              type: "button",
                              "aria-pressed":
                                model.selectedHostFilter === host.hostId ? "true" : "false",
                              "data-active":
                                model.selectedHostFilter === host.hostId ? "true" : "false",
                              "data-testid": `inbox-host-filter-${host.hostId}`
                            })
                            .on("click", MobileMsg.SelectHostFilter({ hostId: host.hostId }))
                            .children(host.displayName.split(" ").slice(0, 2).join(" "))
                        )
                      ]
                    : [])
                ]
              })
            : null,
          undoTriage && isUndoBannerVisible(undoTriage, inboxNowMs)
            ? renderUndoTriageBanner(
                h,
                undoTriage,
                MobileMsg.UndoTriageRequested(),
                MobileMsg.DismissUndoTriage(),
                inboxNowMs
              )
            : null,
          inboxShowArchived && archivedRows.length > 0
            ? renderArchivedBulkBar(h, {
                selectedCount: selectedArchivedIds.size,
                totalArchivedCount: archivedRows.length,
                onSelectAll: MobileMsg.SelectAllArchivedRequested(),
                onClearSelection: MobileMsg.ClearArchivedSelectionRequested(),
                onBulkUnarchive: MobileMsg.BulkUnarchiveRequested()
              })
            : null,
          inboxSearchQuery.trim().length > 0 && inboxSearchHits.length > 0
            ? renderHudSection(
                "Search hits",
                RowList(h, {
                  label: "Search hits",
                  dividers: true,
                  testId: "inbox-search-hits",
                  children: inboxSearchHits.map((hit) =>
                    Row(h, {
                      key: `hit-${hit.hostId}-${hit.sessionId}`,
                      size: "settings",
                      ring: { state: "semantic", tone: "info", size: 10 },
                      pair: { primary: hit.title, muted: hit.hostName },
                      subtitle: `${hit.snippet.before}${hit.snippet.match}${hit.snippet.after}`,
                      onSelect: MobileMsg.OpenLiveSession({
                        hostId: hit.hostId,
                        sessionId: hit.sessionId
                      })
                    })
                  )
                })
              )
            : null,
          ...inboxShelves
            .filter((shelf) => {
              if (shelf.id === "local_harnesses") return shelf.localHarnesses.length > 0
              if (shelf.id === "active") {
                return shelf.rows.length > 0 || (!hasNeedsInput && hasHistoryRows)
              }
              return shelf.rows.length > 0
            })
            .map((shelf) => {
              const collapsed = isShelfCollapsed(shelf, shelfCollapseOverrides)

              if (shelf.id === "local_harnesses") {
                return h.div
                  .key(`shelf-${shelf.id}`)
                  .class("pm-inbox-shelf-section")
                  .children(
                    renderInboxShelfHeader(h, shelf, {
                      collapsed,
                      onToggle: MobileMsg.ToggleInboxShelf({ shelfId: shelf.id })
                    }),
                    !collapsed
                      ? h.div
                          .class("pm-inbox-compact-list")
                          .attrs({
                            role: "list",
                            "aria-label": shelf.title,
                            "data-testid": "catalog-sessions-list"
                          })
                          .children(
                            ...shelf.localHarnesses.map((c) =>
                              h.div
                                .key(`cat-${c.hostId}-${c.catalogId}`)
                                .class("pm-inbox-compact-row pm-inbox-compact-settled")
                                .children(
                                  h.button
                                    .class("pm-inbox-compact-main")
                                    .attrs({
                                      type: "button",
                                      "data-testid": `open-catalog-${c.catalogId}`
                                    })
                                    .on(
                                      "click",
                                      MobileMsg.OpenCatalogSession({
                                        hostId: c.hostId,
                                        catalogId: c.catalogId
                                      })
                                    )
                                    .children(
                                      RingGlyph(h, {
                                        state: "semantic",
                                        tone: "info",
                                        size: 10,
                                        decorative: true
                                      }),
                                      h.span.class("pm-inbox-compact-title").children(c.title),
                                      h.span.class("pm-inbox-compact-meta").children(
                                        h.span
                                          .class("pm-inbox-compact-secondary")
                                          .children(formatHarnessLabel(c.harness))
                                      )
                                    )
                                )
                            )
                          )
                      : null
                  )
              }

              const isRichCardShelf = shelf.id === "needs_input" || shelf.id === "active"
              const shelfTriageState: InboxTriageState =
                shelf.id === "snoozed"
                  ? "snoozed"
                  : shelf.id === "settled"
                    ? "settled"
                    : shelf.id === "archived"
                      ? "archived"
                      : "active"
              const swipeActions = getSwipeTriageActions(shelfTriageState)
              const primarySwipe = swipeActions[0]!
              const visibleRows =
                shelf.id === "settled" ? shelf.rows.slice(0, settledVisibleCount) : shelf.rows
              const remainingSettled =
                shelf.id === "settled" ? Math.max(0, shelf.rows.length - visibleRows.length) : 0

              return h.div
                .key(`shelf-${shelf.id}`)
                .class("pm-inbox-shelf-section")
                .children(
                  renderInboxShelfHeader(h, shelf, {
                    collapsed,
                    onToggle: shelf.collapsible
                      ? MobileMsg.ToggleInboxShelf({ shelfId: shelf.id })
                      : undefined
                  }),
                  !collapsed
                    ? shelf.id === "active" && shelf.rows.length === 0
                      ? h.div
                          .class("pm-inbox-empty-active")
                          .attrs({ "data-testid": "inbox-active-caught-up" })
                          .children(
                            RingGlyph(h, { state: "idle", size: 10, decorative: true }),
                            h.span.children("All caught up")
                          )
                      : h.div
                          .class(isRichCardShelf ? "pm-inbox-card-list" : "pm-inbox-compact-list")
                          .attrs({
                            role: "list",
                            "aria-label": shelf.title,
                            "data-testid":
                              shelf.id === "needs_input"
                                ? "needs-input-list"
                                : `shelf-list-${shelf.id}`
                          })
                          .children(
                            ...visibleRows.map((row) => {
                              const rowKey = rowStableKey(row)
                              const onSelect = resolveInboxRowSelect(row)
                              const mainTestId = resolveInboxRowTestId(row, shelf.id)
                              const rowNode = isRichCardShelf
                                ? renderActiveInboxCard(h, {
                                    row,
                                    onSelect,
                                    mainTestId,
                                    selected: selectedArchivedIds.has(rowKey),
                                    nowMs: inboxNowMs
                                  })
                                : shelf.id === "snoozed"
                                  ? renderCompactSnoozedRow(h, {
                                      row,
                                      onSelect,
                                      onWake: MobileMsg.TriageInboxRow({
                                        rowKey,
                                        action: "restore",
                                        title: row.title
                                      }),
                                      mainTestId,
                                      nowMs: inboxNowMs
                                    })
                                  : renderCompactSettledRow(h, {
                                      row,
                                      onSelect,
                                      mainTestId,
                                      selected: selectedArchivedIds.has(rowKey),
                                      nowMs: inboxNowMs
                                    })
                              return renderSwipeableInboxRow(h, {
                                key: `sw-${shelf.id}-${rowKey}`,
                                row,
                                action: primarySwipe,
                                onSwipeComplete: MobileMsg.TriageInboxRow({
                                  rowKey,
                                  action: primarySwipe.kind,
                                  title: row.title
                                }),
                                children: rowNode
                              })
                            }),
                            remainingSettled > 0
                              ? renderSettledShowMoreButton(
                                  h,
                                  remainingSettled,
                                  MobileMsg.ShowMoreSettled()
                                )
                              : null
                          )
                    : null
                )
            }),
          (hosts.length > 0 || cloudAccount.loggedIn) &&
          !inboxShowArchived &&
          activeInboxFilter !== "all" &&
          inboxRowsTelemetry.length > 0 &&
          filteredInboxRows.length === 0 &&
          filteredCatalogMatches.length === 0
            ? h.div
                .class("pm-inbox-filter-empty")
                .attrs({ "data-testid": "inbox-filter-empty" })
                .children(
                  h.span(
                    activeInboxFilter === "active"
                      ? "No active threads"
                      : activeInboxFilter === "antigravity"
                        ? "No Antigravity threads"
                        : "No Psionic threads"
                  ),
                  h.button
                    .class("pm-inbox-filter-chip")
                    .attrs({
                      type: "button",
                      "data-testid": "inbox-filter-reset-btn"
                    })
                    .on("click", MobileMsg.SelectInboxFilter({ filter: "all" }))
                    .children("Show all")
                )
            : null,
          (hosts.length > 0 || cloudAccount.loggedIn) && inboxRowsTelemetry.length === 0
            ? renderHudSection(
                "Live threads",
                RowList(h, {
                  label: "Empty live threads",
                  children: [
                    Row(h, {
                      key: "no-live",
                      size: "settings",
                      ring: { state: "idle", size: 10 },
                      pair: { primary: "No active threads", muted: "Ready" }
                    })
                  ]
                })
              )
            : null,
          hosts.length > 0 || cloudAccount.loggedIn
            ? h.div.class("pm-inbox-footer-bar").children(
                h.button
                  .class(
                    inboxShowArchived
                      ? "pm-inbox-footer-pill is-active"
                      : "pm-inbox-footer-pill"
                  )
                  .attrs({
                    type: "button",
                    "data-testid": "inbox-archived-toggle-btn"
                  })
                  .on("click", MobileMsg.ToggleInboxShowArchived())
                  .children(
                    inboxShowArchived
                      ? "Back to Inbox"
                      : archivedRows.length > 0
                        ? `Archived ${archivedRows.length}`
                        : "Archived"
                  )
              )
            : null
        )

    const sessionDiffs = model.sessionDiffs as ReadonlyArray<MobileFileDiff>
    const localDiffs = collectLocalFallbackDiffs(transcriptItems, activeApprovals)
    const effectiveDiffs = sessionDiffs.length > 0 ? sessionDiffs : localDiffs
    const totalDiffAdds = effectiveDiffs.reduce((sum, d) => sum + d.additions, 0)
    const totalDiffDels = effectiveDiffs.reduce((sum, d) => sum + d.deletions, 0)
    const diffLayout: "unified" | "split" = model.viewportWidth >= 600 ? "split" : "unified"

    const orderedDrawerDiffs = model.diffFocusFile
      ? [
          ...effectiveDiffs.filter((d) => d.file === model.diffFocusFile),
          ...effectiveDiffs.filter((d) => d.file !== model.diffFocusFile)
        ]
      : effectiveDiffs

    const renderApprovalCard = (appr: LiveApprovalView, apprIdx: number) => {
      const cardKind = resolveApprovalCardKind(appr)
      const isPrimaryCard =
        apprIdx === 0 && !anyModalOpen && model.activeSelectionKind !== "catalog"
      const isSettling = model.settlingApprovalId === appr.approvalID
      const previewDiff = previewApprovalFileDiff(appr.toolName, appr.rawArgs, cardKind)
      const zealotGateSummary = resolveCachedApprovalGateSummary(appr)

      if (cardKind === "question") {
        const questions = parseQuestionApprovalSpec(appr)
        const isCollapsed = (model.collapsedQuestionIds ?? []).includes(appr.approvalID)
        const answeredCount = questions.reduce(
          (sum, q) =>
            sum + ((model.questionSelections[`${appr.approvalID}:${q.index}`]?.length ?? 0) > 0 ? 1 : 0),
          0
        )
        return ArcadeFrame(h, {
          key: `appr-${appr.approvalID}`,
          alwaysShowBackground: true,
          internalSquareSize: 12,
          className: "pm-arcade-panel",
          testId: `approval-card-${appr.approvalID}`,
          attrs: { "data-approval-kind": "question" },
          children: [
            renderQuestionCardHeader(h, {
              currentIndex: 0,
              total: questions.length,
              collapsed: isCollapsed,
              answeredCount,
              onToggleCollapse: MobileMsg.ToggleQuestionCollapsed({
                approvalId: appr.approvalID
              })
            }),
            h.div.class("pm-panel-head").children(
              InlinePair(h, {
                primary: questions[0]?.header ?? "Question",
                muted: questions.length > 1 ? `${questions.length} items` : "Input needed"
              }),
              RingGlyph(h, {
                state: "semantic",
                tone: "warn",
                size: 10,
                decorative: true
              })
            ),
            ...(isCollapsed ? [] : questions).map((q) => {
              const selKey = `${appr.approvalID}:${q.index}`
              const selected = model.questionSelections[selKey] ?? []
              const otherSelected = selected.includes(OTHER_OPTION_SENTINEL)
              return h.div
                .key(`q-${appr.approvalID}-${q.index}`)
                .class("pm-question-group")
                .attrs({ "data-testid": `question-group-${appr.approvalID}-${q.index}` })
                .children(
                  h.p.class("pm-question-prompt").children(q.question),
                  RowList(h, {
                    label: q.header,
                    dividers: true,
                    testId: `question-options-${appr.approvalID}-${q.index}`,
                    children: [
                      ...q.options.map((opt, optIdx) => {
                        const isOptSelected = selected.includes(opt.label)
                        return Row(h, {
                          key: `opt-${optIdx}-${opt.label}`,
                          size: "settings",
                          selected: isOptSelected,
                          ring: {
                            state: isOptSelected ? "active" : "idle",
                            size: 10
                          },
                          pair: {
                            primary: opt.label,
                            ...(opt.description ? { muted: opt.description } : {})
                          },
                          onSelect: MobileMsg.ToggleQuestionOption({
                            approvalId: appr.approvalID,
                            questionIndex: q.index,
                            optionValue: opt.label,
                            multiSelect: q.multiSelect
                          }),
                          mainTestId: `question-opt-${appr.approvalID}-${q.index}-${optIdx}`
                        })
                      }),
                      Row(h, {
                        key: "opt-other",
                        size: "settings",
                        selected: otherSelected,
                        ring: {
                          state: otherSelected ? "active" : "idle",
                          size: 10
                        },
                        pair: { primary: "Other" },
                        onSelect: MobileMsg.ToggleQuestionOption({
                          approvalId: appr.approvalID,
                          questionIndex: q.index,
                          optionValue: OTHER_OPTION_SENTINEL,
                          multiSelect: q.multiSelect
                        }),
                        mainTestId: `question-opt-other-${appr.approvalID}-${q.index}`
                      })
                    ]
                  }),
                  h.input
                    .id(`pm-question-other-${appr.approvalID}-${q.index}`)
                    .class("pm-pair-input")
                    .attrs({
                      type: "text",
                      placeholder: "Other response",
                      "aria-label": "Other response",
                      "data-testid": `question-other-${appr.approvalID}-${q.index}`
                    })
                    .on("focus", () =>
                      MobileMsg.SelectQuestionOther({
                        approvalId: appr.approvalID,
                        questionIndex: q.index,
                        multiSelect: q.multiSelect
                      })
                    )
                )
            }),
            h.div.class("pm-actions-row").children(
              renderActionButton({
                primary: isPrimaryCard,
                size: "sm",
                loading: isSettling,
                onClick:
                  model.activeHostId && model.activeSessionId
                    ? MobileMsg.SettleApprovalRequested({
                        hostId: model.activeHostId,
                        sessionId: model.activeSessionId,
                        approvalId: appr.approvalID,
                        decision: "allow",
                        cardKind: "question"
                      })
                    : undefined,
                testId: `question-submit-${appr.approvalID}`,
                label: "Submit"
              }),
              renderActionButton({
                size: "sm",
                disabled: isSettling,
                onClick:
                  model.activeHostId && model.activeSessionId
                    ? MobileMsg.SettleApprovalRequested({
                        hostId: model.activeHostId,
                        sessionId: model.activeSessionId,
                        approvalId: appr.approvalID,
                        decision: "deny",
                        cardKind: "question"
                      })
                    : undefined,
                testId: `approve-deny-${appr.approvalID}`,
                label: "Deny"
              })
            )
          ]
        })
      }

      if (cardKind === "plan") {
        const planMarkdown = parsePlanApprovalMarkdown(appr)
        return ArcadeFrame(h, {
          key: `appr-${appr.approvalID}`,
          alwaysShowBackground: true,
          internalSquareSize: 12,
          className: "pm-arcade-panel",
          testId: `approval-card-${appr.approvalID}`,
          attrs: { "data-approval-kind": "plan" },
          children: [
            h.div.class("pm-panel-head").children(
              InlinePair(h, {
                primary: "Plan",
                muted: "Review required"
              }),
              RingGlyph(h, {
                state: "semantic",
                tone: "warn",
                size: 10,
                decorative: true
              })
            ),
            h.div
              .class("pm-plan-preview")
              .attrs({ "data-testid": `plan-preview-${appr.approvalID}` })
              .children(
                MarkdownView(h, {
                  content: planMarkdown,
                  className: "oa-ai-prose pm-turn-markdown",
                  copyKey: `plan-${appr.approvalID}`,
                  copyLabel: "Copy",
                  copiedLabel: "Copied"
                })
              ),
            renderPlanCardActions(h, {
              planMarkdown,
              onSavePlan: MobileMsg.SavePlanMarkdownRequested({
                approvalId: appr.approvalID
              })
            }),
            h.input
              .id(`pm-plan-feedback-${appr.approvalID}`)
              .class("pm-pair-input")
              .attrs({
                type: "text",
                placeholder: "Revision notes",
                "aria-label": "Revision notes",
                "data-testid": `plan-feedback-${appr.approvalID}`
              }),
            h.div.class("pm-actions-row").children(
              renderActionButton({
                primary: isPrimaryCard,
                size: "sm",
                loading: isSettling,
                onClick:
                  model.activeHostId && model.activeSessionId
                    ? MobileMsg.SettleApprovalRequested({
                        hostId: model.activeHostId,
                        sessionId: model.activeSessionId,
                        approvalId: appr.approvalID,
                        decision: "allow",
                        cardKind: "plan"
                      })
                    : undefined,
                testId: `plan-approve-${appr.approvalID}`,
                label: "Approve plan"
              }),
              renderActionButton({
                size: "sm",
                disabled: isSettling,
                onClick:
                  model.activeHostId && model.activeSessionId
                    ? MobileMsg.SettleApprovalRequested({
                        hostId: model.activeHostId,
                        sessionId: model.activeSessionId,
                        approvalId: appr.approvalID,
                        decision: "deny",
                        cardKind: "plan"
                      })
                    : undefined,
                testId: `plan-revise-${appr.approvalID}`,
                label: "Revise"
              })
            )
          ]
        })
      }

      return ArcadeFrame(h, {
        key: `appr-${appr.approvalID}`,
        alwaysShowBackground: true,
        internalSquareSize: 12,
        className: "pm-arcade-panel",
        testId: `approval-card-${appr.approvalID}`,
        attrs: { "data-approval-kind": "permission" },
        children: [
          h.div.class("pm-panel-head").children(
            h.div.attrs({ style: "min-width: 0; flex: 1 1 auto; overflow: hidden;" }).children(
              InlinePair(h, {
                primary: appr.toolName,
                muted: appr.summary
              })
            ),
            h.div
              .attrs({
                style:
                  "display: flex; flex-wrap: nowrap; align-items: center; gap: 8px; flex-shrink: 0;"
              })
              .children(
                zealotGateSummary.badgeLabel
                  ? h.span
                      .class("pm-zmode-status-pill")
                      .attrs({
                        "data-testid": `approval-zealot-gate-badge-${appr.approvalID}`,
                        "data-verdict": zealotGateSummary.effectiveVerdict
                      })
                      .children(zealotGateSummary.badgeLabel)
                  : null,
                previewDiff
                  ? renderActionButton({
                      size: "xs",
                      className: "pm-diff-chip",
                      onClick: MobileMsg.OpenDiffDrawerRequested({
                        focusFile: previewDiff.file,
                        scope: "all"
                      }),
                      ariaLabel: "Inspect file diff",
                      testId: `approval-diff-chip-${appr.approvalID}`,
                      label: `+${previewDiff.additions} -${previewDiff.deletions}`
                    })
                  : null,
                RingGlyph(h, {
                  state: "semantic",
                  tone: "warn",
                  size: 10,
                  decorative: true
                })
              )
          ),
          renderPermissionArgsScrollbox(h, appr.rawArgs, {
            testId: `permission-args-${appr.approvalID}`
          }),
          h.div.class("pm-actions-row").children(
            renderActionButton({
              primary: isPrimaryCard,
              size: "sm",
              loading: isSettling,
              onClick:
                model.activeHostId && model.activeSessionId
                  ? MobileMsg.SettleApprovalRequested({
                      hostId: model.activeHostId,
                      sessionId: model.activeSessionId,
                      approvalId: appr.approvalID,
                      decision: "allow",
                      cardKind: "permission"
                    })
                  : undefined,
              testId: `approve-allow-${appr.approvalID}`,
              label: "Allow"
            }),
            renderActionButton({
              size: "sm",
              disabled: isSettling,
              onClick:
                model.activeHostId && model.activeSessionId
                  ? MobileMsg.SettleApprovalRequested({
                      hostId: model.activeHostId,
                      sessionId: model.activeSessionId,
                      approvalId: appr.approvalID,
                      decision: "allow-session",
                      cardKind: "permission"
                    })
                  : undefined,
              testId: `approve-allow-session-${appr.approvalID}`,
              label: "Allow session"
            })
          ),
          h.div.class("pm-deny-feedback-row").children(
            h.input
              .id(`pm-deny-feedback-${appr.approvalID}`)
              .class("pm-deny-feedback-input")
              .attrs({
                type: "text",
                placeholder: "Tell it what to do instead…",
                "aria-label": "Reason for denying",
                "data-testid": `approve-deny-feedback-${appr.approvalID}`
              }),
            renderActionButton({
              size: "sm",
              disabled: isSettling,
              onClick:
                model.activeHostId && model.activeSessionId
                  ? MobileMsg.SettleApprovalRequested({
                      hostId: model.activeHostId,
                      sessionId: model.activeSessionId,
                      approvalId: appr.approvalID,
                      decision: "deny",
                      cardKind: "permission"
                    })
                  : undefined,
              testId: `approve-deny-${appr.approvalID}`,
              label: "Deny"
            })
          )
        ]
      })
    }

    const diffReview =
      (model.diffReview as DiffReviewDraftState | undefined) ?? createDiffReviewDraftState()
    const diffHideTests = model.diffHideTests ?? false
    const hiddenTestCount = countHiddenTestFiles(orderedDrawerDiffs)
    const visibleDrawerDiffs = filterDiffFilesByTests(orderedDrawerDiffs, diffHideTests)
    const diffJumpIndex =
      visibleDrawerDiffs.length > 0
        ? Math.min(Math.max(0, model.diffFileJumpIndex ?? 0), visibleDrawerDiffs.length - 1)
        : 0
    const gitStatusView = model.gitStatus as MobileGitStatusView | undefined

    const renderDiffDrawer = () => {
      if (!showDiffModal) {
        return Drawer(h, {
          key: "mobile-diff-drawer",
          open: false,
          onClose: MobileMsg.CloseDiffDrawerRequested(),
          title: "Changes",
          swipeDirection: "down",
          className: "pm-diff-drawer",
          testId: "diff-drawer",
          children: null
        })
      }
      const activeDrawerDiff = visibleDrawerDiffs[diffJumpIndex] ?? visibleDrawerDiffs[0]
      return Drawer(h, {
        key: "mobile-diff-drawer",
        open: true,
        onClose: MobileMsg.CloseDiffDrawerRequested(),
        title: "Changes",
        swipeDirection: "down",
        className: "pm-diff-drawer",
        testId: "diff-drawer",
        children: h.div.class("pm-diff-drawer-stack").children(
          h.div.class("pm-diff-drawer-header-bar").children(
            WordSwitcher(h, {
              label: "Diff scope",
              words: [
                { value: "all", word: "All" },
                { value: "uncommitted", word: "Uncommitted" },
                { value: "turn", word: "Turn" }
              ],
              value: model.diffScope,
              onSelect: (scope) => MobileMsg.SelectDiffScopeRequested({ scope }),
              testId: "diff-scope-switcher"
            }),
            model.diffBranch
              ? InlinePair(h, {
                  primary: "Branch",
                  muted: model.diffBranch
                })
              : null,
            h.button
              .class("pm-diff-file-pill")
              .attrs({ type: "button", "data-testid": "diff-offline-summary-btn" })
              .on("click", MobileMsg.RequestOfflineDiffSummary())
              .children("Summary"),
            h.button
              .class("pm-diff-file-pill")
              .attrs({ type: "button", "data-testid": "thread-recap-btn" })
              .on("click", MobileMsg.RequestThreadRecap())
              .children("Recap")
          ),
          renderChangesToolbar(h, {
            totalFiles: visibleDrawerDiffs.length,
            currentIndex: diffJumpIndex,
            hideTests: diffHideTests,
            hiddenTestCount,
            commentCount: diffReview.comments.length,
            onToggleHideTests: MobileMsg.ToggleDiffHideTests(),
            onPrevFile: MobileMsg.StepDiffFileJump({ delta: -1 }),
            onNextFile: MobileMsg.StepDiffFileJump({ delta: 1 }),
            onSendReview: MobileMsg.SendDiffReviewRequested()
          }),
          visibleDrawerDiffs.length > 1
            ? h.div
                .class("pm-diff-file-strip")
                .attrs({ role: "tablist", "aria-label": "Changed files" })
                .children(
                  ...visibleDrawerDiffs.map((df, idx) => {
                    const base = df.file.split("/").filter(Boolean).pop() ?? df.file
                    const isSelected = idx === diffJumpIndex
                    return h.button
                      .key(`df-pill-${idx}-${df.file}`)
                      .class(
                        isSelected
                          ? "pm-diff-file-pill pm-diff-file-pill-active"
                          : "pm-diff-file-pill"
                      )
                      .attrs({
                        type: "button",
                        role: "tab",
                        "aria-selected": isSelected ? "true" : "false",
                        "data-testid": `diff-file-pill-${idx}`
                      })
                      .on("click", MobileMsg.SelectDiffFileJump({ index: idx }))
                      .children(
                        h.span.class("pm-diff-file-pill-name").children(base),
                        h.span.class("pm-diff-file-pill-stats").children(
                          h.span.class("pm-tool-diff-add").children(`+${df.additions}`),
                          h.span.class("pm-tool-diff-del").children(`-${df.deletions}`)
                        )
                      )
                  })
                )
            : null,
          renderDiffReviewChips(h, {
            comments: diffReview.comments,
            onRemove: (commentId) => MobileMsg.DeleteDiffReviewCommentRequested({ commentId }),
            onEdit: (commentId) => MobileMsg.EditDiffReviewCommentRequested({ commentId }),
            onSendReview: () => MobileMsg.SendDiffReviewRequested()
          }),
          !activeDrawerDiff
            ? h.div
                .class("pm-status-line")
                .attrs({ "data-testid": "diff-drawer-empty" })
                .children(
                  RingGlyph(h, {
                    state: model.diffDrawerLoading ? "working" : "idle",
                    size: 10,
                    decorative: true
                  }),
                  h.span(model.diffDrawerLoading ? "Loading" : "No changes")
                )
            : h.div.class("pm-diff-drawer-list").children(
                DiffView(h, {
                  path: activeDrawerDiff.file,
                  status: activeDrawerDiff.status,
                  additions: activeDrawerDiff.additions,
                  deletions: activeDrawerDiff.deletions,
                  patch: engineFileDiffToUnifiedPatch(activeDrawerDiff),
                  layout: diffLayout,
                  keyPrefix: `mob-diff-${diffJumpIndex}`,
                  testId: "diff-view-0",
                  selectableLines: true,
                  selectedRange: diffReview.selectedRange,
                  comments: toDiffLineComments(diffReview.comments, activeDrawerDiff.file),
                  onSelectLine: (sel) =>
                    MobileMsg.SelectDiffLine({
                      file: sel.file,
                      side: sel.side,
                      line: sel.line,
                      extend: sel.extend
                    }),
                  renderDraftComposer: (range) =>
                    renderInlineCommentComposer(h, {
                      range,
                      value: diffReview.draftText,
                      isEditing: diffReview.editingCommentId !== undefined,
                      onInput: (text) => MobileMsg.DiffReviewDraftChanged({ text }),
                      onSave: MobileMsg.SaveDiffReviewCommentRequested(),
                      onCancel: MobileMsg.CancelDiffReviewDraftRequested()
                    })
                })
              ),
          renderGitWritebackPanel(h, {
            branch: gitStatusView?.branch ?? model.diffBranch ?? "main",
            ahead: gitStatusView?.ahead ?? 0,
            behind: gitStatusView?.behind ?? 0,
            clean: (gitStatusView?.entries.length ?? 0) === 0,
            busy: model.gitLoading,
            commitMessage: model.gitCommitMessage ?? "",
            confirmDefaultBranchPush: model.gitConfirmDefaultPush ?? false,
            pr: (model.gitPr as MobileGitPrView | undefined) ?? null,
            lastError: model.gitLastError ?? null,
            onRefresh: MobileMsg.RefreshGitStatusRequested(),
            onChangeCommitMessage: (value) => MobileMsg.GitCommitMessageChanged({ value }),
            onCommit: MobileMsg.GitCommitRequested(),
            onPush: (confirmDefaultBranch) =>
              MobileMsg.GitPushRequested({ confirmDefaultBranch }),
            onPull: MobileMsg.GitPullRequested(),
            onCheckoutBranch: (branch) => MobileMsg.GitCheckoutBranchRequested({ branch })
          })
        )
      })
    }

    const renderThread = () => {
      const isCatalogObservedActive =
        model.activeSelectionKind === "catalog" &&
        model.activeCatalogControlMode === "observed_active"
      const composerCollapsed =
        model.composerCollapsed === true &&
        model.composerForceExpanded !== true &&
        (model.composerDraft ?? "").trim().length === 0 &&
        draftAttachments.length === 0 &&
        !Boolean((model.voiceState as MobileVoiceDuplexState | undefined)?.active)
      const cleanHostSubtitle = (() => {
        if (model.activeSelectionKind === "cloud_sandbox") return "Cloud sandbox"
        const activeHost = hosts.find((hst) => hst.hostId === model.activeHostId)
        const hostLabel = (activeHost?.displayName ?? "")
          .replace(/\.local$/i, "")
          .trim()
        const harnessLabel =
          model.activeSelectionKind === "catalog"
            ? (model.activeCatalogHarnessLabel ?? "").trim()
            : model.activeModel === PSIONIC_ZERATUL_MODEL_ID
              ? (model.activeZeratulStatus?.trim() || "Zeratul")
              : (model.diffBranch ?? "").trim()
        const parts = [hostLabel, harnessLabel].filter((p) => p.length > 0)
        if (parts.length > 0) return parts.join(" · ")
        return (model.activeSubtitle ?? "").replace(/\.local\b/gi, "").trim() || "Thread"
      })()
      const threadStatusGlyph =
        model.activeStatus === "running" || isCatalogObservedActive
          ? RingGlyph(h, { state: "working", size: 10, decorative: true })
          : model.activeSelectionKind === "none"
            ? RingGlyph(h, { state: "idle", size: 10, decorative: true })
            : RingGlyph(h, {
                state: "semantic",
                tone:
                  model.activeStatus === "waiting_approval"
                    ? "warn"
                    : model.activeStatus === "error"
                      ? "alert"
                      : "ok",
                size: 10,
                decorative: true
              })
      const isForkPrimary = !anyModalOpen && activeApprovals.length === 0
      const isCloudPrimary = !anyModalOpen && activeApprovals.length === 0
      const primaryZeratulHost =
        hosts.find((hst) => hst.hostId === model.activeHostId) ??
        hosts.find((hst) => hst.reachability === "connected") ??
        hosts[0]
      return h.section
        .class("pm-thread-layout")
        .attrs({ "data-testid": "thread-pane" })
        .children(
          isZeratulMode
            ? renderZeratulHeader(h, {
                host: primaryZeratulHost,
                onNewChat: MobileMsg.ZeratulNewChatRequested(),
                onOpenMenu: MobileMsg.OpenZeratulMenuRequested()
              })
            : h.header
                .class("pm-appbar pm-appbar-thread")
            .attrs(
              model.activeSelectionKind === "catalog"
                ? {
                    "data-testid": "external-session-banner",
                    "data-control-mode": model.activeCatalogControlMode ?? "handoff_ready"
                  }
                : { "data-testid": "thread-appbar" }
            )
            .children(
              h.div.class("pm-appbar-left").children(
                h.button
                  .class("pm-appbar-icon-btn pm-appbar-back-btn")
                  .attrs({
                    type: "button",
                    "aria-label": "Back to inbox",
                    "data-testid": "thread-back-btn"
                  })
                  .on("click", MobileMsg.SelectTab({ tab: "inbox" }))
                  .children(
                    h.svg
                      .attrs({
                        width: "16",
                        height: "16",
                        viewBox: "0 0 24 24",
                        fill: "none",
                        stroke: "currentColor",
                        "stroke-width": "2.2",
                        "stroke-linecap": "round",
                        "stroke-linejoin": "round",
                        "aria-hidden": "true"
                      })
                      .children(h.path.attrs({ d: "M15 18l-6-6 6-6" })),
                    h.span.class("sr-only").children("Inbox")
                  )
              ),
              h.div.class("pm-appbar-title-stack").children(
                h.div.class("pm-appbar-title-main").children(model.activeTitle),
                h.div.class("pm-appbar-title-sub").children(
                  threadStatusGlyph,
                  h.span.class("pm-appbar-title-sub-text").children(cleanHostSubtitle)
                )
              ),
              h.div.class("pm-appbar-right").children(
                model.activeSelectionKind === "live" && transcriptItems.length > 0
                  ? renderSessionContextRing(h, {
                      estimate: threadContextEstimate,
                      onClick: MobileMsg.OpenContextDrawerRequested()
                    })
                  : null,
                model.activeSelectionKind === "live" || effectiveDiffs.length > 0
                  ? h.button
                      .class(
                        effectiveDiffs.length > 0
                          ? "pm-appbar-icon-btn pm-appbar-diff-pill is-active"
                          : "pm-appbar-icon-btn"
                      )
                      .attrs({
                        type: "button",
                        "aria-label": "Inspect changes",
                        "data-testid": "thread-diff-chip"
                      })
                      .on(
                        "click",
                        MobileMsg.OpenDiffDrawerRequested({
                          focusFile: undefined,
                          scope: "all"
                        })
                      )
                      .children(
                        effectiveDiffs.length > 0
                          ? `+${totalDiffAdds} -${totalDiffDels}`
                          : h.svg
                              .attrs({
                                width: "14",
                                height: "14",
                                viewBox: "0 0 24 24",
                                fill: "none",
                                stroke: "currentColor",
                                "stroke-width": "2",
                                "stroke-linecap": "round",
                                "stroke-linejoin": "round",
                                "aria-hidden": "true"
                              })
                              .children(
                                h.path.attrs({ d: "M12 3v14" }),
                                h.path.attrs({ d: "M5 10h14" }),
                                h.path.attrs({ d: "M5 21h14" })
                              )
                      )
                  : null,
                model.activeSelectionKind === "live"
                  ? h.button
                      .class("pm-appbar-icon-btn")
                      .attrs({
                        type: "button",
                        "aria-label": "Thread options",
                        "data-testid": "thread-controls-btn"
                      })
                      .on("click", MobileMsg.OpenThreadControlsRequested({ panel: undefined }))
                      .children(
                        h.svg
                          .attrs({
                            width: "14",
                            height: "14",
                            viewBox: "0 0 24 24",
                            fill: "none",
                            stroke: "currentColor",
                            "stroke-width": "2",
                            "stroke-linecap": "round",
                            "stroke-linejoin": "round",
                            "aria-hidden": "true"
                          })
                          .children(
                            h.path.attrs({
                              d: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"
                            })
                          )
                      )
                  : null,
                model.activeSelectionKind === "live"
                  ? h.button
                      .class("pm-appbar-icon-btn")
                      .attrs({
                        type: "button",
                        "aria-label": "Open terminal",
                        "data-testid": "thread-terminal-btn"
                      })
                      .on("click", MobileMsg.OpenTerminalVtSheet())
                      .children(
                        h.svg
                          .attrs({
                            width: "14",
                            height: "14",
                            viewBox: "0 0 24 24",
                            fill: "none",
                            stroke: "currentColor",
                            "stroke-width": "2.1",
                            "stroke-linecap": "round",
                            "stroke-linejoin": "round",
                            "aria-hidden": "true"
                          })
                          .children(
                            h.path.attrs({ d: "M4 17l6-6-6-6" }),
                            h.path.attrs({ d: "M12 19h8" })
                          )
                      )
                  : null,
                model.activeSelectionKind === "catalog"
                  ? h.button
                      .class("pm-appbar-icon-btn pm-appbar-fork-icon")
                      .attrs({
                        type: "button",
                        "aria-label": "Fork thread",
                        title: "Fork into Psionic",
                        "data-variant": isForkPrimary ? "solid" : "ghost",
                        "aria-disabled": model.continuingCatalog ? "true" : undefined,
                        "data-testid": "external-fork-btn"
                      })
                      .prop("disabled", Boolean(model.continuingCatalog))
                      .on(
                        "click",
                        MobileMsg.ContinueCatalogRequested({
                          prompt: undefined,
                          mode: "psionic_fork"
                        })
                      )
                      .children(
                        h.svg
                          .attrs({
                            width: "15",
                            height: "15",
                            viewBox: "0 0 24 24",
                            fill: "none",
                            stroke: "currentColor",
                            "stroke-width": "2",
                            "stroke-linecap": "round",
                            "stroke-linejoin": "round",
                            "aria-hidden": "true"
                          })
                          .children(
                            h.circle.attrs({ cx: "12", cy: "18", r: "3" }),
                            h.circle.attrs({ cx: "6", cy: "6", r: "3" }),
                            h.circle.attrs({ cx: "18", cy: "6", r: "3" }),
                            h.path.attrs({ d: "M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9" }),
                            h.path.attrs({ d: "M12 12v3" })
                          ),
                        h.span.class("sr-only").children("Fork")
                      )
                  : model.activeSelectionKind === "cloud_mirror" &&
                      model.activeOriginHostId &&
                      model.activeOriginSessionId
                    ? h.button
                        .class("pm-appbar-icon-btn pm-appbar-fork-icon")
                        .attrs({
                          type: "button",
                          "aria-label": model.activeContinuedConversationId
                            ? "Open Cloud"
                            : "Continue in Cloud",
                          title: model.activeContinuedConversationId
                            ? "Open Cloud"
                            : "Continue in Cloud",
                          "data-variant": isCloudPrimary ? "solid" : "ghost",
                          "aria-disabled": model.continuingInCloud ? "true" : undefined,
                          "data-testid": "pm-continue-in-cloud-button"
                        })
                        .prop("disabled", Boolean(model.continuingInCloud))
                        .on(
                          "click",
                          model.activeContinuedConversationId
                            ? MobileMsg.OpenCloudSandbox({
                                conversationId: model.activeContinuedConversationId,
                                title: model.activeTitle,
                                cwd: model.activeCloudCwd ?? "cloud-sandbox",
                                model: model.activeModel || DEFAULT_CLOUD_MODEL,
                                seedItems: model.transcriptItems
                              })
                            : MobileMsg.ContinueInCloudRequested({
                                originHostId: model.activeOriginHostId,
                                originSessionId: model.activeOriginSessionId
                              })
                        )
                        .children(
                          h.svg
                            .attrs({
                              width: "15",
                              height: "15",
                              viewBox: "0 0 24 24",
                              fill: "none",
                              stroke: "currentColor",
                              "stroke-width": "2",
                              "stroke-linecap": "round",
                              "stroke-linejoin": "round",
                              "aria-hidden": "true"
                            })
                            .children(
                              h.path.attrs({
                                d: "M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"
                              })
                            ),
                          h.span
                            .class("sr-only")
                            .children(
                              model.activeContinuedConversationId ? "Open Cloud" : "Continue in Cloud"
                            )
                        )
                    : model.activeStatus === "running"
                      ? h.button
                          .class("pm-appbar-icon-btn pm-appbar-stop-pill")
                          .attrs({
                            type: "button",
                            "data-variant": "ghost",
                            "aria-label": "Stop turn",
                            "data-testid": "stop-turn-btn"
                          })
                          .on("click", MobileMsg.AbortTurnRequested())
                          .children(
                            h.svg
                              .attrs({
                                width: "14",
                                height: "14",
                                viewBox: "0 0 24 24",
                                fill: "currentColor",
                                "aria-hidden": "true"
                              })
                              .children(
                                h.rect.attrs({ x: "6", y: "6", width: "12", height: "12", rx: "2" })
                              )
                          )
                      : null,
                h.button
                  .class("pm-appbar-icon-btn")
                  .attrs({
                    type: "button",
                    "aria-label": "More thread actions",
                    "data-testid": "thread-more-btn"
                  })
                  .on("click", MobileMsg.OpenThreadActionsRequested())
                  .children(
                    h.svg
                      .attrs({
                        width: "15",
                        height: "15",
                        viewBox: "0 0 24 24",
                        fill: "currentColor",
                        "aria-hidden": "true"
                      })
                      .children(
                        h.circle.attrs({ cx: "5", cy: "12", r: "1.8" }),
                        h.circle.attrs({ cx: "12", cy: "12", r: "1.8" }),
                        h.circle.attrs({ cx: "19", cy: "12", r: "1.8" })
                      )
                  )
              )
            ),
          isZeratulMode ? null : renderOtaUpdatePill(),
          model.errorNotice
            ? h.div.class("pm-thread-notice").children(
                renderActionableErrorCard(h, {
                  key: "thread-error-banner",
                  rawText: model.errorNotice,
                  detailsExpanded: (model.expandedErrorIds ?? []).includes("thread-error-banner"),
                  onToggleDetails: MobileMsg.ToggleErrorDetails({ errorId: "thread-error-banner" }),
                  onRetry: MobileMsg.RetryLastTurnRequested(),
                  onDismiss: MobileMsg.DismissErrorBanner(),
                  onArchive:
                    !isZeratulMode && model.activeSelectionKind === "live"
                      ? MobileMsg.ArchiveActiveSessionRequested()
                      : undefined,
                  testId: "error-banner"
                })
              )
            : !isZeratulMode && model.statusNotice
              ? h.div
                  .class("pm-status-line pm-thread-notice")
                  .attrs({ "data-testid": "status-banner" })
                  .children(model.statusNotice)
              : null,
          h.div
            .id("pm-thread-scroll")
            .class("pm-thread-scroll")
            .attrs({ "data-testid": "thread-scroll" })
            .on("scroll", (ev) => {
              const target =
                typeof document !== "undefined"
                  ? document.getElementById("pm-thread-scroll")
                  : null
              if (!target) return undefined
              const scrollHeight = target.scrollHeight
              const clientHeight = target.clientHeight
              const next = scrollTracker.onScroll({
                scrollTop: ev.top,
                scrollHeight,
                clientHeight
              })
              if (!next.isFollowingTail) {
                threadTailScroller.cancelSettle()
              }
              const hasDraft =
                readLiveComposerDraft(model.composerDraft).trim().length > 0 ||
                ((model.draftAttachments as ReadonlyArray<unknown> | undefined)?.length ?? 0) > 0
              const voiceActive = Boolean(
                (model.voiceState as MobileVoiceDuplexState | undefined)?.active
              )
              const composerFocused =
                typeof document !== "undefined" &&
                document.activeElement?.id === "pm-composer-input"
              const keepExpanded = hasDraft || voiceActive || composerFocused
              let nextCollapsed = model.composerCollapsed === true
              let nextForceExpanded = model.composerForceExpanded === true
              if (next.atBottom || keepExpanded) {
                nextCollapsed = false
                nextForceExpanded = false
              } else if (!scrollTracker.isProgrammaticScrollHeld && next.distanceFromBottom > 120) {
                if (next.scrollDirection === "down") {
                  nextCollapsed = true
                  nextForceExpanded = false
                } else if (next.scrollDirection === "up" && !nextForceExpanded) {
                  nextCollapsed = true
                }
              }
              if (
                next.isFollowingTail === model.followingTail &&
                nextCollapsed === (model.composerCollapsed === true) &&
                nextForceExpanded === (model.composerForceExpanded === true)
              ) {
                return undefined
              }
              return MobileMsg.ThreadScrolled({
                scrollTop: ev.top,
                scrollHeight,
                clientHeight,
                evaluatedFollowingTail: next.isFollowingTail,
                evaluatedAtBottom: next.atBottom,
                evaluatedDistanceFromBottom: next.distanceFromBottom,
                evaluatedScrollDirection: next.scrollDirection
              })
            })
            .children(
              ...(isZeratulMode
                ? []
                : activeApprovals.map((appr, apprIdx) => renderApprovalCard(appr, apprIdx))),
              ...(() => {
                const batchExpandMap = new Map<string, boolean>(
                  Object.entries(
                    (model.toolBatchExpand as Record<string, boolean> | undefined) ?? {}
                  )
                )
                const renderToolCategoryGlyph = (
                  primary: string,
                  status: TranscriptItemView["toolStatus"]
                ) => {
                  if (status === "running" || status === "error") {
                    return RingGlyph(h, {
                      state: status === "running" ? "working" : "semantic",
                      tone: status === "error" ? "alert" : "ok",
                      size: 10,
                      decorative: true
                    })
                  }
                  const p = primary.toLowerCase()
                  const svgAttrs = {
                    width: "13",
                    height: "13",
                    viewBox: "0 0 24 24",
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": "1.9",
                    "stroke-linecap": "round",
                    "stroke-linejoin": "round",
                    "aria-hidden": "true"
                  } as const
                  if (p === "edit" || p === "write") {
                    return h.span.class("pm-tool-cat-icon pm-tool-cat-edit").children(
                      h.svg
                        .attrs(svgAttrs)
                        .children(
                          h.path.attrs({ d: "M12 20h9" }),
                          h.path.attrs({ d: "M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" })
                        )
                    )
                  }
                  if (p === "run") {
                    return h.span.class("pm-tool-cat-icon pm-tool-cat-run").children(
                      h.svg
                        .attrs(svgAttrs)
                        .children(
                          h.path.attrs({ d: "M4 17l6-6-6-6" }),
                          h.path.attrs({ d: "M12 19h8" })
                        )
                    )
                  }
                  if (p === "read" || p === "glob" || p === "find") {
                    return h.span.class("pm-tool-cat-icon").children(
                      h.svg
                        .attrs(svgAttrs)
                        .children(
                          h.path.attrs({
                            d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"
                          }),
                          h.path.attrs({ d: "M14 2v6h6" })
                        )
                    )
                  }
                  if (p === "grep" || p === "search" || p === "websearch") {
                    return h.span.class("pm-tool-cat-icon").children(
                      h.svg
                        .attrs(svgAttrs)
                        .children(
                          h.circle.attrs({ cx: "11", cy: "11", r: "7" }),
                          h.path.attrs({ d: "m21 21-4.3-4.3" })
                        )
                    )
                  }
                  if (p === "webfetch") {
                    return h.span.class("pm-tool-cat-icon").children(
                      h.svg
                        .attrs(svgAttrs)
                        .children(
                          h.circle.attrs({ cx: "12", cy: "12", r: "9" }),
                          h.path.attrs({ d: "M3 12h18" }),
                          h.path.attrs({ d: "M12 3a13 13 0 0 1 0 18 13 13 0 0 1 0-18" })
                        )
                    )
                  }
                  return RingGlyph(h, {
                    state: "semantic",
                    tone: "ok",
                    size: 10,
                    decorative: true
                  })
                }
                const renderThinkingItem = (item: TranscriptItemView) => {
                  const thought = summarizeThinkingItem(item.text)
                  const thoughtKey = `thought:${item.id}`
                  const isExpanded = Boolean(thought.body) && batchExpandMap.get(thoughtKey) === true
                  return h.div
                    .key(item.id)
                    .class("pm-turn-thinking")
                    .attrs({ "data-testid": "turn-thinking" })
                    .children(
                      thought.body
                        ? h.button
                            .class("pm-thinking-btn")
                            .attrs({
                              type: "button",
                              "aria-expanded": isExpanded ? "true" : "false"
                            })
                            .on(
                              "click",
                              MobileMsg.ToggleToolBatch({ batchId: thoughtKey })
                            )
                            .children(
                              h.span
                                .class("pm-thinking-dot")
                                .attrs({ "aria-hidden": "true" })
                                .children("◦"),
                              h.span.class("pm-thinking-headline").children(thought.headline),
                              h.span
                                .class("pm-tool-chevron")
                                .attrs({ "aria-hidden": "true" })
                                .children(isExpanded ? "▾" : "▸")
                            )
                        : h.div.class("pm-thinking-btn").children(
                            h.span
                              .class("pm-thinking-dot")
                              .attrs({ "aria-hidden": "true" })
                              .children("◦"),
                            h.span.class("pm-thinking-headline").children(thought.headline)
                          ),
                      isExpanded && thought.body
                        ? h.div.class("pm-thinking-body").children(thought.body)
                        : null
                    )
                }
                const renderToolItem = (item: TranscriptItemView) => {
                  const summary = summarizeToolItem({
                    toolName: item.toolName,
                    text: item.text,
                    toolArgs: item.toolArgs,
                    toolOutput: item.toolOutput
                  })
                  const expandKey = `tool:${item.id}`
                  if (summary.planChecklist) {
                    const plan = summary.planChecklist
                    const explicitPlan = batchExpandMap.get(expandKey)
                    const planExpanded = explicitPlan !== undefined ? explicitPlan : true
                    return h.div
                      .key(item.id)
                      .class("pm-plan-card")
                      .attrs({
                        "data-testid": "plan-checklist-card",
                        "data-expanded": planExpanded ? "true" : "false"
                      })
                      .children(
                        h.button
                          .class("pm-plan-head")
                          .attrs({
                            type: "button",
                            "aria-expanded": planExpanded ? "true" : "false",
                            "data-testid": `plan-toggle-${item.id}`
                          })
                          .on("click", MobileMsg.ToggleToolBatch({ batchId: expandKey }))
                          .children(
                            h.span.class("pm-plan-head-main").children(
                              RingGlyph(h, {
                                state:
                                  plan.doneCount === plan.totalCount
                                    ? "semantic"
                                    : plan.steps.some((s) => s.status === "in_progress")
                                      ? "working"
                                      : "idle",
                                tone: plan.doneCount === plan.totalCount ? "ok" : undefined,
                                size: 10,
                                decorative: true
                              }),
                              h.span.class("pm-tool-verb").children("Plan"),
                              h.span
                                .class("pm-plan-progress")
                                .children(`${plan.doneCount}/${plan.totalCount} done`)
                            ),
                            h.span
                              .class("pm-tool-chevron")
                              .attrs({ "aria-hidden": "true" })
                              .children(planExpanded ? "▾" : "▸")
                          ),
                        planExpanded
                          ? h.div.class("pm-plan-list").children(
                              ...plan.steps.map((step, sIdx) =>
                                h.div
                                  .key(`${item.id}-step-${sIdx}`)
                                  .class(
                                    step.status === "done"
                                      ? "pm-plan-step pm-plan-step-done"
                                      : step.status === "in_progress"
                                        ? "pm-plan-step pm-plan-step-active"
                                        : "pm-plan-step"
                                  )
                                  .children(
                                    RingGlyph(h, {
                                      state:
                                        step.status === "done"
                                          ? "semantic"
                                          : step.status === "in_progress"
                                            ? "working"
                                            : step.status === "failed"
                                              ? "semantic"
                                              : "idle",
                                      tone:
                                        step.status === "done"
                                          ? "ok"
                                          : step.status === "failed"
                                            ? "alert"
                                            : undefined,
                                      size: 10,
                                      decorative: true
                                    }),
                                    h.span.class("pm-plan-step-title").children(step.title)
                                  )
                              )
                            )
                          : null
                      )
                  }
                  const inlineDiffPatch = item.fileDiff
                    ? engineFileDiffToUnifiedPatch(item.fileDiff)
                    : ""
                  const hasInlineDiff = inlineDiffPatch.trim().length > 0
                  const hasDetails = Boolean(
                    hasInlineDiff ||
                      summary.cleanOutput ||
                      (item.toolArgs && item.toolArgs.trim().length > 0)
                  )
                  const isExpanded = hasDetails && batchExpandMap.get(expandKey) === true
                  const detailCode =
                    summary.cleanOutput ??
                    (item.toolArgs && item.toolArgs.trim().length > 0
                      ? item.toolArgs.trim()
                      : undefined)
                  const itemDurationMs = item.durationMs ?? summary.durationMs
                  const isRunningTool = item.toolStatus === "running"
                  const liveSinceMs = isRunningTool
                    ? (item.startedAtMs ?? item.createdAtMs)
                    : undefined
                  const durationLabel =
                    isRunningTool && liveSinceMs !== undefined
                      ? formatLiveElapsedFromStart(liveSinceMs, transcriptNowMs)
                      : typeof itemDurationMs === "number" && itemDurationMs > 0
                        ? formatBatchElapsed(itemDurationMs)
                        : undefined
                  const durationNode = durationLabel
                    ? h.span
                        .class(
                          isRunningTool && liveSinceMs !== undefined
                            ? "pm-tool-duration pm-tool-duration-live"
                            : "pm-tool-duration"
                        )
                        .attrs({
                          ...(isRunningTool && liveSinceMs !== undefined
                            ? {
                                "data-live-since": String(liveSinceMs),
                                "data-testid": `tool-live-timer-${item.id}`
                              }
                            : {})
                        })
                        .children(durationLabel)
                    : null
                  return h.div
                    .key(item.id)
                    .class(isExpanded ? "pm-tool-block pm-tool-block-expanded" : "pm-tool-block")
                    .attrs({
                      "data-testid": "turn-tool",
                      "data-expanded": isExpanded ? "true" : "false"
                    })
                    .children(
                      h.div.class("pm-tool-head").children(
                        hasDetails
                          ? h.button
                              .class("pm-tool-row-btn")
                              .attrs({
                                type: "button",
                                "aria-expanded": isExpanded ? "true" : "false",
                                "data-testid": `tool-toggle-${item.id}`
                              })
                              .on(
                                "click",
                                MobileMsg.ToggleToolBatch({ batchId: expandKey })
                              )
                              .children(
                                renderToolCategoryGlyph(summary.primary, item.toolStatus),
                                h.span.class("pm-tool-verb").children(summary.primary),
                                summary.description
                                  ? h.span.class("pm-tool-desc").children(summary.description)
                                  : null,
                                !item.fileDiff &&
                                  summary.diffAdds !== undefined &&
                                  summary.diffDels !== undefined
                                  ? h.span.class("pm-tool-diff-inline").children(
                                      h.span
                                        .class("pm-tool-diff-add")
                                        .children(`+${summary.diffAdds}`),
                                      h.span
                                        .class("pm-tool-diff-del")
                                        .children(`-${summary.diffDels}`)
                                    )
                                  : null,
                                durationNode,
                                h.span
                                  .class("pm-tool-chevron")
                                  .attrs({ "aria-hidden": "true" })
                                  .children(isExpanded ? "▾" : "▸")
                              )
                          : h.div.class("pm-tool-head-main").children(
                              renderToolCategoryGlyph(summary.primary, item.toolStatus),
                              h.span.class("pm-tool-verb").children(summary.primary),
                              summary.description
                                ? h.span.class("pm-tool-desc").children(summary.description)
                                : null,
                              durationNode
                            ),
                        item.fileDiff
                          ? renderActionButton({
                              size: "xs",
                              className: "pm-diff-chip",
                              onClick: MobileMsg.OpenDiffDrawerRequested({
                                focusFile: item.fileDiff.file,
                                scope: "all"
                              }),
                              ariaLabel: "Inspect file diff",
                              testId: `tool-diff-chip-${item.id}`,
                              label: `+${item.fileDiff.additions} -${item.fileDiff.deletions}`
                            })
                          : null
                      ),
                      isExpanded && (hasInlineDiff || detailCode)
                        ? h.div
                            .class("pm-tool-detail")
                            .attrs({ "data-testid": `tool-detail-${item.id}` })
                            .children(
                              hasInlineDiff && item.fileDiff
                                ? DiffView(h, {
                                    path: item.fileDiff.file,
                                    status: item.fileDiff.status,
                                    additions: item.fileDiff.additions,
                                    deletions: item.fileDiff.deletions,
                                    patch: inlineDiffPatch,
                                    layout: "unified",
                                    showHeader: false,
                                    keyPrefix: `tool-inline-diff-${item.id}`,
                                    testId: `tool-diff-${item.id}`
                                  })
                                : CodeBlock(h, {
                                    language: summary.language,
                                    code: detailCode ?? "",
                                    showCopyButton: false,
                                    className: "pm-code"
                                  })
                            )
                        : null,
                      renderTranscriptAttachmentsRow(h, {
                        items: item.attachments ?? [],
                        hostId: model.activeHostId,
                        hosts,
                        keyPrefix: item.id
                      }),
                      model.activeSelectionKind === "live" &&
                        model.activeHostId &&
                        model.activeSessionId
                        ? renderPreviewTriggerBar(h, {
                            targets: extractLocalhostPreviewTargets(
                              item.toolOutput ?? item.text
                            ),
                            busyPort: model.openingPreviewPort,
                            onOpenTarget: (target) =>
                              MobileMsg.OpenPreviewRequested({
                                port: target.port,
                                path: target.path
                              })
                          })
                        : null
                    )
                }

                const transcriptNowMs = Date.now()
                const rendered: Array<ReturnType<typeof renderToolItem>> = []
                let runTools: Array<{
                  readonly id: string
                  readonly toolName: string
                  readonly status: "ok" | "running" | "error" | "pending" | "approval"
                  readonly startedAtMs?: number | undefined
                  readonly durationMs?: number | undefined
                  readonly label?: string | undefined
                  readonly fileDiff?: unknown | undefined
                  readonly diffAdds?: number | undefined
                  readonly diffDels?: number | undefined
                  readonly source: TranscriptItemView
                }> = []

                const renderWorkItem = (item: TranscriptItemView) =>
                  item.kind === "thinking" ? renderThinkingItem(item) : renderToolItem(item)

                const flushRun = (isFinalFlush: boolean) => {
                  if (runTools.length === 0) return
                  const entries = groupTurnWorkLog(runTools, transcriptNowMs)
                  const lastIdx = entries.length - 1
                  for (const [entryIdx, entry] of entries.entries()) {
                    if (entry.kind === "batch") {
                      const defaultOpen =
                        isFinalFlush &&
                        entryIdx === lastIdx &&
                        (rendered.length === 0 ||
                          model.activeStatus === "running" ||
                          isCatalogObservedActive)
                      const explicit = batchExpandMap.get(entry.batchId)
                      const expanded =
                        explicit !== undefined
                          ? explicit
                          : defaultOpen || isToolBatchExpanded(batchExpandMap, entry.batchId)
                      rendered.push(
                        renderToolCallBatch(h, {
                          entry,
                          expanded,
                          onToggle: (batchId) => MobileMsg.ToggleToolBatch({ batchId }),
                          renderItem: (t) =>
                            renderWorkItem(t.source) as unknown as Parameters<
                              typeof renderToolCallBatch<MobileMsg, typeof t>
                            >[1]["renderItem"] extends (item: typeof t) => infer R
                              ? R
                              : never
                        }) as unknown as ReturnType<typeof renderToolItem>
                      )
                    } else {
                      rendered.push(
                        renderWorkItem(entry.item.source) as unknown as ReturnType<
                          typeof renderToolItem
                        >
                      )
                    }
                  }
                  runTools = []
                }

                const visibleLimit =
                  model.transcriptVisibleLimit ?? DEFAULT_TRANSCRIPT_VISIBLE_LIMIT
                const hiddenEarlierCount = Math.max(0, transcriptItems.length - visibleLimit)
                const visibleTranscriptItems =
                  hiddenEarlierCount > 0
                    ? transcriptItems.slice(hiddenEarlierCount)
                    : transcriptItems
                if (hiddenEarlierCount > 0) {
                  rendered.push(
                    h.div
                      .key("load-earlier-wrap")
                      .class("pm-load-earlier-wrap")
                      .children(
                        h.button
                          .class("pm-load-earlier-btn")
                          .attrs({
                            type: "button",
                            "data-testid": "load-earlier-transcript-btn"
                          })
                          .on("click", MobileMsg.LoadEarlierTranscriptRequested())
                          .children(`Show earlier · ${hiddenEarlierCount} steps`)
                      ) as unknown as ReturnType<typeof renderToolItem>
                  )
                }

                for (const item of visibleTranscriptItems) {
                  if (item.kind === "tool") {
                    const toolSum = summarizeToolItem({
                      toolName: item.toolName,
                      text: item.text,
                      toolArgs: item.toolArgs,
                      toolOutput: item.toolOutput
                    })
                    if (toolSum.planChecklist) {
                      flushRun(false)
                      rendered.push(renderToolItem(item))
                      continue
                    }
                    runTools.push({
                      id: item.id,
                      toolName: item.toolName ?? "Tool",
                      status:
                        item.toolStatus === "running"
                          ? "running"
                          : item.toolStatus === "error"
                            ? "error"
                            : "ok",
                      startedAtMs: item.startedAtMs ?? item.createdAtMs,
                      durationMs: item.durationMs ?? toolSum.durationMs,
                      label: toolSum.description,
                      fileDiff: item.fileDiff,
                      diffAdds: toolSum.diffAdds,
                      diffDels: toolSum.diffDels,
                      source: item
                    })
                    continue
                  }
                  if (item.kind === "thinking") {
                    runTools.push({
                      id: item.id,
                      toolName: "Thinking",
                      status: "ok",
                      source: item
                    })
                    continue
                  }
                  if (item.kind === "user" && isSyntheticImportedContextMessage(item.text)) {
                    continue
                  }
                  flushRun(false)
                  if (item.kind === "user") {
                    const userBadges =
                      item.attachments ??
                      (model.activeSessionId
                        ? deliveredAttachmentsByPromptKey.get(
                            `${model.activeSessionId}::${item.text}`
                          )
                        : undefined) ??
                      []
                    const userActionKey = `user-actions:${item.id}`
                    const showUserActions = batchExpandMap.get(userActionKey) === true
                    const userClock = formatMessageClockTime(item.createdAtMs)
                    rendered.push(
                      h.div
                        .key(item.id)
                        .class("pm-turn-user-wrap")
                        .children(
                          h.div
                            .class("pm-turn-user")
                            .attrs({
                              "data-testid": "turn-user",
                              role: "button",
                              tabindex: "0",
                              "aria-expanded": showUserActions ? "true" : "false"
                            })
                            .on("click", MobileMsg.ToggleToolBatch({ batchId: userActionKey }))
                            .children(
                              h.div.class("pm-turn-user-stack").children(
                                h.span(item.text),
                                renderTranscriptAttachmentsRow(h, {
                                  items: userBadges,
                                  hostId: model.activeHostId,
                                  hosts,
                                  keyPrefix: item.id
                                })
                              )
                            ),
                          showUserActions
                            ? h.div
                                .class("pm-user-actions")
                                .attrs({ "data-testid": `user-actions-${item.id}` })
                                .children(
                                  userClock
                                    ? h.span.class("pm-turn-time").children(userClock)
                                    : null,
                                  h.button
                                    .class("pm-turn-copy-btn")
                                    .attrs({
                                      type: "button",
                                      "data-testid": `copy-user-btn-${item.id}`
                                    })
                                    .on(
                                      "click",
                                      MobileMsg.CopyAssistantMessageRequested({
                                        itemId: item.id,
                                        text: item.text
                                      })
                                    )
                                    .children(model.copiedAssistantId === item.id ? "Copied" : "Copy"),
                                  h.button
                                    .class("pm-turn-copy-btn")
                                    .attrs({
                                      type: "button",
                                      "data-testid": `reuse-user-btn-${item.id}`
                                    })
                                    .on(
                                      "click",
                                      MobileMsg.ReusePromptInComposerRequested({
                                        text: item.text
                                      })
                                    )
                                    .children("Reuse")
                                )
                            : null
                        ) as unknown as ReturnType<typeof renderToolItem>
                    )
                    continue
                  }
                  if (item.kind === "system") {
                    const sysExpandKey = `sys:${item.id}`
                    const hasDetail =
                      typeof item.detailText === "string" && item.detailText.trim().length > 0
                    const detailOpen = hasDetail && batchExpandMap.get(sysExpandKey) === true
                    const labelText =
                      item.text.trim() ||
                      (item.systemKind === "compaction" ? "Context compacted" : "System")
                    rendered.push(
                      h.div
                        .key(item.id)
                        .class("pm-compaction-wrap")
                        .attrs({
                          "data-testid":
                            item.systemKind === "compaction" ? "turn-compaction" : "turn-system",
                          "data-system-kind": item.systemKind ?? "notice"
                        })
                        .children(
                          h.div
                            .class("pm-compaction-divider")
                            .attrs({ role: "separator", "aria-label": labelText })
                            .children(
                              h.span.class("pm-compaction-line").attrs({ "aria-hidden": "true" }),
                              hasDetail
                                ? h.button
                                    .class("pm-compaction-label")
                                    .attrs({
                                      type: "button",
                                      "aria-expanded": detailOpen ? "true" : "false",
                                      "data-testid": `compaction-toggle-${item.id}`
                                    })
                                    .on("click", MobileMsg.ToggleToolBatch({ batchId: sysExpandKey }))
                                    .children(
                                      h.span(labelText),
                                      h.span
                                        .class("pm-tool-chevron")
                                        .attrs({ "aria-hidden": "true" })
                                        .children(detailOpen ? "▾" : "▸")
                                    )
                                : h.span.class("pm-compaction-label").children(labelText),
                              h.span.class("pm-compaction-line").attrs({ "aria-hidden": "true" })
                            ),
                          detailOpen && item.detailText
                            ? h.div
                                .class("pm-compaction-detail")
                                .attrs({ "data-testid": `compaction-detail-${item.id}` })
                                .children(item.detailText)
                            : null
                        ) as unknown as ReturnType<typeof renderToolItem>
                    )
                    continue
                  }
                  if (item.kind === "error") {
                    if ((model.dismissedErrorIds ?? []).includes(item.id)) {
                      continue
                    }
                    rendered.push(
                      renderActionableErrorCard(h, {
                        key: item.id,
                        rawText: item.text,
                        detailsExpanded: (model.expandedErrorIds ?? []).includes(item.id),
                        onToggleDetails: MobileMsg.ToggleErrorDetails({ errorId: item.id }),
                        onRetry: MobileMsg.RetryLastTurnRequested(),
                        onDismiss: MobileMsg.DismissErrorItem({ errorId: item.id }),
                        onArchive:
                          !isZeratulMode && model.activeSelectionKind === "live"
                            ? MobileMsg.ArchiveActiveSessionRequested()
                            : undefined,
                        testId: `turn-error-card-${item.id}`
                      }) as unknown as ReturnType<typeof renderToolItem>
                    )
                    continue
                  }
                  const assistantClock = formatMessageClockTime(item.createdAtMs)
                  rendered.push(
                    h.div
                      .key(item.id)
                      .class("pm-turn-assistant")
                      .attrs({
                        "data-testid": "turn-assistant",
                        style: "min-width: 0; max-width: 100%; overflow-x: auto;"
                      })
                      .children(
                        MarkdownView(h, {
                          content: mendStreamingMarkdown(item.text, item.streaming === true),
                          className: "oa-ai-prose pm-turn-markdown",
                          streaming: item.streaming === true,
                          copyKey: item.id,
                          copyLabel: "Copy",
                          copiedLabel: "Copied"
                        }),
                        item.streaming !== true && item.text.trim().length > 0
                          ? h.div.class("pm-turn-actions").children(
                              assistantClock
                                ? h.span.class("pm-turn-time").children(assistantClock)
                                : null,
                              h.button
                                .class("pm-turn-copy-btn")
                                .attrs({
                                  type: "button",
                                  "aria-label": "Copy reply",
                                  "data-testid": `copy-assistant-btn-${item.id}`
                                })
                                .on(
                                  "click",
                                  MobileMsg.CopyAssistantMessageRequested({
                                    itemId: item.id,
                                    text: item.text
                                  })
                                )
                                .children(model.copiedAssistantId === item.id ? "Copied" : "Copy")
                            )
                          : null,
                        !isZeratulMode &&
                          model.activeSelectionKind === "live" &&
                          model.activeHostId &&
                          model.activeSessionId
                          ? renderPreviewTriggerBar(h, {
                              targets: extractLocalhostPreviewTargets(item.text),
                              busyPort: model.openingPreviewPort,
                              onOpenTarget: (target) =>
                                MobileMsg.OpenPreviewRequested({
                                  port: target.port,
                                  path: target.path
                                })
                            })
                          : null
                      )
                  )
                }
                flushRun(true)
                return rendered
              })(),
              ...queuedOutboxItems.map((q) => {
                const queuedBadges: ReadonlyArray<TranscriptAttachmentBadge> = q.attachments.map(
                  (att) => ({
                    id: att.id,
                    kind: att.mediaType.startsWith("image/") ? "image" : "file",
                    fileName: att.fileName,
                    mediaType: att.mediaType,
                    ...(att.mediaType.startsWith("image/")
                      ? { dataUrl: `data:${att.mediaType};base64,${att.base64Data}` }
                      : {})
                  })
                )
                return h.div
                  .key(`outbox-${q.clientMessageId}`)
                  .class("pm-turn-user")
                  .attrs({ "data-testid": "turn-outbox" })
                  .children(
                    RingGlyph(h, { state: "working", size: 10, decorative: true }),
                    h.div.class("pm-turn-user-stack").children(
                      h.span(q.prompt || q.attachments[0]?.fileName || "Shared item"),
                      h.span
                        .class("pm-status-line")
                        .children(q.status === "failed" ? "Retry needed" : "Queued"),
                      renderTranscriptAttachmentsRow(h, {
                        items: queuedBadges,
                        hostId: q.hostId,
                        hosts,
                        keyPrefix: `outbox-${q.clientMessageId}`
                      })
                    )
                  )
              }),
              model.sendingPrompt &&
              (model.pendingUserPrompt?.trim().length ?? 0) > 0 &&
              queuedOutboxItems.length === 0
                ? h.div
                    .key("pending-user-prompt")
                    .class("pm-turn-user")
                    .attrs({ "data-testid": "turn-pending-send" })
                    .children(
                      h.div.class("pm-turn-user-stack").children(
                        h.span(model.pendingUserPrompt ?? ""),
                        h.span
                          .class("pm-status-line")
                          .attrs({ style: "gap:6px" })
                          .children(
                            RingGlyph(h, { state: "working", size: 10, decorative: true }),
                            h.span(
                              isZeratulMode
                                ? "Thinking…"
                                : model.activeModel === PSIONIC_ZERATUL_MODEL_ID
                                  ? "Starting Zeratul…"
                                  : "Sending…"
                            )
                          )
                      )
                    )
                : null,
              (() => {
                if (model.activeStatus !== "running" || activeApprovals.length > 0) {
                  return null
                }
                const lastItem = transcriptItems[transcriptItems.length - 1]
                const hasStreamingAssistantText =
                  lastItem?.kind === "assistant" &&
                  lastItem.streaming === true &&
                  lastItem.text.trim().length > 0
                if (hasStreamingAssistantText) {
                  return null
                }
                const activityLabel = isZeratulMode
                  ? formatZeratulWorkingLabel(model.activeTurnActivity)
                  : model.activeTurnActivity?.trim() ||
                    (model.activeModel === PSIONIC_ZERATUL_MODEL_ID
                      ? model.activeZeratulStatus
                        ? `Zeratul · ${model.activeZeratulStatus} · Thinking…`
                        : "Zeratul · Thinking…"
                      : "Thinking…")
                return h.div
                  .key("turn-live-working-indicator")
                  .class("pm-status-line")
                  .attrs({
                    "data-testid": "turn-working-indicator",
                    style: "padding:6px 4px 10px 4px;gap:8px;color:var(--oa-ink-secondary)"
                  })
                  .children(
                    RingGlyph(h, { state: "working", size: 12, decorative: true }),
                    h.span(activityLabel)
                  )
              })(),
              transcriptItems.length === 0 &&
              queuedOutboxItems.length === 0 &&
              !model.sendingPrompt &&
              model.activeStatus !== "running"
                ? isZeratulMode
                  ? h.div
                      .class("pm-zmode-empty")
                      .attrs({ "data-testid": "zeratul-empty-state" })
                      .children(
                        h.span.class("pm-zmode-empty-text").children(ZERATUL_EMPTY_STATE_COPY)
                      )
                  : h.div.class("pm-status-line").children(
                      RingGlyph(h, { state: "idle", size: 10, decorative: true }),
                      h.span("Ready for your prompt.")
                    )
                : null
            ),
          !model.followingTail || (!isZeratulMode && composerCollapsed)
            ? h.div
                .key("thread-floating-controls")
                .class(
                  !isZeratulMode && composerCollapsed
                    ? "pm-thread-floating-controls pm-thread-floating-controls-bottom"
                    : "pm-thread-floating-controls pm-thread-floating-controls-above-composer"
                )
                .children(
                  !model.followingTail
                    ? h.button
                        .key("jump-latest-btn")
                        .class(
                          (model.unreadBelowCount ?? 0) > 0
                            ? "pm-mini-pill pm-mini-pill-accent"
                            : "pm-mini-pill"
                        )
                        .attrs({
                          type: "button",
                          "data-testid": "jump-latest-btn",
                          "aria-label": "Jump to latest"
                        })
                        .on("click", MobileMsg.JumpToLatestRequested())
                        .children(
                          (model.unreadBelowCount ?? 0) > 0
                            ? `↓ ${model.unreadBelowCount} new`
                            : "↓ Latest"
                        )
                    : null,
                  !isZeratulMode && composerCollapsed
                    ? h.button
                        .key("expand-composer-btn")
                        .class("pm-mini-pill pm-mini-pill-accent")
                        .attrs({
                          type: "button",
                          "data-testid": "expand-composer-btn",
                          "aria-label": "Expand message input"
                        })
                        .on("click", MobileMsg.ExpandComposerRequested())
                        .children("+")
                    : !isZeratulMode && model.composerForceExpanded === true && !model.followingTail
                      ? h.button
                          .key("collapse-composer-btn")
                          .class("pm-mini-pill")
                          .attrs({
                            type: "button",
                            "data-testid": "collapse-composer-btn",
                            "aria-label": "Hide message input"
                          })
                          .on("click", MobileMsg.CollapseComposerRequested())
                          .children("⌄")
                      : null
                )
            : null,
          isZeratulMode
            ? renderZeratulComposer(h, {
                draft: model.composerDraft ?? "",
                isStreaming: model.activeStatus === "running",
                disabled: hosts.length === 0,
                canSend:
                  (model.composerDraft ?? "").trim().length > 0 ||
                  (typeof document !== "undefined" &&
                    Boolean(
                      (
                        document.getElementById("pm-composer-input") as HTMLTextAreaElement | null
                      )?.value?.trim()
                    )),
                voiceSnapshot: model.zeratulVoiceSnapshot as VoiceDictationViewSnapshot | undefined,
                onInput: (value, cursorOffset) =>
                  MobileMsg.ComposerDraftUpdated({ value, cursorOffset }),
                onKeyDown: (ev) =>
                  ev.key === "Enter" && !ev.shift && !ev.composing
                    ? MobileMsg.SubmitComposerRequested()
                    : undefined,
                onSend: MobileMsg.SubmitComposerRequested(),
                onStop: MobileMsg.AbortTurnRequested(),
                onMicPointerDown: (clientX) => MobileMsg.ZeratulMicPointerDown({ clientX }),
                onMicPointerMove: (clientX) => MobileMsg.ZeratulMicPointerMove({ clientX }),
                onMicPointerUp: MobileMsg.ZeratulMicPointerUp(),
                onMicClick: MobileMsg.ZeratulMicClicked(),
                onFinishDictation: MobileMsg.ZeratulFinishDictationRequested(),
                onCancelDictation: MobileMsg.ZeratulCancelDictationRequested(),
                onUndoDictation: MobileMsg.ZeratulUndoDictationRequested()
              })
            : h.div
                .key("composer-dock")
            .class(
              composerCollapsed
                ? "pm-composer-dock pm-composer-dock-collapsed"
                : "pm-composer-dock"
            )
            .attrs({
              "data-testid": "composer-dock",
              "data-collapsed": composerCollapsed ? "true" : "false"
            })
            .children(
              renderSubagentStatusBar(h, {
                tasks: (model.subagents as ReadonlyArray<SubagentTaskSummary> | undefined) ?? [],
                onOpen: MobileMsg.OpenSubagentDrawer()
              }),
              renderQueuedFollowUpsStrip(h, {
                items: queuedOutboxItems,
                expanded: model.queuedExpanded ?? false,
                onToggleExpand: MobileMsg.ToggleQueuedExpanded(),
                onEdit: (clientMessageId) =>
                  MobileMsg.EditQueuedFollowUp({ clientMessageId }),
                onSteerNow: (clientMessageId) =>
                  MobileMsg.SteerQueuedFollowUp({ clientMessageId }),
                onReorder: (orderedIds) => MobileMsg.ReorderQueuedFollowUps({ orderedIds }),
                onRemove: (clientMessageId) =>
                  MobileMsg.RemoveQueuedFollowUp({ clientMessageId })
              }),
              (() => {
                const errs =
                  (model.previewErrors as ReadonlyArray<PreviewRuntimeErrorEntry> | undefined) ?? []
                const latestErr = errs[errs.length - 1]
                return latestErr
                  ? renderPreviewErrorBar(h, {
                      entry: latestErr,
                      errorCount: errs.length,
                      onSendToChat: (entry) =>
                        MobileMsg.SendPreviewErrorToChat({
                          message: entry.message,
                          stack: entry.stack
                        }),
                      onDismiss: () => MobileMsg.DismissPreviewErrorBar()
                    })
                  : null
              })(),
              renderDiffReviewChips(h, {
                comments: diffReview.comments,
                onRemove: (commentId) => MobileMsg.DeleteDiffReviewCommentRequested({ commentId }),
                onEdit: (commentId) => MobileMsg.EditDiffReviewCommentRequested({ commentId }),
                onSendReview: () => MobileMsg.SendDiffReviewRequested()
              }),
              renderMobileComposerBar(h, {
                draft: model.composerDraft ?? "",
                placeholder:
                  model.activeSelectionKind === "catalog"
                    ? isCatalogObservedActive
                      ? "Fork to continue…"
                      : "Resume or fork…"
                    : "Ask anything",
                selectedModel: model.activeModel,
                daemonModels: model.availableModels,
                reasoningEffort: model.activeReasoningEffort,
                permissionMode: model.activePermissionMode,
                isStreaming: model.activeStatus === "running",
                voiceActive: Boolean(
                  (model.voiceState as MobileVoiceDuplexState | undefined)?.active
                ),
                disabled: hosts.length === 0 && !cloudAccount.loggedIn,
                attachDisabled:
                  hosts.length === 0 ||
                  model.activeSelectionKind === "cloud_mirror" ||
                  model.activeSelectionKind === "cloud_sandbox",
                canSend:
                  (model.composerDraft ?? "").trim().length > 0 ||
                  draftAttachments.length > 0 ||
                  (typeof document !== "undefined" &&
                    Boolean(
                      (
                        document.getElementById("pm-composer-input") as HTMLTextAreaElement | null
                      )?.value?.trim()
                    )),
                chips: renderComposerAttachmentChips(h, {
                  attachments: draftAttachments,
                  onRemove: (attachmentId) => MobileMsg.RemoveDraftAttachment({ attachmentId })
                }) as unknown as Parameters<typeof renderMobileComposerBar<MobileMsg>>[1]["chips"],
                autocompletePopover: renderComposerAutocompletePopover(h, {
                  items: autocompleteItems,
                  activeIndex: model.autocompleteIndex,
                  onSelectIndex: (index) => MobileMsg.ApplyAutocompleteSelection({ index })
                }) as unknown as Parameters<
                  typeof renderMobileComposerBar<MobileMsg>
                >[1]["autocompletePopover"],
                onInput: (value, cursorOffset) =>
                  MobileMsg.ComposerDraftUpdated({ value, cursorOffset }),
                onKeyDown: (ev) => {
                  if (autocompleteItems.length > 0) {
                    if (ev.key === "ArrowDown") {
                      return MobileMsg.MoveAutocompleteSelection({ delta: 1 })
                    }
                    if (ev.key === "ArrowUp") {
                      return MobileMsg.MoveAutocompleteSelection({ delta: -1 })
                    }
                    if (ev.key === "Tab" || (ev.key === "Enter" && !ev.shift && !ev.composing)) {
                      return MobileMsg.ApplyAutocompleteSelection({
                        index: model.autocompleteIndex
                      })
                    }
                    if (ev.key === "Escape") {
                      return MobileMsg.DismissAutocomplete()
                    }
                  }
                  return ev.key === "Enter" && !ev.shift && !ev.composing
                    ? MobileMsg.SubmitComposerRequested()
                    : undefined
                },
                onAttach: MobileMsg.OpenAttachSheetRequested(),
                onMention: MobileMsg.ComposerMentionTriggered(),
                onOpenModelPicker: MobileMsg.OpenModelPickerRequested(),
                onCyclePermissionMode: (nextUi) =>
                  MobileMsg.CycleComposerPermissionMode({ nextUi }),
                onToggleVoice: MobileMsg.OpenVoiceSheetRequested(),
                onSend: MobileMsg.SubmitComposerRequested(),
                onStop: MobileMsg.AbortTurnRequested(),
                textareaId: "pm-composer-input",
                testId: "composer-shell",
                inputTestId: "composer-input",
                sendTestId: "composer-send-btn",
                attachTestId: "composer-attach-btn",
                voiceTestId: "composer-voice-btn",
                sendVariant:
                  activeApprovals.length > 0 ||
                  model.activeSelectionKind === "catalog" ||
                  model.activeSelectionKind === "cloud_mirror" ||
                  anyModalOpen
                    ? "ghost"
                    : undefined
              })
            )
        )
    }

    const inspectedHost =
      hosts.find((host) => host.hostId === model.inspectedHostId) ?? hosts[0]

    const renderConfirmHostCard = (preview: PendingPairPreview) =>
      ArcadeFrame(h, {
        key: "confirm-host-frame",
        internalSquareSize: 16,
        className: "pm-arcade-panel",
        testId: "pair-confirm-card",
        children: [
          h.div.class("pm-panel-head").children(
            h.h2.class("pm-panel-title").children("Confirm host"),
            RingGlyph(h, { state: "semantic", tone: "warn", size: 10, decorative: true })
          ),
          RowList(h, {
            label: "Pair details",
            dividers: true,
            children: [
              Row(h, {
                key: "p-name",
                size: "settings",
                pair: { primary: "Host", muted: preview.sanitizedName }
              }),
              Row(h, {
                key: "p-auth",
                size: "settings",
                pair: { primary: "Address", muted: preview.authority }
              }),
              ...(preview.confirmationCode
                ? [
                    Row(h, {
                      key: "p-code",
                      size: "settings",
                      pair: {
                        primary: "Code",
                        muted: preview.confirmationCode
                      }
                    })
                  ]
                : [])
            ]
          }),
          h.div.class("pm-actions-row").children(
            renderActionButton({
              primary: !anyModalOpen,
              loading: model.pairingBusy,
              onClick: MobileMsg.ConfirmPairRequested(),
              testId: "confirm-pair-btn",
              label: "Pair host"
            }),
            renderActionButton({
              disabled: model.pairingBusy,
              onClick: MobileMsg.PairPreviewCanceled(),
              testId: "cancel-pair-btn",
              label: "Cancel"
            })
          )
        ]
      })

    const renderDirectLinkForm = () =>
      h.div
        .class("pm-gate-link-row")
        .attrs({ "data-testid": "pair-form" })
        .children(
          h.input
            .id("pm-pair-input")
            .class("pm-pair-input")
            .attrs({
              type: "url",
              placeholder: "Paste pair link",
              "aria-label": "Pair link",
              "data-testid": "pair-uri-input"
            })
            .on("keydown", (ev) =>
              ev.key === "Enter" ? MobileMsg.PairUriSubmitted() : undefined
            ),
          renderActionButton({
            loading: model.pairingBusy && pendingPreview === undefined,
            onClick: MobileMsg.PairUriSubmitted(),
            testId: "preview-pair-btn",
            label: "Connect"
          })
        )

    const renderLanSection = () =>
      renderLanDiscoverySection(h, {
        discoveredHosts: model.lanDiscoveredHosts as ReadonlyArray<DiscoveredLanHost>,
        scanning: model.lanScanning,
        pairingBusy: model.pairingBusy,
        selectedServerId: model.lanSelectedServerId,
        onScanRequested: MobileMsg.DiscoverLanRequested(),
        onSelectHost: (serverId) => MobileMsg.SelectDiscoveredLanHost({ serverId }),
        onCancelSelect: MobileMsg.CancelDiscoveredLanHost(),
        onSubmitCode: (host) => MobileMsg.SubmitDiscoveredLanCode({ url: host.url })
      })

    const renderPairingGate = () =>
      h.section
        .class("pm-gate-pane")
        .attrs({ "data-testid": "pairing-gate" })
        .children(
          h.div.class("pm-gate-center").children(
            pendingPreview !== undefined
              ? h.div.class("pm-gate-stack").children(
                  renderConfirmHostCard(pendingPreview),
                  model.errorNotice
                    ? h.div
                        .class("pm-status-line pm-status-alert")
                        .attrs({ "data-testid": "error-banner" })
                        .children(model.errorNotice)
                    : null
                )
              : h.div
                  .key("gate-card-frame")
                  .class("pm-gate-stack")
                  .attrs({ "data-testid": "pairing-gate-frame" })
                  .children(
                    h.div.class("pm-gate-hero").children(
                      h.div.class("pm-gate-emblem").attrs({ "aria-hidden": "true" }).children(
                        h.svg
                          .attrs({
                            width: "22",
                            height: "22",
                            viewBox: "0 0 24 24",
                            fill: "none",
                            stroke: "currentColor",
                            "stroke-width": "1.8",
                            "stroke-linecap": "round",
                            "stroke-linejoin": "round"
                          })
                          .children(
                            h.rect.attrs({ x: "3", y: "3", width: "7", height: "7", rx: "1.5" }),
                            h.rect.attrs({ x: "14", y: "3", width: "7", height: "7", rx: "1.5" }),
                            h.rect.attrs({ x: "3", y: "14", width: "7", height: "7", rx: "1.5" }),
                            h.path.attrs({ d: "M14 14h3v3h-3zM20 14v3M14 20h6M20 20h0" })
                          )
                      ),
                      h.h2.class("pm-gate-heading").children("Pair"),
                      h.p
                        .class("pm-gate-subtitle")
                        .children("Run on your Mac, then scan the QR code")
                    ),
                    h.div.class("pm-gate-card").children(
                      h.div
                        .class("pm-pair-cmd-row")
                        .attrs({ "data-testid": "pair-cmd-block" })
                        .children(
                          h.div.class("pm-pair-cmd-left").children(
                            h.span.class("pm-pair-cmd-prompt").attrs({ "aria-hidden": "true" }).children("$"),
                            h.code.class("pm-pair-cmd-code").children("psi pair")
                          ),
                          ArcadeCopyButton(h, {
                            text: "psi pair",
                            ariaLabel: "Copy command",
                            testId: "copy-pair-cmd-btn"
                          })
                        ),
                      renderActionButton({
                        primary: true,
                        block: true,
                        disabled: model.pairingBusy,
                        onClick: MobileMsg.ScanQrRequested(),
                        testId: "scan-qr-btn",
                        label: "Scan QR"
                      }),
                      h.div.class("pm-gate-divider").children(
                        h.span.children("or connect manually")
                      ),
                      renderDirectLinkForm(),
                      renderLanSection()
                    ),
                    h.div.class("pm-gate-offline-card").children(
                      h.div.class("pm-gate-offline-head").children(
                        h.span.class("pm-gate-offline-title").children("On-device"),
                        h.span.class("pm-zealot-state-pill").children("Offline ready")
                      ),
                      h.div
                        .class("pm-gate-offline-sub")
                        .children("Zealot 96M + Zeratul 10-file burst locally"),
                      renderActionButton({
                        block: true,
                        onClick: MobileMsg.OpenUnpairedGymRequested(),
                        testId: "open-zealot-gym-btn",
                        label: "Zealot Gym"
                      }),
                      renderActionButton({
                        block: true,
                        onClick: MobileMsg.OpenCoalesceOnboardingRequested(),
                        testId: "open-coalesce-onboarding-btn",
                        label: "Setup options"
                      })
                    ),
                    model.errorNotice
                      ? h.div
                          .class("pm-status-line pm-status-alert")
                          .attrs({ "data-testid": "error-banner" })
                          .children(model.errorNotice)
                      : null
                  )
          )
        )

    const renderHosts = () =>
      h.section
        .class("pm-pane")
        .attrs({ "data-testid": "hosts-pane" })
        .children(
          pendingPreview !== undefined
            ? renderConfirmHostCard(pendingPreview)
            : ArcadeFrame(h, {
                key: "hosts-pair-frame",
                alwaysShowBackground: true,
                internalSquareSize: 12,
                className: "pm-arcade-panel",
                testId: "hosts-pair-frame",
                children: h.div.class("pm-pair-bar").children(
                  renderActionButton({
                    primary: !anyModalOpen,
                    block: true,
                    disabled: model.pairingBusy,
                    onClick: MobileMsg.ScanQrRequested(),
                    testId: "scan-qr-btn",
                    label: "Scan QR"
                  }),
                  renderDirectLinkForm(),
                  renderLanSection()
                )
              }),
          renderCloudAccountSection(h, {
            account: cloudAccount,
            authBusy: model.cloudAuthBusy,
            advancedOpen: model.cloudAdvancedOpen,
            mirroredCount: mirroredSessions.length,
            sandboxCount: cloudSandboxSessions.length,
            primaryLogin: false,
            showAdvanced: true,
            onLogin: MobileMsg.CloudLoginRequested(),
            onLogout: MobileMsg.CloudLogoutRequested(),
            onToggleAdvanced: (open) => MobileMsg.ToggleCloudAdvanced({ open })
          }),
          hosts.length > 0
            ? renderHudSection(
                "Paired computers",
                RowList(h, {
                  label: "Paired computers",
                  dividers: true,
                  testId: "paired-hosts-list",
                  children: hosts.map((host) =>
                    Row(h, {
                      key: `host-${host.hostId}`,
                      size: "settings",
                      selected: inspectedHost?.hostId === host.hostId,
                      ring:
                        host.reachability === "connected"
                          ? { state: "semantic", tone: "ok", size: 10 }
                          : host.reachability === "reconnecting"
                            ? { state: "working", size: 10 }
                            : { state: "semantic", tone: "alert", size: 10 },
                      pair: {
                        primary: host.displayName,
                        muted: formatHostRouteSummary(host)
                      },
                      subtitle: host.authority,
                      onSelect: MobileMsg.InspectHost({ hostId: host.hostId }),
                      mainTestId: `select-host-${host.hostId}`
                    })
                  )
                })
              )
            : null,
          inspectedHost !== undefined
            ? ArcadeFrame(h, {
                key: `inspector-${inspectedHost.hostId}`,
                alwaysShowBackground: true,
                internalSquareSize: 12,
                className: "pm-arcade-panel",
                testId: "host-inspector",
                children: [
                  InlinePair(h, {
                    primary: inspectedHost.displayName,
                    muted: formatHostRouteSummary(inspectedHost)
                  }),
                  h.div.class("pm-actions-row").children(
                    renderActionButton({
                      size: "sm",
                      onClick: MobileMsg.RaceHostsRequested({ hostId: inspectedHost.hostId }),
                      testId: "race-host-btn",
                      label: "Race routes"
                    }),
                    renderActionButton({
                      size: "sm",
                      onClick: MobileMsg.DiagnoseHostRequested({ hostId: inspectedHost.hostId }),
                      testId: "diagnose-host-btn",
                      label: "Diagnose"
                    }),
                    renderActionButton({
                      size: "sm",
                      onClick: MobileMsg.RemoveHostRequested({ hostId: inspectedHost.hostId }),
                      testId: "remove-host-btn",
                      label: "Remove"
                    })
                  ),
                  onboardingState.remoteQuickstart &&
                  onboardingState.remoteQuickstart.hostId === inspectedHost.hostId
                    ? renderRemoteHostQuickstartRail(h, {
                        view: onboardingState.remoteQuickstart,
                        onStartQuickstart: MobileMsg.RemoteQuickstartRequested({
                          hostId: inspectedHost.hostId,
                          hostName: inspectedHost.displayName
                        }),
                        onPauseJob: (jobId) =>
                          MobileMsg.RemoteQuickstartJobActionRequested({
                            hostId: inspectedHost.hostId,
                            hostName: inspectedHost.displayName,
                            jobId,
                            action: "pause"
                          }),
                        onResumeJob: (jobId) =>
                          MobileMsg.RemoteQuickstartJobActionRequested({
                            hostId: inspectedHost.hostId,
                            hostName: inspectedHost.displayName,
                            jobId,
                            action: "resume"
                          }),
                        onEjectModel: MobileMsg.RemoteQuickstartEjectRequested({
                          hostId: inspectedHost.hostId,
                          hostName: inspectedHost.displayName
                        })
                      })
                    : null,
                  doctor && doctor.hostId === inspectedHost.hostId
                    ? RowList(h, {
                        label: "Doctor report",
                        dividers: true,
                        testId: "doctor-report-rows",
                        children: [
                          Row(h, {
                            key: "doc-net",
                            size: "settings",
                            pair: { primary: "Network", muted: doctor.networkType }
                          }),
                          Row(h, {
                            key: "doc-vpn",
                            size: "settings",
                            pair: { primary: "VPN", muted: doctor.vpnActive ? "Active" : "None" }
                          }),
                          ...doctor.probes.map((probe, idx) =>
                            Row(h, {
                              key: `probe-${idx}`,
                              size: "settings",
                              ring:
                                probe.status === "ok"
                                  ? { state: "semantic", tone: "ok", size: 10 }
                                  : { state: "semantic", tone: "alert", size: 10 },
                              pair: {
                                primary: formatRouteKind(probe.kind),
                                muted:
                                  probe.rttMs !== undefined
                                    ? `${probe.rttMs}ms`
                                    : probe.status
                              },
                              subtitle: probe.detail
                            })
                          )
                        ]
                      })
                    : null,
                  hostResources || hostScheduledTasks.length > 0
                    ? renderHostHealthPanel(h, {
                        resources: hostResources,
                        scheduledTasks: hostScheduledTasks,
                        nowMs: Date.now(),
                        evictingCaches: model.hostEvictingCaches ?? false,
                        advancedOpen: model.hostHealthAdvancedOpen ?? false,
                        onEvictIdleCaches: MobileMsg.EvictHostIdleCachesRequested(),
                        onToggleAdvanced: (open) => MobileMsg.ToggleHostHealthAdvanced({ open }),
                        onToggleTask: (taskId) => MobileMsg.ToggleScheduledTask({ taskId }),
                        onRunTask: (taskId) => MobileMsg.RunScheduledTask({ taskId }),
                        onApproveTask: (taskId) => MobileMsg.ApproveScheduledTask({ taskId })
                      })
                    : null
                ]
              })
            : null,
          h.div
            .class("pm-ota-row")
            .attrs({ "data-testid": "hosts-ota-row" })
            .children(
              h.div.class("pm-ota-row-meta").children(
                RingGlyph(h, {
                  state:
                    model.otaChecking === true || model.otaApplying === true
                      ? "working"
                      : otaHasStagedUpdate
                        ? "semantic"
                        : "idle",
                  tone: otaHasStagedUpdate ? "ok" : undefined,
                  size: 10,
                  decorative: true
                }),
                InlinePair(h, {
                  primary: "Updates",
                  muted:
                    otaHasStagedUpdate && otaStatus && model.otaAutoUpdateDev !== true
                      ? `Update ready · gen ${otaStatus.stagedGeneration}`
                      : model.otaChecking === true
                        ? `Checking… · gen ${otaDisplayGen}`
                        : model.otaAutoUpdateDev === true
                          ? `Auto 5s · gen ${otaDisplayGen}`
                          : `Up to date · gen ${otaDisplayGen}`
                })
              ),
              h.div.class("pm-thread-bar-actions").children(
                renderActionButton({
                  size: "sm",
                  selected: model.otaAutoUpdateDev === true,
                  onClick: MobileMsg.ToggleDevAutoOtaRequested(),
                  testId: "hosts-ota-auto-btn",
                  label: model.otaAutoUpdateDev === true ? "Auto 5s" : "Manual"
                }),
                renderActionButton({
                  size: "sm",
                  loading: otaHasStagedUpdate
                    ? model.otaApplying === true
                    : model.otaChecking === true,
                  onClick: otaHasStagedUpdate
                    ? MobileMsg.OtaApplyRequested()
                    : MobileMsg.OtaCheckRequested({ silent: false }),
                  testId: "hosts-ota-action-btn",
                  label: otaHasStagedUpdate ? "Reload" : "Check"
                })
              )
            )
        )

    const renderZealotGym = (withBack?: boolean) => {
      const liveModels = liveSessions
        .map((s) => s.model)
        .filter((m) => typeof m === "string" && m.trim().length > 0)
      const mergedAvailableModels = [...new Set([...model.availableModels, ...liveModels])]
      return renderZealotGymPane(h, {
        gym: zealotGym,
        pairedHosts: hosts,
        availableModels: mergedAvailableModels,
        activeModel: model.activeModel,
        onSelectSubView: (subView) => MobileMsg.ZealotSelectSubView({ subView }),
        onSelectBackend: (backend) => MobileMsg.ZealotSelectBackend({ backend }),
        onDownload: MobileMsg.ZealotDownloadRequested(),
        onLoad: MobileMsg.ZealotLoadRequested(),
        onUnload: MobileMsg.ZealotUnloadRequested(),
        onDelete: MobileMsg.ZealotDeleteRequested(),
        onRunLeakDrill: MobileMsg.ZealotLeakDrillRequested(),
        onSelectPlaygroundPreset: (presetId) =>
          MobileMsg.ZealotSelectPlaygroundPreset({ presetId }),
        onSelectLayer1Override: (override) =>
          MobileMsg.ZealotSelectLayer1Override({ override }),
        onRunProbe: MobileMsg.ZealotRunProbeRequested({ shuffleNext: false }),
        onShuffleCandidates: MobileMsg.ZealotRunProbeRequested({ shuffleNext: true }),
        onSelectRedactPreset: (presetId) =>
          MobileMsg.ZealotSelectRedactPreset({ presetId }),
        onPasteRedact: MobileMsg.ZealotPasteRedactRequested(),
        onRunRedact: MobileMsg.ZealotRunRedactRequested(),
        onRunBench: MobileMsg.ZealotRunBenchRequested(),
        onRunMaxSpeed: MobileMsg.ZealotRunMaxSpeedRequested(),
        onExportReceipt: MobileMsg.ZealotExportReceiptRequested(),
        onSelectZeratulMode: (mode) => MobileMsg.ZeratulSelectMode({ mode }),
        onSelectZeratulPack: (packId) => MobileMsg.ZeratulSelectPack({ packId }),
        onRunZeratulBurst: MobileMsg.ZeratulRunBurstRequested(),
        onApplyZeratulGuards: MobileMsg.ZeratulApplyGuardsRequested(),
        onToggleZeratulMicroContext: MobileMsg.ZeratulToggleMicroContextRequested(),
        onToggleZeratulFile: (fileId) => MobileMsg.ZeratulToggleFileRequested({ fileId }),
        onSelectZeratulIssuePreset: (presetId) =>
          MobileMsg.ZeratulSelectIssuePreset({ presetId }),
        onSelectZeratulHost: (hostId) => MobileMsg.ZeratulSelectHost({ hostId }),
        onSelectZeratulModel: (modelId) => MobileMsg.ZeratulSelectModel({ modelId }),
        onRunZeratulDemo: MobileMsg.ZeratulDemoRunRequested(),
        onToggleZeratulDemoBrief: MobileMsg.ZeratulDemoToggleBriefRequested(),
        onToggleZeratulDemoDiff: MobileMsg.ZeratulDemoToggleDiffRequested(),
        onOpenZeratulThread: (hostId, sessionId) =>
          MobileMsg.OpenLiveSession({ hostId, sessionId }),
        onBack: withBack ? MobileMsg.CloseUnpairedGymRequested() : undefined
      })
    }

    const renderZeratulPairScreen = () =>
      h.section
        .class("pm-zmode-pair-pane")
        .attrs({ "data-testid": "pairing-gate" })
        .children(
          pendingPreview !== undefined
            ? h.div.class("pm-zmode-pair-stack").children(
                renderConfirmHostCard(pendingPreview),
                model.errorNotice
                  ? h.div
                      .class("pm-status-line pm-status-alert")
                      .attrs({ "data-testid": "error-banner" })
                      .children(model.errorNotice)
                  : null
              )
            : h.div
                .key("zmode-pair-frame")
                .class("pm-zmode-pair-stack")
                .attrs({ "data-testid": "pairing-gate-frame" })
                .children(
                  h.div.class("pm-zmode-pair-top").children(
                    h.h2.class("pm-zmode-pair-title").children("Pair"),
                    hosts.length > 0 && model.zeratulAddingHost === true
                      ? renderActionButton({
                          size: "sm",
                          onClick: MobileMsg.CancelZeratulPairNewHostRequested(),
                          testId: "zeratul-pair-cancel-btn",
                          label: "Cancel"
                        })
                      : null
                  ),
                  h.div
                    .class("pm-pair-cmd-row")
                    .attrs({ "data-testid": "pair-cmd-block" })
                    .children(
                      h.div.class("pm-pair-cmd-left").children(
                        h.span.class("pm-pair-cmd-prompt").attrs({ "aria-hidden": "true" }).children("$"),
                        h.code.class("pm-pair-cmd-code").children("psi pair")
                      ),
                      ArcadeCopyButton(h, {
                        text: "psi pair",
                        ariaLabel: "Copy command",
                        testId: "copy-pair-cmd-btn"
                      })
                    ),
                  renderActionButton({
                    primary: true,
                    block: true,
                    disabled: model.pairingBusy,
                    onClick: MobileMsg.ScanQrRequested(),
                    testId: "scan-qr-btn",
                    label: "Scan QR"
                  }),
                  renderDirectLinkForm(),
                  renderLanSection(),
                  model.errorNotice
                    ? h.div
                        .class("pm-status-line pm-status-alert")
                        .attrs({ "data-testid": "error-banner" })
                        .children(model.errorNotice)
                    : null
                )
        )

    if (isZeratulMode) {
      const bootChecking = !model.interactiveMarked && model.loadingInbox
      if (model.activeTab === "gym" && !bootChecking) {
        syncCoalescePairBackdrop(false)
        return h.main
          .class("pm-shell pm-zmode-shell")
          .attrs({
            "data-color-theme": activeColorTheme,
            "data-ui-mode": "zeratul",
            "data-testid": "psionic-mobile-root"
          })
          .children(renderZealotGym(hosts.length === 0))
      }
      if (hosts.length === 0 || model.zeratulAddingHost === true || pendingPreview !== undefined) {
        const gateWorking = bootChecking || model.pairingBusy
        syncCoalescePairBackdrop(!bootChecking)
        return h.main
          .class("pm-shell pm-zmode-shell")
          .attrs({
            "data-color-theme": activeColorTheme,
            "data-ui-mode": "zeratul",
            "data-testid": "psionic-mobile-root"
          })
          .children(
            gateWorking
              ? h.div.class("pm-top-chrome pm-top-chrome-gate").children(
                  h.header.class("pm-header").children(
                    h.div.class("pm-status-cluster").children(
                      ArcadeActivityIndicator(h, {
                        type: "small",
                        size: 24,
                        strokeWidth: 2.5,
                        testId: "header-arcade-spinner"
                      })
                    )
                  )
                )
              : null,
            bootChecking ? null : renderZeratulPairScreen()
          )
      }
      const activeZeratulHost =
        hosts.find((hst) => hst.hostId === model.activeHostId) ??
        hosts.find((hst) => hst.reachability === "connected") ??
        hosts[0]
      syncCoalescePairBackdrop(false)
      return DrawerProvider(h, {
        key: "mobile-drawer-provider",
        props: {},
        view: () =>
          h.main
            .class("pm-shell pm-zmode-shell")
            .attrs({
              "data-color-theme": "psionic",
              "data-ui-mode": "zeratul",
              "data-testid": "psionic-mobile-root"
            })
            .children(
              renderThread(),
              renderZeratulMenuDrawer(h, {
                open: model.zeratulMenuOpen === true,
                uiMode,
                activeSessionId: model.activeSessionId,
                recentChats: liveSessions,
                host: activeZeratulHost,
                otaStatus,
                otaChecking: model.otaChecking === true,
                otaApplying: model.otaApplying === true,
                voiceSettings: (model.zeratulVoiceSnapshot as VoiceDictationViewSnapshot | undefined)
                  ?.settings,
                voiceStatus: (model.zeratulVoiceSnapshot as VoiceDictationViewSnapshot | undefined)
                  ?.voiceStatus,
                onClose: MobileMsg.CloseZeratulMenuRequested(),
                onOpenChat: (hostId, sessionId) =>
                  MobileMsg.OpenLiveSession({ hostId, sessionId }),
                onReconnect: (hostId) => MobileMsg.RaceHostsRequested({ hostId }),
                onPairNewMac: MobileMsg.OpenZeratulPairNewHostRequested(),
                onUnpair: (hostId) => MobileMsg.RemoveHostRequested({ hostId }),
                onCheckOta: MobileMsg.OtaCheckRequested({ silent: false }),
                onApplyOta: MobileMsg.OtaApplyRequested(),
                onOpenVoice: MobileMsg.OpenZeratulVoiceSheetRequested()
              }),
              renderZeratulVoiceSheet(h, {
                open: model.zeratulVoiceSheetOpen === true,
                settings:
                  (model.zeratulVoiceSnapshot as VoiceDictationViewSnapshot | undefined)
                    ?.settings ?? zeratulDictationController.getSettings(),
                voiceStatus: (model.zeratulVoiceSnapshot as VoiceDictationViewSnapshot | undefined)
                  ?.voiceStatus,
                preparingModelId: (
                  model.zeratulVoiceSnapshot as VoiceDictationViewSnapshot | undefined
                )?.preparingModelId,
                prepareProgressPct: (
                  model.zeratulVoiceSnapshot as VoiceDictationViewSnapshot | undefined
                )?.prepareProgressPct,
                canRecoverRemoteOnDevice: (
                  model.zeratulVoiceSnapshot as VoiceDictationViewSnapshot | undefined
                )?.canRecoverRemoteOnDevice,
                onClose: MobileMsg.CloseZeratulVoiceSheetRequested(),
                onSelectModel: (modelId) => MobileMsg.ZeratulSelectVoiceModel({ modelId }),
                onPrepareModel: (modelId, allowCellular) =>
                  MobileMsg.ZeratulPrepareVoiceModelRequested({ modelId, allowCellular }),
                onRecoverRemoteOnDevice: MobileMsg.ZeratulRecoverRemoteVoiceRequested(),
                onSelectLanguage: (language) =>
                  MobileMsg.ZeratulSelectVoiceLanguage({ language }),
                onSelectStyle: (style) => MobileMsg.ZeratulSelectVoiceStyle({ style }),
                onToggleSendOnRelease: MobileMsg.ZeratulToggleSendOnRelease()
              })
            )
      })
    }

    if (hosts.length === 0 && !cloudAccount.loggedIn) {
      const bootChecking = !model.interactiveMarked && model.loadingInbox
      if (model.unpairedGymOpen && !bootChecking) {
        syncCoalescePairBackdrop(false)
        return h.main
          .class("pm-shell")
          .attrs({
            "data-color-theme": activeColorTheme,
            "data-ui-mode": "full",
            "data-testid": "psionic-mobile-root"
          })
          .children(
            ArcadeSpotlight(h, {
              key: "mobile-spotlight",
              className: "pm-shell-spotlight",
              testId: "mobile-arcade-spotlight"
            }),
            renderZealotGym(true)
          )
      }
      const gateWorking = bootChecking || model.pairingBusy
      syncCoalescePairBackdrop(!bootChecking)
      return h.main
        .class("pm-shell")
        .attrs({
          "data-color-theme": activeColorTheme,
          "data-ui-mode": "full",
          "data-testid": "psionic-mobile-root"
        })
        .children(
          ArcadeSpotlight(h, {
            key: "mobile-spotlight",
            className: "pm-shell-spotlight",
            testId: "mobile-arcade-spotlight"
          }),
          gateWorking || otaHasStagedUpdate
            ? h.div.class("pm-top-chrome pm-top-chrome-gate").children(
                gateWorking
                  ? h.header.class("pm-header").children(
                      h.div.class("pm-status-cluster").children(
                        ArcadeActivityIndicator(h, {
                          type: "small",
                          size: 24,
                          strokeWidth: 2.5,
                          testId: "header-arcade-spinner"
                        })
                      )
                    )
                  : null,
                renderOtaUpdatePill()
              )
            : null,
          bootChecking
            ? null
            : model.coalesceOnboardingOpen === true
              ? renderCoalesceMobileOnboardingSheet(h, {
                  state: onboardingState,
                  cloudBusy: model.cloudAuthBusy,
                  pairingBusy: model.pairingBusy,
                  lanHosts: model.lanDiscoveredHosts as ReadonlyArray<DiscoveredLanHost>,
                  errorNotice: model.errorNotice,
                  directLinkSlot: renderDirectLinkForm(),
                  lanDiscoverySlot: renderLanSection(),
                  onSelectPath: (path) => MobileMsg.OnboardingSelectedPath({ path }),
                  onSelectTheme: (theme) => MobileMsg.OnboardingSelectedTheme({ theme }),
                  onCloudPasskeyLogin: MobileMsg.CloudLoginRequested(),
                  onCloudOAuthLogin: () => MobileMsg.CloudLoginRequested(),
                  onScanQr: MobileMsg.ScanQrRequested(),
                  onSelectLanHost: (serverId) => MobileMsg.SelectDiscoveredLanHost({ serverId }),
                  onOfflineAction: MobileMsg.ZealotDownloadRequested(),
                  onAllowCellularToggle: (allow) => MobileMsg.OnboardingToggledCellular({ allow }),
                  onToggleAdvanced: (open) => MobileMsg.OnboardingToggledAdvanced({ open }),
                  onOpenOfflineGym: MobileMsg.OpenUnpairedGymRequested(),
                  ...(onboardingState.remoteQuickstart
                    ? {
                        remoteQuickstartProps: {
                          view: onboardingState.remoteQuickstart,
                          onStartQuickstart: MobileMsg.RemoteQuickstartRequested({
                            hostId: onboardingState.remoteQuickstart.hostId,
                            hostName: onboardingState.remoteQuickstart.hostName
                          }),
                          onPauseJob: (jobId) =>
                            MobileMsg.RemoteQuickstartJobActionRequested({
                              hostId: onboardingState.remoteQuickstart!.hostId,
                              hostName: onboardingState.remoteQuickstart!.hostName,
                              jobId,
                              action: "pause"
                            }),
                          onResumeJob: (jobId) =>
                            MobileMsg.RemoteQuickstartJobActionRequested({
                              hostId: onboardingState.remoteQuickstart!.hostId,
                              hostName: onboardingState.remoteQuickstart!.hostName,
                              jobId,
                              action: "resume"
                            }),
                          onEjectModel: MobileMsg.RemoteQuickstartEjectRequested({
                            hostId: onboardingState.remoteQuickstart.hostId,
                            hostName: onboardingState.remoteQuickstart.hostName
                          })
                        }
                      }
                    : {})
                })
              : renderPairingGate()
        )
    }

    syncCoalescePairBackdrop(false)
    return DrawerProvider(h, {
      key: "mobile-drawer-provider",
      props: {},
      view: () =>
        h.main
          .class("pm-shell")
          .attrs({
            "data-color-theme": activeColorTheme,
            "data-ui-mode": "full",
            "data-testid": "psionic-mobile-root"
          })
          .children(
            ArcadeSpotlight(h, {
              key: "mobile-spotlight",
              className: "pm-shell-spotlight",
              testId: "mobile-arcade-spotlight"
            }),
            model.activeTab === "thread" || model.activeTab === "gym"
              ? null
              : (() => {
                  const homeTitle =
                    model.activeTab === "hosts"
                      ? "Hosts"
                      : inboxShowArchived
                        ? "Archived"
                        : "Inbox"
                  const primaryHostLabel = (
                    hosts.find((x) => x.reachability === "connected")?.displayName ??
                    hosts[0]?.displayName ??
                    "Cloud"
                  ).replace(/\.local$/i, "")
                  const needsInputCount = inboxShelves.find((s) => s.id === "needs_input")?.count ?? 0
                  const activeCount = inboxShelves.find((s) => s.id === "active")?.count ?? 0
                  const homeSub =
                    model.activeTab === "hosts"
                      ? `${hosts.filter((x) => x.reachability === "connected").length} connected`
                      : needsInputCount > 0
                        ? `${needsInputCount} needs input`
                        : activeCount > 0
                          ? `${primaryHostLabel} · ${activeCount} active`
                          : primaryHostLabel
                  return h.div.class("pm-top-chrome pm-top-chrome-appbar").children(
                    h.header.class("pm-appbar pm-appbar-home").children(
                      h.div.class("pm-appbar-home-stack").children(
                        h.div.class("pm-appbar-home-title-row").children(
                          headerWorking
                            ? ArcadeActivityIndicator(h, {
                                type: "small",
                                size: 16,
                                strokeWidth: 2,
                                testId: "header-arcade-spinner"
                              })
                            : RingGlyph(h, {
                                state: anyHostConnected ? "semantic" : "idle",
                                tone: anyHostConnected ? "ok" : undefined,
                                size: 10,
                                label: anyHostConnected ? "Connected" : "Idle",
                                testId: "status-ring"
                              }),
                          h.span.class("pm-appbar-home-title").children(homeTitle)
                        ),
                        h.span.class("pm-appbar-home-sub").children(homeSub)
                      ),
                      h.div.class("pm-appbar-right").children(
                        model.activeTab === "inbox" && (hosts.length > 0 || cloudAccount.loggedIn)
                          ? h.button
                              .class("pm-appbar-icon-btn")
                              .attrs({
                                type: "button",
                                "data-variant": "ghost",
                                disabled: model.loadingInbox ? "true" : undefined,
                                "aria-label": "Refresh inbox",
                                "data-testid": "refresh-inbox-btn"
                              })
                              .on("click", MobileMsg.RefreshInboxRequested())
                              .children(
                                h.svg
                                  .attrs({
                                    width: "14",
                                    height: "14",
                                    viewBox: "0 0 24 24",
                                    fill: "none",
                                    stroke: "currentColor",
                                    "stroke-width": "2",
                                    "stroke-linecap": "round",
                                    "stroke-linejoin": "round",
                                    "aria-hidden": "true"
                                  })
                                  .children(
                                    h.path.attrs({ d: "M21 12a9 9 0 1 1-2.64-6.36" }),
                                    h.path.attrs({ d: "M21 3v6h-6" })
                                  )
                              )
                          : null,
                        h.button
                          .class(
                            model.activeTab === "hosts"
                              ? "pm-appbar-icon-btn is-active"
                              : "pm-appbar-icon-btn"
                          )
                          .attrs({
                            type: "button",
                            "data-variant": "ghost",
                            "aria-label": "Hosts and settings",
                            "data-testid": "home-hosts-btn"
                          })
                          .on(
                            "click",
                            MobileMsg.SelectTab({
                              tab: model.activeTab === "hosts" ? "inbox" : "hosts"
                            })
                          )
                          .children(
                            h.svg
                              .attrs({
                                width: "16",
                                height: "16",
                                viewBox: "0 0 24 24",
                                fill: "none",
                                stroke: "currentColor",
                                "stroke-width": "1.9",
                                "stroke-linecap": "round",
                                "stroke-linejoin": "round",
                                "aria-hidden": "true"
                              })
                              .children(
                                h.circle.attrs({ cx: "12", cy: "12", r: "3" }),
                                h.path.attrs({
                                  d: "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"
                                })
                              )
                          ),
                        hosts.length > 0
                          ? h.button
                              .class("pm-appbar-icon-btn pm-appbar-compose-btn")
                              .attrs({
                                type: "button",
                                "data-variant":
                                  model.activeTab === "inbox" && !anyModalOpen ? "solid" : "ghost",
                                "aria-label": "New thread",
                                "data-testid": "new-thread-btn"
                              })
                              .on("click", MobileMsg.NewSessionRequested())
                              .children(
                                h.svg
                                  .attrs({
                                    width: "14",
                                    height: "14",
                                    viewBox: "0 0 24 24",
                                    fill: "none",
                                    stroke: "currentColor",
                                    "stroke-width": "2.1",
                                    "stroke-linecap": "round",
                                    "stroke-linejoin": "round",
                                    "aria-hidden": "true"
                                  })
                                  .children(
                                    h.path.attrs({ d: "M12 20h9" }),
                                    h.path.attrs({
                                      d: "M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"
                                    })
                                  )
                              )
                          : null
                      )
                    ),
                    renderOtaUpdatePill(),
                    model.errorNotice
                      ? h.div
                          .class("pm-status-line pm-status-alert pm-thread-notice")
                          .attrs({ "data-testid": "error-banner" })
                          .children(model.errorNotice)
                      : model.statusNotice
                        ? h.div
                            .class("pm-status-line pm-thread-notice")
                            .attrs({ "data-testid": "status-banner" })
                            .children(model.statusNotice)
                        : null
                  )
                })(),
            model.activeTab === "inbox"
              ? renderInbox()
              : model.activeTab === "thread"
                ? renderThread()
                : model.activeTab === "hosts"
                  ? renderHosts()
                  : renderZealotGym(),
            model.activeTab === "thread"
              ? null
              : h.nav
                  .class("pm-bottom-dock")
                  .attrs({
                    "aria-label": "Surface",
                    "data-testid": "mobile-nav"
                  })
                  .children(
                    ...(
                      [
                        { value: "inbox" as const, label: "Inbox" },
                        { value: "thread" as const, label: "Thread" },
                        { value: "hosts" as const, label: "Hosts" },
                        { value: "gym" as const, label: "Gym" }
                      ] as const
                    ).map((item) => {
                      const active = model.activeTab === item.value
                      const dockSvgAttrs = {
                        width: "16",
                        height: "16",
                        viewBox: "0 0 24 24",
                        fill: "none",
                        stroke: "currentColor",
                        "stroke-width": active ? "2.1" : "1.7",
                        "stroke-linecap": "round",
                        "stroke-linejoin": "round",
                        "aria-hidden": "true"
                      } as const
                      const icon =
                        item.value === "inbox"
                          ? h.svg
                              .attrs(dockSvgAttrs)
                              .children(
                                h.path.attrs({
                                  d: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"
                                })
                              )
                          : item.value === "thread"
                            ? h.svg
                                .attrs(dockSvgAttrs)
                                .children(
                                  h.polyline.attrs({ points: "4 17 10 11 4 5" }),
                                  h.line.attrs({ x1: "12", y1: "19", x2: "20", y2: "19" })
                                )
                            : item.value === "hosts"
                              ? h.svg
                                  .attrs(dockSvgAttrs)
                                  .children(
                                    h.rect.attrs({ x: "2", y: "3", width: "20", height: "14", rx: "2" }),
                                    h.line.attrs({ x1: "8", y1: "21", x2: "16", y2: "21" }),
                                    h.line.attrs({ x1: "12", y1: "17", x2: "12", y2: "21" })
                                  )
                              : h.svg
                                  .attrs(dockSvgAttrs)
                                  .children(
                                    h.polygon.attrs({ points: "13 2 3 14 12 14 11 22 21 10 12 10 13 2" })
                                  )
                      return h.button
                        .key(`dock-${item.value}`)
                        .class(active ? "pm-dock-btn is-active" : "pm-dock-btn")
                        .attrs({
                          type: "button",
                          "aria-current": active ? "page" : undefined,
                          "data-tab": item.value
                        })
                        .on("click", MobileMsg.SelectTab({ tab: item.value }))
                        .children(icon, h.span.class("pm-dock-label").children(item.label))
                    })
                  ),
            renderDiffDrawer(),
            renderAttachmentSourceSheet(h, {
              open: showAttachModal,
              recentPhotos: (model.recentPhotos as ReadonlyArray<MobileRecentPhotoThumb> | undefined) ?? [],
              photoPermission: model.photoPermission,
              onClose: MobileMsg.CloseAttachSheetRequested(),
              onPickSource: (source) => MobileMsg.PickAttachmentsRequested({ source }),
              onRequestRecentPhotos: MobileMsg.RequestRecentPhotosAccess(),
              onPickRecentPhoto: (assetId) => MobileMsg.PickRecentPhotoRequested({ assetId })
            }),
            renderMobileVoiceDuplexSheet(h, {
              open: showVoiceModal,
              voice: voiceStateSnapshot,
              activeTitle: model.activeSelectionKind !== "none" ? model.activeTitle : undefined,
              elapsedLabel: voiceElapsedLabel,
              onClose: MobileMsg.CloseVoiceSheetRequested(),
              onToggleVoice: MobileMsg.ToggleVoiceDuplexRequested(),
              onToggleMute: MobileMsg.ToggleVoiceMuteRequested(),
              onQuickCamera: MobileMsg.PickAttachmentsRequested({ source: "camera" })
            }),
            renderOnePickerSheet(h, {
              open: showOnePickerModal,
              selectedModel: model.activeModel,
              modelOptions,
              favoriteModels: model.favoriteModels,
              recentModels: model.recentModels,
              reasoningEffort: model.activeReasoningEffort,
              permissionMode: model.activePermissionMode,
              searchQuery: model.onePickerSearch ?? "",
              onClose: MobileMsg.CloseOnePickerRequested(),
              onSearchChange: (query) => MobileMsg.OnePickerSearchChanged({ query }),
              onSelectModel: (modelId) => MobileMsg.ConfigureModelRequested({ modelId }),
              onToggleFavorite: (modelId) => MobileMsg.ToggleFavoriteModel({ modelId }),
              onSelectEffort: (effort) => MobileMsg.ConfigureEffortRequested({ effort }),
              onSelectPermissionMode: (nextUi) =>
                MobileMsg.CycleComposerPermissionMode({ nextUi })
            }),
            renderContextBreakdownDrawer(h, {
              open: showContextModal,
              modelId: model.activeModel,
              estimate: threadContextEstimate,
              canCompact: model.activeSelectionKind === "live",
              onClose: MobileMsg.CloseContextDrawerRequested(),
              onCompactNow: MobileMsg.CompactContextRequested()
            }),
            renderCatchUpDeckModal(h, {
              open: showCatchUpModal,
              items: catchUpQueue,
              index: model.catchUpIndex ?? 0,
              nowMs: inboxNowMs,
              onClose: MobileMsg.CloseCatchUpRequested(),
              onArchive: (item) =>
                MobileMsg.CatchUpArchiveItem({ rowKey: item.key, title: item.title }),
              onKeep: (item) => MobileMsg.CatchUpKeepItem({ rowKey: item.key }),
              onOpenSession: (item) =>
                MobileMsg.CatchUpOpenSession({
                  hostId: item.hostId,
                  sessionId: item.sessionId
                })
            }),
            renderThreadActionsDrawer(h, {
              open: showThreadActionsModal,
              selectionKind: model.activeSelectionKind,
              isCatalogObservedActive:
                model.activeSelectionKind === "catalog" &&
                model.activeCatalogControlMode === "observed_active",
              continuingCatalog: model.continuingCatalog,
              hasDiffs: effectiveDiffs.length > 0,
              diffSummary:
                effectiveDiffs.length > 0
                  ? `+${totalDiffAdds} -${totalDiffDels} · ${effectiveDiffs.length} files`
                  : "No uncommitted changes",
              contextPercent: threadContextEstimate.percent,
              onClose: MobileMsg.CloseThreadActionsRequested(),
              onForkCatalog: MobileMsg.ContinueCatalogRequested({
                prompt: undefined,
                mode: "psionic_fork"
              }),
              onResumeCatalog: MobileMsg.ContinueCatalogRequested({
                prompt: undefined,
                mode: "native_resume"
              }),
              onContinueInCloud:
                model.activeOriginHostId && model.activeOriginSessionId
                  ? model.activeContinuedConversationId
                    ? MobileMsg.OpenCloudSandbox({
                        conversationId: model.activeContinuedConversationId,
                        title: model.activeTitle,
                        cwd: model.activeCloudCwd ?? "cloud-sandbox",
                        model: model.activeModel || DEFAULT_CLOUD_MODEL,
                        seedItems: model.transcriptItems
                      })
                    : MobileMsg.ContinueInCloudRequested({
                        originHostId: model.activeOriginHostId,
                        originSessionId: model.activeOriginSessionId
                      })
                  : undefined,
              onOpenChanges: MobileMsg.OpenDiffDrawerRequested({
                focusFile: undefined,
                scope: "all"
              }),
              onOpenContext: MobileMsg.OpenContextDrawerRequested(),
              onOpenVoice: MobileMsg.OpenVoiceSheetRequested(),
              onNewThread: MobileMsg.NewSessionRequested(),
              onArchiveThread: MobileMsg.ArchiveActiveSessionRequested()
            }),
            renderClientMcpConsentSheet(h, {
              prompt: model.clientMcpPrompt as PendingClientMcpConsentItem | undefined,
              busy: model.clientMcpBusy,
              onApprove: (callId) => MobileMsg.ConfirmClientMcpRequested({ callId }),
              onDeny: (callId) => MobileMsg.DenyClientMcpRequested({ callId })
            }),
            renderNewThreadDrawer(h, {
              open: showNewThreadModal,
              loading: model.newThreadLoading,
              creating: model.newThreadCreating,
              hosts,
              selectedHostId: model.newThreadHostId,
              workspaces: model.newThreadWorkspaces as ReadonlyArray<MobileWorkspaceSummary>,
              selectedWorkspacePath: model.newThreadWorkspacePath,
              workspaceFilter: model.newThreadWorkspaceFilter ?? "",
              useWorktree: model.newThreadUseWorktree,
              selectedModel: model.newThreadModel,
              modelOptions,
              favoriteModels: model.favoriteModels,
              recentModels: model.recentModels,
              modelPickerOpen: showNewThreadModal && model.modelPickerOpen,
              baseBranch: model.newThreadBaseBranch ?? "main",
              availableBranches: ["main"],
              draftPrompt: model.newThreadDraftPrompt ?? "",
              onSelectBaseBranch: (branch) => MobileMsg.NewThreadBaseBranchChanged({ branch }),
              onChangeDraftPrompt: (prompt) => MobileMsg.NewThreadDraftPromptChanged({ prompt }),
              onClose: MobileMsg.CloseNewThreadDrawerRequested(),
              onSelectHost: (hostId) => MobileMsg.SelectNewThreadHost({ hostId }),
              onSelectWorkspace: (workspacePath) =>
                MobileMsg.SelectNewThreadWorkspace({ workspacePath }),
              onWorkspaceFilterChange: (query) =>
                MobileMsg.SetNewThreadWorkspaceFilter({ query }),
              onToggleWorktree: (checked) => MobileMsg.ToggleNewThreadWorktree({ checked }),
              onOpenModelPicker: MobileMsg.OpenModelPickerRequested(),
              onCloseModelPicker: MobileMsg.CloseModelPickerRequested(),
              onSelectModel: (modelId) => MobileMsg.SelectNewThreadModel({ modelId }),
              onToggleFavoriteModel: (modelId) => MobileMsg.ToggleFavoriteModel({ modelId }),
              onStartThread: MobileMsg.ConfirmNewThreadRequested()
            }),
            renderThreadControlsDrawer(h, {
              open: showThreadControlsModal,
              panel: model.threadControlsPanel,
              selectedModel: model.activeModel,
              modelOptions,
              favoriteModels: model.favoriteModels,
              recentModels: model.recentModels,
              modelPickerOpen: showThreadControlsModal && model.modelPickerOpen,
              reasoningEffort: model.activeReasoningEffort,
              permissionMode: model.activePermissionMode,
              fsPath: model.fsPath,
              fsLoading: model.fsLoading,
              fsEntries: model.fsEntries as ReadonlyArray<MobileFsItem>,
              activeFileRead: model.activeFileRead as MobileFileReadPreview | undefined,
              gitLoading: model.gitLoading,
              gitStatus: model.gitStatus as MobileGitStatusView | undefined,
              ptyRunning: model.ptyRunning,
              ptyOutput: model.ptyOutput,
              ptyExitCode: model.ptyExitCode,
              onClose: MobileMsg.CloseThreadControlsRequested(),
              onSelectPanel: (panel) => MobileMsg.SelectThreadControlsPanel({ panel }),
              onOpenModelPicker: MobileMsg.OpenModelPickerRequested(),
              onCloseModelPicker: MobileMsg.CloseModelPickerRequested(),
              onSelectModel: (modelId) => MobileMsg.ConfigureModelRequested({ modelId }),
              onToggleFavoriteModel: (modelId) => MobileMsg.ToggleFavoriteModel({ modelId }),
              onSelectEffort: (effort) => MobileMsg.ConfigureEffortRequested({ effort }),
              onSelectPermissionMode: (mode) => MobileMsg.ConfigurePermissionRequested({ mode }),
              onBrowseFsDir: (relPath) => MobileMsg.BrowseFsDirectoryRequested({ path: relPath }),
              onReadFsFile: (relPath) => MobileMsg.ReadFsFileRequested({ path: relPath }),
              onCloseFilePreview: MobileMsg.CloseFilePreviewRequested(),
              onMentionFile: (relPath) => MobileMsg.MentionFileRequested({ path: relPath }),
              onRefreshGit: MobileMsg.RefreshGitStatusRequested(),
              onOpenGitFileDiff: (relPath) => MobileMsg.OpenGitFileDiffRequested({ path: relPath }),
              onRunPtyCommand: MobileMsg.RunPtyCommandRequested()
            }),
            (() => {
              const vtState = model.terminalVtState as
                | {
                    tabs: ReadonlyArray<VtTabViewModel>
                    activePtyId?: string
                    fontPx: number
                    ctrlActive: boolean
                    altActive: boolean
                  }
                | undefined
              return renderTerminalVtSheet(h, {
                open: showTerminalVtModal,
                tabs: vtState?.tabs ?? [],
                activePtyId: vtState?.activePtyId,
                fontPx: vtState?.fontPx ?? PTY_DEFAULT_FONT_PX,
                online: anyHostConnected,
                ctrlActive: vtState?.ctrlActive ?? false,
                altActive: vtState?.altActive ?? false,
                onClose: MobileMsg.CloseTerminalVtSheet(),
                onSelectTab: (ptyId) => MobileMsg.TerminalVtSelectTab({ ptyId }),
                onNewTab: MobileMsg.TerminalVtNewTab(),
                onCloseTab: (ptyId) => MobileMsg.TerminalVtCloseTab({ ptyId }),
                onDecreaseFont: MobileMsg.TerminalVtAdjustFont({ delta: -1 }),
                onIncreaseFont: MobileMsg.TerminalVtAdjustFont({ delta: 1 }),
                onSpecialKey: (key) => MobileMsg.TerminalVtSpecialKey({ key }),
                onPaste: MobileMsg.TerminalVtSendInput({ text: "" }),
                onSendInput: (text) => MobileMsg.TerminalVtSendInput({ text })
              }) as unknown as ReturnType<typeof renderSubagentInspectorDrawer<MobileMsg>>
            })(),
            renderSubagentInspectorDrawer(h, {
              open: showSubagentModal,
              tasks: (model.subagents as ReadonlyArray<SubagentTaskSummary> | undefined) ?? [],
              onClose: MobileMsg.CloseSubagentDrawer(),
              onStopTask: (taskId) => MobileMsg.StopSubagentRequested({ taskId })
            })
          )
    })
  }
})
