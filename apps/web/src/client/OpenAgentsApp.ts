import { Html } from "effect/ui/html"
import { applyColorTheme } from "@openagentsinc/ui/tokens"
import {
  MODEL_PICKER_FAVORITES_STORAGE_KEY,
  MODEL_PICKER_RECENT_STORAGE_KEY,
  readStoredModelIds
} from "@openagentsinc/ui/ai"
import { INITIAL_APP_TEAMS_PROJECTS_STATE } from "./app/teamsProjectsState.ts"
import { makeInitialAppEnvironmentsState } from "./app/environmentsState.ts"
import { makeInitialAppVoiceState } from "./services/AppVoiceRuntime.ts"
import {
  AppAuthRpcAck,
  AppAuthState,
  AppBackgroundJobKind,
  AppBackgroundJobSnapshot,
  AppBackgroundJobState,
  AppBackgroundJobStatus,
  AppConversationItem,
  AppConversationLoadResult,
  AppConversationSyncPayload,
  AppConvexHydrateResult,
  AppCreditsSnapshot,
  AppLocalModelSnapshot,
  AppLoginPendingAction,
  AppMessage,
  AppModel,
  AppOAuthProvider,
  AppSubagentActivityDelta,
  AppSubagentSnapshot,
  AppSubagentState,
  AppSubagentStatus,
  AppThreadSnapshot,
  AppTurnStats,
  AppWorkerEvent,
  DEFAULT_APP_MODELS,
  EMPTY_APP_CREDITS,
  INITIAL_LOCAL_DICTATION_STATE,
  parseAppWorkerEvent
} from "./app/schemas.ts"
import {
  defaultSidebarOpen,
  formatAppMessageMetricsText,
  isNarrowViewport
} from "./app/helpers.ts"
import { AppMsg } from "./app/msg.ts"
import {
  dispatchAppFocusSidebarSearch,
  dispatchAppToggleCommandPalette,
  dispatchAppLiveAccountProfile,
  dispatchAppLiveCachedRepos,
  dispatchAppLiveConversations,
  dispatchAppLiveCredits,
  dispatchAppLiveDesktopHosts,
  dispatchAppLiveGitHubStatus,
  dispatchAppLiveProjects,
  dispatchAppLiveProjectWorkspace,
  dispatchAppLiveSnapshot,
  dispatchAppLiveTeamDetails,
  dispatchAppLiveTeams,
  dispatchAppNewChat,
  dispatchAppOpenEnvironments,
  dispatchAppOpenModelPicker,
  dispatchAppOpenSettings,
  dispatchAppToggleSidebar,
  dispatchAppWorkerEvent,
  enableAppLiveConvexSync,
  ensureNativeDispatchers,
  focusAppInput,
  installThreadScrollTracking,
  invokeNativeRpc,
  isElectronLocalModelHost,
  postNativeMessage,
  readExplicitInitialAppVersion,
  readInitialColorTheme,
  readInitialCwdState,
  requestAppLiveRefresh,
  requestNativeAuth,
  requestNativeCwd,
  requestNativeUpdateState,
  resetAppNativeBridgeForTests,
  RIGHT_PANE_DEFAULT_WIDTH_PX,
  scrollThreadToBottom,
  startNativeWindowDrag
} from "./app/bridge.ts"
import {
  ApplyAppUpdate,
  CheckAppUpdate,
  HydrateAppConvex,
  InterruptAppTurn,
  LoadAppConversation,
  PickAppCwd,
  ProcessAppImages,
  SaveAppAssistantTurn,
  SaveAppUserMessage,
  ScheduleAppFadeSettle,
  ScheduleAppStreamFlush,
  SetAppConversation,
  SetAppCwd,
  StartAppMagicAuth,
  StartAppOAuth,
  SubmitAppPrompt,
  VerifyAppMagicAuth
} from "./app/commands.ts"
import {
  bareImageEventsSubscription,
  bareLocalModelSubscription,
  bareSubagentClockSubscription,
  bareVoiceEventsSubscription,
  bareWorkerEventsSubscription,
  makeAppConvexAccountLiveSubscription,
  makeAppConvexConversationLiveSubscription,
  makeAppConvexProjectsTeamLiveSubscription,
  makeAppConvexProjectWorkspaceLiveSubscription,
  makeAppConvexTeamDetailsLiveSubscription,
  makeAppJobPollSubscription
} from "./app/subscriptions.ts"
import { makeAppEnvironmentsPresenceSubscription } from "./app/environmentsPresenceSubscription.ts"
import { authAndConversationHandlers } from "./app/update/authAndConversationHandlers.ts"
import { commandPaletteHandlers } from "./app/update/commandPaletteHandlers.ts"
import { environmentsHandlers } from "./app/update/environmentsHandlers.ts"
import { workerCreditsAndProviderHandlers } from "./app/update/workerCreditsAndProviderHandlers.ts"
import { voiceAndTeamsHandlers } from "./app/update/voiceAndTeamsHandlers.ts"
import { projectsSubagentsAndLocalModelHandlers } from "./app/update/projectsSubagentsAndLocalModelHandlers.ts"
import { INITIAL_APP_SWARM_UI_STATE } from "./app/swarmSchemas.ts"
import { swarmHandlers } from "./app/update/swarmHandlers.ts"
import { qwen4VizHandlers } from "./app/update/qwen4VizHandlers.ts"
import { surgeryStudioHandlers } from "./app/update/surgeryStudioHandlers.ts"
import { chatInfoHandlers } from "./app/update/chatInfoHandlers.ts"
import {
  appChatInfoDiffKey,
  makeAppChatInfoDiffSubscription
} from "./app/views/chatInfoView.ts"
import {
  __setQwen4VizLoaderForTests,
  getActiveMountedQwen4VizScene,
  isAppQwen4InferenceVizEligible
} from "./app/qwen4VizHelpers.ts"
import { renderAppAppView } from "./app/views/mainShellView.ts"

