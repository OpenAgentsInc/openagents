import { Html } from "effect/ui/html"
import { applyColorTheme } from "@openagentsinc/ui/tokens"
import {
  MODEL_PICKER_FAVORITES_STORAGE_KEY,
  MODEL_PICKER_RECENT_STORAGE_KEY,
  readStoredModelIds
} from "@openagentsinc/ui/ai"
import { INITIAL_BARE_TEAMS_PROJECTS_STATE } from "./components/BareTeamsProjects.ts"
import { makeInitialBareEnvironmentsState } from "./components/BareEnvironments.ts"
import { makeInitialBareVoiceState } from "./components/BareVoiceScreen.ts"
import {
  BareAuthRpcAck,
  BareAuthState,
  BareBackgroundJobKind,
  BareBackgroundJobSnapshot,
  BareBackgroundJobState,
  BareBackgroundJobStatus,
  BareConversationItem,
  BareConversationLoadResult,
  BareConversationSyncPayload,
  BareConvexHydrateResult,
  BareCreditsSnapshot,
  BareLocalModelSnapshot,
  BareLoginPendingAction,
  BareMessage,
  BareModel,
  BareOAuthProvider,
  BareSubagentActivityDelta,
  BareSubagentSnapshot,
  BareSubagentState,
  BareSubagentStatus,
  BareThreadSnapshot,
  BareTurnStats,
  BareWorkerEvent,
  DEFAULT_BARE_MODELS,
  EMPTY_BARE_CREDITS,
  parseBareWorkerEvent
} from "./app/schemas.ts"
import {
  defaultSidebarOpen,
  formatBareMessageMetricsText
} from "./app/helpers.ts"
import { BareMsg } from "./app/msg.ts"
import {
  dispatchBareLiveAccountProfile,
  dispatchBareLiveCachedRepos,
  dispatchBareLiveConversations,
  dispatchBareLiveCredits,
  dispatchBareLiveGitHubStatus,
  dispatchBareLiveProjects,
  dispatchBareLiveProjectWorkspace,
  dispatchBareLiveSnapshot,
  dispatchBareLiveTeamDetails,
  dispatchBareLiveTeams,
  dispatchBareNewChat,
  dispatchBareOpenEnvironments,
  dispatchBareOpenModelPicker,
  dispatchBareOpenSettings,
  dispatchBareToggleSidebar,
  dispatchBareWorkerEvent,
  enableBareLiveConvexSync,
  ensureNativeDispatchers,
  focusBareInput,
  installThreadScrollTracking,
  invokeNativeRpc,
  isElectronLocalModelHost,
  postNativeMessage,
  readExplicitInitialAppVersion,
  readInitialColorTheme,
  readInitialCwdState,
  requestBareLiveRefresh,
  requestNativeAuth,
  requestNativeCwd,
  requestNativeUpdateState,
  resetBareNativeBridgeForTests,
  RIGHT_PANE_DEFAULT_WIDTH_PX,
  scrollThreadToBottom,
  startNativeWindowDrag
} from "./app/bridge.ts"
import {
  ApplyBareUpdate,
  CheckBareUpdate,
  HydrateBareConvex,
  InterruptBareTurn,
  LoadBareConversation,
  PickBareCwd,
  ProcessBareImages,
  SaveBareAssistantTurn,
  SaveBareUserMessage,
  ScheduleBareFadeSettle,
  ScheduleBareStreamFlush,
  SetBareConversation,
  SetBareCwd,
  StartBareMagicAuth,
  StartBareOAuth,
  SubmitBarePrompt,
  VerifyBareMagicAuth
} from "./app/commands.ts"
import {
  bareImageEventsSubscription,
  bareLocalModelSubscription,
  bareSubagentClockSubscription,
  bareVoiceEventsSubscription,
  bareWorkerEventsSubscription,
  makeBareConvexAccountLiveSubscription,
  makeBareConvexConversationLiveSubscription,
  makeBareConvexProjectsTeamLiveSubscription,
  makeBareConvexProjectWorkspaceLiveSubscription,
  makeBareConvexTeamDetailsLiveSubscription,
  makeBareJobPollSubscription
} from "./app/subscriptions.ts"
import { authAndConversationHandlers } from "./app/update/authAndConversationHandlers.ts"
import { environmentsHandlers } from "./app/update/environmentsHandlers.ts"
import { workerCreditsAndProviderHandlers } from "./app/update/workerCreditsAndProviderHandlers.ts"
import { voiceAndTeamsHandlers } from "./app/update/voiceAndTeamsHandlers.ts"
import { projectsSubagentsAndLocalModelHandlers } from "./app/update/projectsSubagentsAndLocalModelHandlers.ts"
import { renderBareAppView } from "./app/views/mainShellView.ts"