export {
  ApplyAppUpdate,
  AppAuthRpcAck,
  AppAuthState,
  AppBackgroundJobKind,
  AppBackgroundJobSnapshot,
  AppBackgroundJobState,
  AppBackgroundJobStatus,
  AppConversationItem,
  AppConversationLoadResult,
  AppConversationSyncPayload,
  AppConvexHydrateResult,
  AppCreditsSnapshot,
  AppLocalModelSnapshot,
  AppLoginPendingAction,
  AppMessage,
  AppModel,
  AppMsg,
  AppOAuthProvider,
  AppSubagentActivityDelta,
  AppSubagentSnapshot,
  AppSubagentState,
  AppSubagentStatus,
  AppThreadSnapshot,
  AppTurnStats,
  AppWorkerEvent,
  CheckAppUpdate,
  dispatchAppFocusSidebarSearch,
  dispatchAppToggleCommandPalette,
  dispatchAppLiveAccountProfile,
  dispatchAppLiveCachedRepos,
  dispatchAppLiveConversations,
  dispatchAppLiveCredits,
  dispatchAppLiveDesktopHosts,
  dispatchAppLiveGitHubStatus,
  dispatchAppLiveProjects,
  dispatchAppLiveProjectWorkspace,
  dispatchAppLiveSnapshot,
  dispatchAppLiveTeamDetails,
  dispatchAppLiveTeams,
  dispatchAppNewChat,
  dispatchAppOpenEnvironments,
  dispatchAppOpenModelPicker,
  dispatchAppOpenSettings,
  dispatchAppToggleSidebar,
  dispatchAppWorkerEvent,
  enableAppLiveConvexSync,
  ensureNativeDispatchers,
  focusAppInput,
  formatAppMessageMetricsText,
  HydrateAppConvex,
  installThreadScrollTracking,
  InterruptAppTurn,
  invokeNativeRpc,
  isElectronLocalModelHost,
  LoadAppConversation,
  parseAppWorkerEvent,
  PickAppCwd,
  postNativeMessage,
  ProcessAppImages,
  requestAppLiveRefresh,
  requestNativeAuth,
  requestNativeCwd,
  requestNativeUpdateState,
  resetAppNativeBridgeForTests,
  SaveAppAssistantTurn,
  SaveAppUserMessage,
  ScheduleAppFadeSettle,
  ScheduleAppStreamFlush,
  scrollThreadToBottom,
  SetAppConversation,
  SetAppCwd,
  StartAppMagicAuth,
  StartAppOAuth,
  startNativeWindowDrag,
  SubmitAppPrompt,
  VerifyAppMagicAuth,
  __setQwen4VizLoaderForTests,
  getActiveMountedQwen4VizScene,
  isAppQwen4InferenceVizEligible
}