export {
  ApplyBareUpdate,
  BareAuthRpcAck,
  BareAuthState,
  BareBackgroundJobKind,
  BareBackgroundJobSnapshot,
  BareBackgroundJobState,
  BareBackgroundJobStatus,
  BareConversationItem,
  BareConversationLoadResult,
  BareConversationSyncPayload,
  BareConvexHydrateResult,
  BareCreditsSnapshot,
  BareLocalModelSnapshot,
  BareLoginPendingAction,
  BareMessage,
  BareModel,
  BareMsg,
  BareOAuthProvider,
  BareSubagentActivityDelta,
  BareSubagentSnapshot,
  BareSubagentState,
  BareSubagentStatus,
  BareThreadSnapshot,
  BareTurnStats,
  BareWorkerEvent,
  CheckBareUpdate,
  dispatchBareLiveAccountProfile,
  dispatchBareLiveCachedRepos,
  dispatchBareLiveConversations,
  dispatchBareLiveCredits,
  dispatchBareLiveGitHubStatus,
  dispatchBareLiveProjects,
  dispatchBareLiveProjectWorkspace,
  dispatchBareLiveSnapshot,
  dispatchBareLiveTeamDetails,
  dispatchBareLiveTeams,
  dispatchBareNewChat,
  dispatchBareOpenEnvironments,
  dispatchBareOpenModelPicker,
  dispatchBareOpenSettings,
  dispatchBareToggleSidebar,
  dispatchBareWorkerEvent,
  enableBareLiveConvexSync,
  ensureNativeDispatchers,
  focusBareInput,
  formatBareMessageMetricsText,
  HydrateBareConvex,
  installThreadScrollTracking,
  InterruptBareTurn,
  invokeNativeRpc,
  isElectronLocalModelHost,
  LoadBareConversation,
  parseBareWorkerEvent,
  PickBareCwd,
  postNativeMessage,
  ProcessBareImages,
  requestBareLiveRefresh,
  requestNativeAuth,
  requestNativeCwd,
  requestNativeUpdateState,
  resetBareNativeBridgeForTests,
  SaveBareAssistantTurn,
  SaveBareUserMessage,
  ScheduleBareFadeSettle,
  ScheduleBareStreamFlush,
  scrollThreadToBottom,
  SetBareConversation,
  SetBareCwd,
  StartBareMagicAuth,
  StartBareOAuth,
  startNativeWindowDrag,
  SubmitBarePrompt,
  VerifyBareMagicAuth
}

export const BareApp = Html.component({
  name: "BareApp",
  model: BareModel,
  message: BareMsg,
  restore: false
}).make({
  init: () => {
    const initialCwd = readInitialCwdState()
    const initialColorTheme = readInitialColorTheme()
    applyColorTheme(initialColorTheme, { persist: false })
    return {
      authState: "checking" as const,
      authAccountId: "",
      authEmail: "",
      authLabel: "",
      loginScreen: "email" as const,
      loginEmail: "",
      loginSentEmail: "",
      loginCode: "",
      loginPendingAction: "none" as const,
      loginError: null,
      loginInfo: null,
      credits: EMPTY_BARE_CREDITS,
      creditsClaimBusy: false,
      creditsClaimError: null,
      creditsClaimInfo: null,
      creditsClaimDismissed: false,
      creditsClaimModalOpen: false,
      conversationId: "",
      activeTurnId: "",
      hydratedAccountId: "",
      lastSyncedSeq: 0,
      conversations: [],
      conversationsLoading: false,
      loadingConversationId: "",
      conversationLoadGen: 0,
      sidebarOpen: defaultSidebarOpen(),
      recentCollapsed: false,
      olderConversationsRevealed: 0,
      settingsOpen: false,
      activeView: "chat" as const,
      tp: INITIAL_BARE_TEAMS_PROJECTS_STATE,
      env: makeInitialBareEnvironmentsState(),
      voice: makeInitialBareVoiceState(),
      colorTheme: initialColorTheme,
      previewColorTheme: null,
      pinnedPreviewColorTheme: false,
      selectedModel: "google/gemini-4-neon",
      interactiveApprovals: false,
      availableModels: [...DEFAULT_BARE_MODELS],
      modelPickerOpen: false,
      favoriteModels: [...readStoredModelIds(MODEL_PICKER_FAVORITES_STORAGE_KEY)],
      recentModels: [...readStoredModelIds(MODEL_PICKER_RECENT_STORAGE_KEY)],
      localModel: null,
      localModelActionBusy: false,
      localModelError: null,
      localModelAdvancedOpen: false,
      localModelHighlight: false,
      localModelHfTokenDraft: "",
      ergoStatus: null,
      ergoUrlDraft: "",
      ergoApiKeyDraft: "",
      ergoActionBusy: false,
      ergoError: null,
      subqStatus: null,
      subqApiKeyDraft: "",
      subqActionBusy: false,
      subqError: null,
      fireworksStatus: null,
      fireworksApiKeyDraft: "",
      fireworksActionBusy: false,
      fireworksError: null,
      claudeDelegateStatus: null,
      claudeDelegateBinaryPathDraft: "",
      claudeDelegateModelDraft: "",
      claudeDelegateMaxBudgetDraft: "5",
      claudeDelegatePermissionMode: "default",
      claudeDelegateWorktreeByDefault: false,
      claudeDelegateApiKeyDraft: "",
      claudeDelegateActionBusy: false,
      claudeDelegateError: null,
      draft: "",
      attachments: [],
      processingImages: false,
      attachmentError: null,
      attachmentGen: 0,
      draggingImages: false,
      submitting: false,
      streaming: false,
      cwd: initialCwd.cwd,
      recentCwds: [...initialCwd.recentCwds],
      updateState: null,
      appVersion: readExplicitInitialAppVersion(),
      nextSeq: 0,
      lastDeliveryAt: -1,
      flushGen: 0,
      idleTimerArmed: false,
      idleFlushDueAt: 0,
      messages: [],
      backgroundThreads: {},
      subagents: [],
      activeSubagentId: null,
      jobs: [],
      activeJobId: null,
      jobsStripExpanded: null,
      jobStoppingId: null,
      jobLoadingId: null,
      rightPaneMode: "closed" as const,
      rightPaneExpanded: false,
      rightPaneWidthPx: RIGHT_PANE_DEFAULT_WIDTH_PX,
      subagentsStripExpanded: null,
      subagentDraft: "",
      subagentSubmitting: false,
      subagentStoppingId: null,
      subagentClockMs: 0,
      pendingWakeups: null
    }
  },
  subscriptions: ({ model }) => {
    const activeRunningJob =
      model.rightPaneMode === "jobs" && model.activeJobId !== null
        ? (model.jobs.find((j) => j.id === model.activeJobId && j.status === "running") ?? null)
        : null
    return [
      bareWorkerEventsSubscription,
      bareImageEventsSubscription,
      ...(model.subagents.some((s) => s.status === "running") ||
      model.jobs.some((j) => j.status === "running")
        ? [bareSubagentClockSubscription]
        : []),
      ...(activeRunningJob !== null ? [makeBareJobPollSubscription(activeRunningJob.id)] : []),
      ...(isElectronLocalModelHost() ? [bareLocalModelSubscription] : []),
      ...(model.activeView === "voice" ||
      model.voice.status === "connecting" ||
      model.voice.status === "connected"
        ? [bareVoiceEventsSubscription]
        : []),
      ...(model.authState === "signed_in" && model.authAccountId.length > 0
        ? [
            makeBareConvexAccountLiveSubscription(model.authAccountId),
            makeBareConvexProjectsTeamLiveSubscription(model.authAccountId, model.tp.activeTeamId),
            ...(model.conversationId.length > 0
              ? [makeBareConvexConversationLiveSubscription(model.authAccountId, model.conversationId)]
              : []),
            ...(model.tp.inspectedTeamId && model.tp.inspectedTeamId.length > 0
              ? [makeBareConvexTeamDetailsLiveSubscription(model.authAccountId, model.tp.inspectedTeamId)]
              : []),
            ...(model.tp.activeProjectId && model.tp.activeProjectId.length > 0
              ? [
                  makeBareConvexProjectWorkspaceLiveSubscription(
                    model.authAccountId,
                    model.tp.activeProjectId
                  )
                ]
              : [])
          ]
        : [])
    ]
  },
  update: {
    ...authAndConversationHandlers,
    ...environmentsHandlers,
    ...workerCreditsAndProviderHandlers,
    ...voiceAndTeamsHandlers,
    ...projectsSubagentsAndLocalModelHandlers
  },
  view: renderBareAppView
})