export const OpenAgentsApp = Html.component({
  name: "OpenAgentsApp",
  model: AppModel,
  message: AppMsg,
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
      credits: EMPTY_APP_CREDITS,
      creditsBusy: false,
      creditsError: null,
      creditsInfo: null,
      conversationId: "",
      activeTurnId: "",
      hydratedAccountId: "",
      lastSyncedSeq: 0,
      conversations: [],
      conversationsLoading: false,
      loadingConversationId: "",
      conversationLoadGen: 0,
      sidebarOpen: defaultSidebarOpen(),
      sidebarSearchOpen: false,
      sidebarSearchQuery: "",
      commandPaletteOpen: false,
      commandPaletteQuery: "",
      commandPaletteActiveValue: null,
      commandPalettePage: null,
      expandedProjectIds: [],
      renamingConversationId: null,
      renameConversationDraft: "",
      focusMode: false,
      preFocusSidebarOpen: true,
      chatInfoOpen: !isNarrowViewport(),
      chatInfoConnectorsOpen: true,
      chatInfoFilesExpanded: false,
      chatInfoGitBranch: null,
      chatInfoDiffFiles: [],
      chatInfoPreview: null,
      recentCollapsed: false,
      olderConversationsRevealed: 0,
      settingsOpen: false,
      recoveryModalOpen: false,
      activeView: "chat" as const,
      tp: INITIAL_APP_TEAMS_PROJECTS_STATE,
      env: makeInitialAppEnvironmentsState(),
      voice: makeInitialAppVoiceState(),
      dictation: INITIAL_LOCAL_DICTATION_STATE,
      colorTheme: initialColorTheme,
      selectedModel: "google/gemini-4-neon",
      sessionModelExplicitlyChanged: false,
      interactiveApprovals: false,
      settingsAdvancedOpen: [],
      availableModels: [...DEFAULT_APP_MODELS],
      modelPickerOpen: false,
      favoriteModels: [...readStoredModelIds(MODEL_PICKER_FAVORITES_STORAGE_KEY)],
      recentModels: [...readStoredModelIds(MODEL_PICKER_RECENT_STORAGE_KEY)],
      localModel: null,
      localSetupRequested: false,
      localModelActionBusy: false,
      localModelError: null,
      localModelHighlight: false,
      localModelHfTokenDraft: "",
      localModelPiratefaceKeyDraft: "",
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
      tbenchTasks: [],
      mcpConnectors: [],
      mcpActionBusy: false,
      mcpActionError: null,
      swarm: INITIAL_APP_SWARM_UI_STATE,
      draft: "",
      attachments: [],
      processingImages: false,
      attachmentError: null,
      attachmentGen: 0,
      draggingImages: false,
      submitting: false,
      streaming: false,
      composerDispatchMode: "steer" as const,
      queuedFollowUps: [],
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
      qwen4VizFocus: "overview" as const,
      qwen4VizSelectedLayer: 1,
      qwen4VizAccent: "cyan" as const,
      qwen4VizFrozen: false,
      qwen4VizDetailsOpen: false,
      qwen4VizPoppedOut: false,
      qwen4VizSeq: 0,
      qwen4VizNativeFrame: null,
      surgeryStudioMode: "surface" as const,
      surgeryStudioFamily: "qwen4" as const,
      surgeryStudioArmId: "arm3_psionic" as const,
      surgeryStudioSelectedLayer: 3,
      surgeryStudioAccent: "cyan" as const,
      surgeryStudioFrozen: false,
      surgeryStudioShowLabels: false,
      surgeryStudioProtectEdited: true,
      surgeryStudioDetailsOpen: false,
      surgeryStudioSubpanel: "inspector" as const,
      surgeryStudioPoppedOut: false,
      surgeryStudioSnapshot: null,
      surgeryStudioStatusNote: null,
      surgeryStudioHotSwapBusy: false,
      subagentsStripExpanded: null,
      subagentDraft: "",
      subagentSubmitting: false,
      subagentStoppingId: null,
      subagentClockMs: 0,
      pendingWakeups: null,
      pendingQuestions: [],
      questionSubmittingId: null,
      questionErrors: {},
      toastNotice: null,
      toastGen: 0
    }
  },
  subscriptions: ({ model }) => {
    const activeRunningJob =
      model.chatInfoOpen && model.activeJobId !== null
        ? (model.jobs.find((j) => j.id === model.activeJobId && j.status === "running") ?? null)
        : null
    const chatInfoDiffKey = appChatInfoDiffKey(model)
    return [
      bareWorkerEventsSubscription,
      bareImageEventsSubscription,
      ...(chatInfoDiffKey !== null ? [makeAppChatInfoDiffSubscription(chatInfoDiffKey)] : []),
      ...(model.subagents.some((s) => s.status === "running") ||
      model.jobs.some((j) => j.status === "running")
        ? [bareSubagentClockSubscription]
        : []),
      ...(activeRunningJob !== null ? [makeAppJobPollSubscription(activeRunningJob.id)] : []),
      ...(isElectronLocalModelHost() ? [bareLocalModelSubscription] : []),
      ...(model.voice.status === "connecting" ||
      model.voice.status === "connected"
        ? [bareVoiceEventsSubscription]
        : []),
      ...(model.authState === "signed_in" || model.env.localPairedOrigin !== null
        ? [
            makeAppEnvironmentsPresenceSubscription(
              model.env.localPairedOrigin ?? model.authAccountId ?? "pro",
              false
            )
          ]
        : []),
      ...(model.authState === "signed_in" && model.authAccountId.length > 0
        ? [
            makeAppConvexAccountLiveSubscription(model.authAccountId),
            makeAppConvexProjectsTeamLiveSubscription(model.authAccountId, model.tp.activeTeamId),
            ...(model.conversationId.length > 0
              ? [makeAppConvexConversationLiveSubscription(model.authAccountId, model.conversationId)]
              : []),
            ...(model.tp.inspectedTeamId && model.tp.inspectedTeamId.length > 0
              ? [makeAppConvexTeamDetailsLiveSubscription(model.authAccountId, model.tp.inspectedTeamId)]
              : []),
            ...(model.tp.activeProjectId && model.tp.activeProjectId.length > 0
              ? [
                  makeAppConvexProjectWorkspaceLiveSubscription(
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
    ...commandPaletteHandlers,
    ...environmentsHandlers,
    ...workerCreditsAndProviderHandlers,
    ...voiceAndTeamsHandlers,
    ...projectsSubagentsAndLocalModelHandlers,
    ...swarmHandlers,
    ...qwen4VizHandlers,
    ...surgeryStudioHandlers,
    ...chatInfoHandlers
  },
  view: renderAppAppView
})
