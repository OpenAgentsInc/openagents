import { Html } from "effect/ui/html"
import { defaultImagePrompt } from "@openagentsinc/shared/wire.ts"
import {
  ActivityGroup,
  MessageActions,
  MessageAttachmentGallery,
  MessageCopyAction,
  MessageError,
  messageErrorLine,
  ModelPicker,
  plainStatusLine,
  statusLineDetail,
  WorkingDirPicker,
  WorkingRow
} from "@openagentsinc/ui/ai"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"
import { isMobileHost } from "../../services/MobileBridge.ts"
import type { OAModelOption } from "@openagentsinc/ui/composer"
import { Icon } from "@openagentsinc/ui/icons"
import { Button, LoadingIndicator, MarkdownView, MoreMenu } from "@openagentsinc/ui/primitives"
import { ComposerStatusBanner, SidebarBackdrop } from "@openagentsinc/ui/workbench"
import {
  APP_PERSONAL_TEAM_VALUE
} from "../teamsProjectsState.ts"
import { renderAppTeamsPane } from "../../pages/TeamsPage.ts"
import { renderAppEnvironmentsPane } from "../../pages/EnvironmentsPage.ts"
import { renderAppProjectsPane } from "../../pages/appProjectsPane.ts"
import { renderAppProjectWorkspacePane } from "../../pages/appProjectWorkspacePane.ts"
import { SplitRoutingBar } from "../../components/SplitRoutingBar.ts"
import { renderAppVoiceScreen } from "../../components/AppVoiceScreen.ts"
import {
  type AppModel,
  isAppInteractiveAuth
} from "../schemas.ts"
import {
  buildAppModelPickerOptions,
  formatAppMessageMetricsText,
  formatAppMessageMetricsTooltip,
  formatLocalBytes,
  formatLocalEta,
  formatLocalSpeed,
  formatServerEngineLabel,
  isAgentQModel,
  isFireworksModel,
  isLocalPsionicModel,
  isNarrowViewport,
  isPsionicErgoLocalModel,
  isPsionicErgoModel,
  isPsionicQwen4Model,
  isAppModelTextOnly,
  isSubqModel,
  psionicTextOnlyTooltip
} from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import { renderAppHeader } from "./headerView.ts"
import { renderAppNavTree } from "./navTreeView.ts"
import { isElectronLocalModelHost } from "../bridge.ts"
import { setLatestAppVoiceModel } from "../subscriptions.ts"
import {
  getAppAccountInitials,
  renderLocalOnlyHomeWidget,
  renderLoginGate
} from "./authAndHomeViews.ts"
import { renderAppSettingsPane } from "./settingsPaneView.ts"
import {
  renderPendingQuestionsStrip,
  selectActivePendingQuestions
} from "./pendingQuestionsView.ts"
import { renderAppSidebar } from "./sidebarView.ts"
import {
  renderBackgroundJobsLiveStrip,
  renderRightSplitPane,
  renderSubagentsLiveStrip
} from "./subagentsAndJobsViews.ts"
import {
  isAppQwen4InferenceVizEligible,
  isQwen4PopoutWindowMode
} from "../qwen4VizHelpers.ts"
import {
  renderQwen4VizPane
} from "./qwen4VizPaneView.ts"
import { renderComposerProviderSetupBanner } from "./composerProviderBannersView.ts"
import { renderSwarmClientPane } from "./swarmClientView.ts"
import { renderSwarmReadOnlyPane } from "./swarmReadOnlyView.ts"
import {
  appThreadViewIsColumn,
  renderAppThreadViewDock,
  renderAppThreadViewPane
} from "./threadViewsView.ts"
import { renderAppDocsPane } from "./docsView.ts"
import {
  renderMobileOfflineTargetNotice,
  renderMobileTargetChip,
  renderMobileTargetHandoffSheet,
  renderMobileTargetSheet
} from "./mobileTargetStripView.ts"
import { renderMobilePairingSheet } from "./mobilePairingSheetView.ts"

export const renderAppAppView = (h: Html.H<AppMsg>, model: AppModel) => {
    setLatestAppVoiceModel(model)
    if (isQwen4PopoutWindowMode()) {
      return h.main
        .class("oa-qwen4-popout-shell")
        .attrs({ "data-testid": "app-qwen4-viz-popout-shell" })
        .children(renderQwen4VizPane(h, model, false))
    }
    if (model.authState === "checking") {
      return h.main
        .class("lw-page")
        .attrs({ "data-testid": "app-auth-checking" })
        .children(LoadingIndicator(h, { size: 18 }))
    }

    if (!isAppInteractiveAuth(model.authState)) {
      return renderLoginGate(h, model)
    }

    const isLocalOnly = model.authState === "local_only"
    const activeModelIsAgentQ = isAgentQModel(model.selectedModel)
    const activeModelIsLocal = isLocalPsionicModel(model.selectedModel)
    const activeModelIsQwen4 = isPsionicQwen4Model(model.selectedModel)
    const activeModelIsErgo = isPsionicErgoModel(model.selectedModel)
    const activeModelIsErgoLocal = isPsionicErgoLocalModel(model.selectedModel)
    const activeModelIsSubq = isSubqModel(model.selectedModel)
    const activeModelIsFireworks = isFireworksModel(model.selectedModel)
    const activeModelIsPsionic =
      activeModelIsLocal || activeModelIsQwen4 || activeModelIsErgo || activeModelIsErgoLocal
    const activeModelBypassesCloudCredits =
      activeModelIsAgentQ || activeModelIsPsionic || activeModelIsSubq || activeModelIsFireworks
    const accountLabel = isLocalOnly
      ? "Local"
      : model.authLabel.trim() || model.authEmail.trim() || "Account"
    const accountEmail = isLocalOnly
      ? "$0.00 · Offline"
      : model.authEmail.trim() || null
    const accountInitials = isLocalOnly ? "LO" : getAppAccountInitials(accountLabel)
    const hasMessages = model.messages.length > 0
    const isLoadingConv = model.loadingConversationId.length > 0
    const localActiveVariant =
      model.localModel !== null
        ? (model.localModel.variants.find((v) => v.id === model.localModel?.activeVariantId) ??
            model.localModel.variants[0] ??
            null)
        : null
    const showLocalOnlyHomeWidget =
      isElectronLocalModelHost() &&
      isLocalOnly &&
      (activeModelIsLocal || activeModelIsAgentQ) &&
      !hasMessages &&
      !isLoadingConv &&
      !Boolean(localActiveVariant?.installed)
    const isBusy = model.submitting || model.streaming
    const activePendingQuestions = selectActivePendingQuestions(model)
    const localCloudBlocked = isLocalOnly && !activeModelBypassesCloudCredits

    const showQwen4HudPill = isAppQwen4InferenceVizEligible(model)

    return h.div
      .class("oa-app-workspace")
      .attrs({
        "data-sidebar-open": model.sidebarOpen ? "true" : "false",
        "data-focus-mode": model.focusMode ? "true" : undefined
      })
      .children(
        renderAppHeader(h, model, isBusy),
        h.div.class("oa-app-body").children(
          model.sidebarOpen
            ? SidebarBackdrop(h, {
                testId: "app-sidebar-backdrop",
                onClose: AppMsg.ClosedSidebar()
              })
            : null,
          // Always present, so it can slide. CSS hides it when closed.
          renderAppSidebar(h, model, {
              isLocalOnly,
              activeModelIsLocal:
                activeModelIsLocal || activeModelIsQwen4 || activeModelIsErgoLocal || activeModelIsAgentQ,
              isBusy,
              accountLabel,
              accountEmail,
              accountInitials
            }),
          renderAppNavTree(h, model),
        h.div.class("oa-app-main").children(
          model.activeView === "settings"
            ? renderAppSettingsPane(h, model, {
                accountLabel,
                accountEmail,
                accountInitials
              })
            : model.activeView === "environments"
              ? renderAppEnvironmentsPane(h, model.env, {
                  activeTeamId: model.tp.activeTeamId,
                  teams: model.tp.teams,
                  handlers: {
                    onRefresh: () => AppMsg.EnvRefreshedAll(),
                    onMapChanged: (map) => AppMsg.EnvMapChanged({ map }),
                    onSelectEnvironment: (envId) => AppMsg.EnvSelectedEnvironment({ envId }),
                    onSelectDesktopHost: (hostId) => AppMsg.EnvSelectedDesktopHost({ hostId }),
                    onStartCreate: () => AppMsg.EnvStartedCreate(),
                    onStartEdit: (envId) => AppMsg.EnvStartedEdit({ envId }),
                    onCancelForm: () => AppMsg.EnvCancelledForm(),
                    onChangeName: (value) =>
                      AppMsg.EnvDraftChanged({ field: "name", value }),
                    onChangeTeamScope: (value) =>
                      AppMsg.EnvDraftChanged({ field: "teamScope", value }),
                    onChangeRepoInput: (value) =>
                      AppMsg.EnvDraftChanged({ field: "repoInput", value }),
                    onAddRepo: () => AppMsg.EnvRepoAdded({}),
                    onQuickAddRepo: (slug) => AppMsg.EnvRepoAdded({ slug }),
                    onRemoveRepo: (slug) => AppMsg.EnvRepoRemoved({ slug }),
                    onChangeSetup: (value) =>
                      AppMsg.EnvDraftChanged({ field: "setup", value }),
                    onSaveEnvironment: () => AppMsg.EnvSavedEnvironment(),
                    onDeleteEnvironment: (envId) => AppMsg.EnvDeletedEnvironment({ envId }),
                    onMintConnectCommand: () => AppMsg.EnvMintConnectCommand(),
                    onDismissConnectCommand: () => AppMsg.EnvConnectCommandDismissed(),
                    onShareConnectCommand: () => AppMsg.EnvSharedConnectCommand(),
                    onOpenPairSheet: () => AppMsg.EnvOpenedPairSheet({}),
                    onClosePairSheet: () => AppMsg.EnvClosedPairSheet(),
                    onPairModeChanged: (mode) => AppMsg.EnvPairDraftChanged({ field: "mode", value: mode }),
                    onPairCodeChanged: (value) => AppMsg.EnvPairDraftChanged({ field: "code", value }),
                    onSubmitPairCode: () => AppMsg.EnvSubmittedPairCode(),
                    onPairLocalOriginChanged: (value) => AppMsg.EnvPairDraftChanged({ field: "origin", value }),
                    onPairLocalTokenChanged: (value) => AppMsg.EnvPairDraftChanged({ field: "token", value }),
                    onSubmitLocalPair: () => AppMsg.EnvSubmittedLocalPair(),
                    onClearLocalPair: () => AppMsg.EnvClearedLocalPair(),
                    onScanPairQr: () => AppMsg.EnvRequestedScanPairQr(),
                    onRevokeHost: (hostId) => AppMsg.EnvRevokedHost({ hostId }),
                    onOpenHostSwarm: (hostId) => AppMsg.SwarmOpenedView({ hostId }),
                    onManageHost: (hostId) => AppMsg.EnvOpenedManageHost({ hostId }),
                    onCloseManageHost: () => AppMsg.EnvClosedManageHost(),
                    onSelectDesktopCwd: (hostId, cwd) => AppMsg.EnvSelectedDesktopCwd({ hostId, cwd }),
                    onRenewHostGrant: (hostId) => AppMsg.EnvRequestedRenewGrant({ hostId }),
                    onHostControl: (hostId, action) => AppMsg.EnvRequestedHostControl({ hostId, action })
                  }
                })
            : model.activeView === "docs"
              ? renderAppDocsPane(h, model)
            : model.activeView === "teams"
              ? renderAppTeamsPane(h, model.tp, {
                  onRefresh: () => AppMsg.TpRefreshedAll(),
                  onMapChanged: (map) => AppMsg.TpTeamsMapChanged({ map }),
                  onSelectActiveTeam: (teamId) =>
                    AppMsg.TpPickedTeamContext({
                      value: teamId ?? APP_PERSONAL_TEAM_VALUE
                    }),
                  onInspectTeam: (teamId) => AppMsg.TpInspectedTeam({ teamId }),
                  onStartCreateTeam: () => AppMsg.TpStartedCreateTeam(),
                  onStartEditTeam: (teamId) => AppMsg.TpStartedEditTeam({ teamId }),
                  onCancelTeamForm: () => AppMsg.TpCancelledTeamForm(),
                  onChangeTeamName: (value) =>
                    AppMsg.TpTeamDraftChanged({ field: "name", value }),
                  onChangeTeamDescription: (value) =>
                    AppMsg.TpTeamDraftChanged({ field: "description", value }),
                  onChangeTeamPlan: (value) =>
                    AppMsg.TpTeamDraftChanged({ field: "plan", value }),
                  onSubmitTeamForm: () => AppMsg.TpSubmittedTeamForm(),
                  onArchiveTeam: (teamId) => AppMsg.TpArchivedTeam({ teamId }),
                  onStartInvite: (teamId) => AppMsg.TpStartedInvite({ teamId }),
                  onChangeInviteEmail: (value) =>
                    AppMsg.TpInviteFieldChanged({ field: "email", value }),
                  onChangeInviteRole: (value) =>
                    AppMsg.TpInviteFieldChanged({ field: "role", value }),
                  onSendInvite: () => AppMsg.TpSentTeamInvite(),
                  onChangeMemberRole: (memberAccountId, role) =>
                    AppMsg.TpChangedMemberRole({ memberAccountId, role }),
                  onRemoveMember: (memberAccountId) =>
                    AppMsg.TpRemovedMember({ memberAccountId }),
                  onAcceptInvite: (inviteId) => AppMsg.TpAcceptedInvite({ inviteId }),
                  onRevokeInvite: (inviteId) => AppMsg.TpRevokedInvite({ inviteId })
                })
              : model.activeView === "projects"
                ? renderAppProjectsPane(h, model.tp, {
                    onRefresh: () => AppMsg.TpRefreshedAll(),
                    onOpenTeams: () => AppMsg.TpOpenedTeams(),
                    onSearchChange: (value) => AppMsg.TpProjectSearchChanged({ value }),
                    onToggleShowArchived: (checked) =>
                      AppMsg.TpToggledShowArchived({ checked }),
                    onOpenProject: (projectId) => AppMsg.TpOpenedProject({ projectId }),
                    onStartNewProject: () => AppMsg.TpStartedNewProject(),
                    onStartEditProject: (projectId) =>
                      AppMsg.TpStartedEditProject({ projectId }),
                    onCancelProjectForm: () => AppMsg.TpCancelledProjectForm(),
                    onChangeName: (value) =>
                      AppMsg.TpProjectDraftChanged({ field: "name", value }),
                    onChangeGoal: (value) =>
                      AppMsg.TpProjectDraftChanged({ field: "goal", value }),
                    onChangeDescription: (value) =>
                      AppMsg.TpProjectDraftChanged({ field: "description", value }),
                    onChangeInstructions: (value) =>
                      AppMsg.TpProjectDraftChanged({ field: "instructions", value }),
                    onChangeRepoInput: (value) =>
                      AppMsg.TpProjectDraftChanged({ field: "repoInput", value }),
                    onAddRepo: () => AppMsg.TpProjectRepoAdded({}),
                    onQuickAddRepo: (slug) => AppMsg.TpProjectRepoAdded({ slug }),
                    onRemoveRepo: (slug) => AppMsg.TpProjectRepoRemoved({ slug }),
                    onChangeVisibility: (value) =>
                      AppMsg.TpProjectDraftChanged({ field: "visibility", value }),
                    onTogglePinned: (checked) =>
                      AppMsg.TpProjectPinnedToggled({ checked }),
                    onToggleAdvanced: (open) =>
                      AppMsg.TpProjectAdvancedToggled({ open }),
                    onSaveProject: () => AppMsg.TpSavedProject(),
                    onToggleArchiveProject: (projectId, archived) =>
                      AppMsg.TpToggledArchiveProject({ projectId, archived }),
                    onDeleteProject: (projectId) => AppMsg.TpDeletedProject({ projectId })
                  })
                : model.activeView === "project"
                  ? renderAppProjectWorkspacePane(h, model.tp, {
                      onBackToProjects: () => AppMsg.TpOpenedProjects(),
                      onRefreshWorkspace: () => AppMsg.TpRefreshedProjectWorkspace(),
                      onSelectTab: (tab) => AppMsg.TpWorkspaceTabSelected({ tab }),
                      onOpenConversation: (conversationId) =>
                        AppMsg.SelectedConversation({ id: conversationId }),
                      onChangeCoordinatorDraft: (value) =>
                        AppMsg.TpCoordinatorDraftChanged({ value }),
                      onSendCoordinatorMessage: () => AppMsg.TpSentCoordinatorMessage(),
                      onChangeThreadTitle: (value) =>
                        AppMsg.TpThreadDraftChanged({ field: "title", value }),
                      onChangeThreadPrompt: (value) =>
                        AppMsg.TpThreadDraftChanged({ field: "prompt", value }),
                      onSpawnThread: () => AppMsg.TpSpawnedProjectThread(),
                      onToggleThreadForm: (open) => AppMsg.TpThreadFormToggled({ open }),
                      onChangeName: (value) =>
                        AppMsg.TpProjectDraftChanged({ field: "name", value }),
                      onChangeGoal: (value) =>
                        AppMsg.TpProjectDraftChanged({ field: "goal", value }),
                      onChangeDescription: (value) =>
                        AppMsg.TpProjectDraftChanged({ field: "description", value }),
                      onChangeInstructions: (value) =>
                        AppMsg.TpProjectDraftChanged({ field: "instructions", value }),
                      onChangeRepoInput: (value) =>
                        AppMsg.TpProjectDraftChanged({ field: "repoInput", value }),
                      onAddRepo: () => AppMsg.TpProjectRepoAdded({}),
                      onQuickAddRepo: (slug) => AppMsg.TpProjectRepoAdded({ slug }),
                      onRemoveRepo: (slug) => AppMsg.TpProjectRepoRemoved({ slug }),
                      onChangeVisibility: (value) =>
                        AppMsg.TpProjectDraftChanged({ field: "visibility", value }),
                      onTogglePinned: (checked) =>
                        AppMsg.TpProjectPinnedToggled({ checked }),
                      onToggleAdvanced: (open) =>
                        AppMsg.TpProjectAdvancedToggled({ open }),
                      onSaveProject: () => AppMsg.TpSavedProject(),
                      onCancelProjectForm: () => AppMsg.TpCancelledProjectForm(),
                      onToggleArchiveProject: (projectId, archived) =>
                        AppMsg.TpToggledArchiveProject({ projectId, archived }),
                      onDeleteProject: (projectId) => AppMsg.TpDeletedProject({ projectId })
                    })
                  : model.activeView === "swarm"
                    ? isElectronLocalModelHost()
                      ? renderSwarmClientPane(h, model)
                      : renderSwarmReadOnlyPane(h, model)
                    : model.activeView === "voice"
                    ? renderAppVoiceScreen(h, model.voice, {
                        onConnect: () => AppMsg.VoiceConnectRequested(),
                        onDisconnect: () => AppMsg.VoiceDisconnectRequested(),
                        onToggleMute: () => AppMsg.VoiceToggledMute(),
                        onInterrupt: () => AppMsg.VoiceInterrupted(),
                        onSelectVoice: (voiceName) =>
                          AppMsg.VoicePresetSelected({ voiceName }),
                        onSelectThinkingLevel: (thinkingLevel) =>
                          AppMsg.VoiceThinkingLevelSelected({ thinkingLevel }),
                        onChangePromptDraft: (value) =>
                          AppMsg.VoicePromptDraftChanged({ value }),
                        onSendPrompt: () => AppMsg.VoicePromptSent(),
                        onQuickPrompt: (text) => AppMsg.VoiceQuickPromptSent({ text }),
                        onToggleMore: () => AppMsg.VoiceMoreToggled(),
                        onToggleKeyPanel: () => AppMsg.VoiceKeyPanelToggled(),
                        onChangeApiKeyDraft: (value) =>
                          AppMsg.VoiceApiKeyDraftChanged({ value }),
                        onSaveApiKey: () => AppMsg.VoiceApiKeySaveRequested(),
                        onClearApiKey: () => AppMsg.VoiceApiKeyClearRequested(),
                        onOpenActionTarget: ({ conversationId, projectId, view }) =>
                          AppMsg.VoiceOpenTargetRequested({ view, projectId, conversationId }),
                        onOpenSavedConversation: (conversationId) =>
                          AppMsg.VoiceOpenTargetRequested({
                            view: "conversation",
                            projectId: null,
                            conversationId
                          })
                      })
                    : (() => {
                      const activeSubagent =
                        model.activeSubagentId !== null
                          ? (model.subagents.find((s) => s.id === model.activeSubagentId) ?? null)
                          : null
                      const activeJob =
                        model.activeJobId !== null
                          ? (model.jobs.find((j) => j.id === model.activeJobId) ?? null)
                          : null
                      const effectiveRightPaneMode:
                        | "closed"
                        | "subagent"
                        | "jobs"
                        | "qwen4_inference" =
                        model.focusMode
                          ? "closed"
                          : showQwen4HudPill && model.rightPaneMode === "qwen4_inference"
                          ? "qwen4_inference"
                          : model.rightPaneMode === "jobs" && activeJob !== null
                            ? "jobs"
                            : model.rightPaneMode === "subagent" && activeSubagent !== null
                              ? "subagent"
                              : "closed"
                      // A view replaces the stream, unless it sits beside it as a column.
                      const threadViewColumn = appThreadViewIsColumn(
                        model,
                        effectiveRightPaneMode !== "closed"
                      )
                      const threadViewPane = renderAppThreadViewPane(h, model, threadViewColumn)
                      const threadViewReplacesStream = threadViewPane !== null && !threadViewColumn
                      return h.div
                        .class("oa-app-content-split")
                        .attrs({
                          "data-right-pane-mode": effectiveRightPaneMode,
                          "data-qwen4-viz-open":
                            effectiveRightPaneMode === "qwen4_inference" ? "true" : "false",
                          "data-subagent-pane-open":
                            effectiveRightPaneMode === "subagent" ? "true" : "false",
                          "data-job-pane-open":
                            effectiveRightPaneMode === "jobs" ? "true" : "false"
                        })
                        .children(
                          h.main
                            .key("app-shell")
                            .class("oa-app-shell")
                            .attrs({ "data-has-messages": hasMessages ? "true" : "false" })
                            .children(
              isLoadingConv && !hasMessages
                ? h.div
                    .key("app-conv-loading")
                    .class("oa-app-conv-loading")
                    .attrs({ "data-testid": "app-conv-loading" })
                    .children(LoadingIndicator(h, { size: 16, label: "Loading chat" }))
                : threadViewReplacesStream
                  ? threadViewPane
                : hasMessages
                  ? h.div
                      .key("app-thread")
                      .class("oa-app-thread")
                      .attrs({ "data-testid": "app-thread" })
                      .children(
                        h.div.class("oa-app-thread-inner").children(
                          ...model.messages.map((msg, msgIndex) => {
                            if (msg.role === "user") {
                              const attachments = msg.attachments ?? []
                              const trimmedText = msg.text.trim()
                              const hideSyntheticCaption =
                                attachments.length > 0 &&
                                trimmedText === defaultImagePrompt(attachments.length)
                              const displayText = hideSyntheticCaption ? "" : msg.text
                              return h.div
                                .key(msg.id)
                                .class("oa-app-msg")
                                .attrs({
                                  "data-role": "user",
                                  "data-message-id": msg.id,
                                  "data-testid": "app-user-msg"
                                })
                                .children(
                                  attachments.length > 0
                                    ? MessageAttachmentGallery(h, {
                                        key: `att-${msg.id}`,
                                        props: { attachments: [...attachments] }
                                      })
                                    : null,
                                  displayText.trim().length > 0
                                    ? h.div.class("oa-app-user-text").children(displayText)
                                    : null
                                )
                            }
                            const hasActivity = msg.activity.length > 0
                            const hasReply = msg.text.length > 0
                            const runningTool = [...msg.activity]
                              .reverse()
                              .find(
                                (item) =>
                                  item.running === true &&
                                  (item.kind === "command" || item.kind === "view")
                              )
                            const hasRunningThought = msg.activity.some(
                              (item) => item.running === true && item.kind === "thought"
                            )
                            const msgModelId = msg.model || model.selectedModel
                            const msgModelLabel =
                              model.availableModels.find((m) => m.id === msgModelId)?.name ??
                              msgModelId
                            const q4Srv = model.localModel?.qwen4?.server
                            const q4LiveStarting =
                              activeModelIsQwen4 && q4Srv?.state === "starting"
                            let workingLabel: string
                            let workingDetail: string | undefined
                            if (activePendingQuestions.length > 0) {
                              workingLabel = "Waiting"
                              workingDetail =
                                activePendingQuestions[0]?.title || msgModelLabel
                            } else if (runningTool) {
                              const rawTarget =
                                (runningTool.kind === "view"
                                  ? runningTool.path
                                  : runningTool.command) ?? ""
                              const trimmedTarget = rawTarget.replace(/\s+/g, " ").trim()
                              const isWebSearchTool =
                                runningTool.kind === "command" &&
                                /^websearch(?:\s+|$)/i.test(trimmedTarget)
                              const isWebFetchTool =
                                runningTool.kind === "command" &&
                                /^webfetch(?:\s+|$)/i.test(trimmedTarget)
                              workingLabel =
                                runningTool.kind === "view"
                                  ? "Reading"
                                  : isWebSearchTool
                                    ? "Searching"
                                    : isWebFetchTool
                                      ? "Fetching"
                                      : "Running"
                              const displayTarget = isWebSearchTool
                                ? trimmedTarget.replace(/^websearch\s*/i, "").trim()
                                : isWebFetchTool
                                  ? trimmedTarget.replace(/^webfetch\s*/i, "").trim()
                                  : trimmedTarget
                              workingDetail =
                                displayTarget || msgModelLabel
                            } else if (hasReply) {
                              workingLabel = "Responding"
                              workingDetail = msgModelLabel
                            } else if (hasRunningThought) {
                              workingLabel = "Thinking"
                              workingDetail = msgModelLabel
                            } else if (msg.statusPhase && msg.statusPhase.length > 0) {
                              workingLabel = msg.statusPhase
                              workingDetail = msg.statusDetail || msgModelLabel
                            } else if (q4LiveStarting) {
                              workingLabel = q4Srv?.startupPhase || "Loading model"
                              workingDetail =
                                q4Srv?.startupDetail ||
                                `Metal 4 · ${formatServerEngineLabel(
                                  q4Srv?.engine ?? null,
                                  model.localModel?.hardware.backend ?? "metal"
                                )}`
                            } else {
                              workingLabel = "Starting"
                              workingDetail = msgModelLabel
                            }

                            return h.div
                              .key(msg.id)
                              .class("oa-app-msg")
                              .attrs({
                                "data-role": "assistant",
                                "data-message-id": msg.id,
                                "data-testid": "app-assistant-msg"
                              })
                              .children(
                                h.div.class("oa-app-assistant").children(
                                  hasActivity
                                    ? ActivityGroup(h, {
                                        key: `act-${msg.id}`,
                                        props: {
                                          items: [...msg.activity],
                                          streaming: msg.streaming,
                                          openableSubagents: true,
                                          ...(msg.durationMs !== null
                                            ? { durationMs: msg.durationMs }
                                            : {})
                                        },
                                        onEmit: {
                                          SelectedSubagent: ({ id }) =>
                                            AppMsg.OpenedSubagent({ id }),
                                          StopSubagent: ({ id }) =>
                                            AppMsg.RequestedStopSubagent({ id })
                                        }
                                      })
                                    : null,
                                  hasReply
                                    ? h.div
                                        .key(`reply-${msg.id}`)
                                        .attrs({ "data-testid": "app-reply" })
                                        .children(
                                          MarkdownView(h, {
                                            content: msg.text,
                                            className: "oa-app-reply",
                                            copyKey: `md-${msg.id}`,
                                            streaming: msg.fadeActive
                                          })
                                        )
                                    : null,
                                  msg.errorText.length > 0
                                    ? (() => {
                                        const asked = model.messages
                                          .slice(0, msgIndex)
                                          .reverse()
                                          .find((prev) => prev.role === "user")
                                        return MessageError(h, {
                                          text: messageErrorLine(msg.errorText),
                                          detail: msg.errorText,
                                          testId: "app-error",
                                          ...(asked !== undefined && !isBusy
                                            ? {
                                                onRetry: AppMsg.SubmittedRichComposer({
                                                  prompt: asked.text,
                                                  attachments: [...(asked.attachments ?? [])]
                                                })
                                              }
                                            : {})
                                        })
                                      })()
                                    : null,
                                  msg.stopped === true && !msg.streaming && msg.errorText.length === 0
                                    ? h.div
                                        .key(`stopped-${msg.id}`)
                                        .attrs({
                                          "data-slot": "message-note",
                                          "data-testid": "app-turn-stopped"
                                        })
                                        .children("Stopped")
                                    : null,
                                  // A running step on the rail already says what the turn is doing.
                                  msg.streaming && (runningTool !== undefined || hasRunningThought)
                                    ? null
                                    : msg.streaming
                                    ? WorkingRow(h, {
                                        label: workingLabel,
                                        ...(workingDetail ? { detail: workingDetail } : {})
                                      })
                                    : (() => {
                                        const metricsText = formatAppMessageMetricsText(msg)
                                        const metricsTooltip = formatAppMessageMetricsTooltip(msg)
                                        const showFooter =
                                          hasReply || metricsText !== undefined
                                        if (!showFooter) return null
                                        return h.div
                                          .key(`footer-${msg.id}`)
                                          .class("oa-app-msg-footer")
                                          .attrs({ "data-testid": "app-msg-footer" })
                                          .children(
                                            MessageActions(h, {
                                              children: [
                                                hasReply
                                                  ? MessageCopyAction(h, {
                                                      key: `copy-${msg.id}`,
                                                      text: msg.text,
                                                      ariaLabel: "Copy response"
                                                    })
                                                  : null,
                                                metricsText !== undefined
                                                  ? h.span
                                                      .class("oa-app-msg-metrics")
                                                      .attrs({
                                                        "data-testid": "app-msg-metrics",
                                                        ...(metricsTooltip !== undefined
                                                          ? { title: metricsTooltip }
                                                          : {})
                                                      })
                                                      .children(metricsText)
                                                  : null,
                                                msg.stats?.fastPath !== undefined &&
                                                !model.streaming &&
                                                msgIndex > 0 &&
                                                model.messages[msgIndex - 1]?.role === "user"
                                                  ? Button(h, {
                                                      key: `escalate-${msg.id}`,
                                                      variant: "ghost",
                                                      size: "xs",
                                                      type: "button",
                                                      className: "oa-app-msg-fastpath-escalate",
                                                      attrs: {
                                                        "data-testid": "app-fastpath-escalate",
                                                        title: "Run this prompt through full Agent Q"
                                                      },
                                                      onClick: () =>
                                                        AppMsg.FastPathEscalateRequested({
                                                          prompt:
                                                            model.messages[msgIndex - 1]?.rawText ||
                                                            model.messages[msgIndex - 1]?.text ||
                                                            "",
                                                          ruleId: msg.stats!.fastPath!.ruleId
                                                        }),
                                                      children: "Run full model"
                                                    })
                                                  : null
                                              ]
                                            })
                                          )
                                      })()
                                )
                              )
                          })
                        )
                      )
                  : showLocalOnlyHomeWidget
                    ? renderLocalOnlyHomeWidget(h, model)
                    : null,
              // On a phone the dock sits above the composer. On desktop it is in the header.
              isNarrowViewport()
                ? h.div.key("app-thread-view-dock").children(renderAppThreadViewDock(h, model))
                : null,
              h.div.key("app-composer").class("oa-app-composer-wrap").children(
                h.div.class("oa-app-composer-col").children(
                  renderBackgroundJobsLiveStrip(h, model),
                  renderSubagentsLiveStrip(h, model),
                  renderPendingQuestionsStrip(h, model, activePendingQuestions),
                  (() => {
                    const providerBanner = renderComposerProviderSetupBanner(h, model, {
                      localCloudBlocked,
                      activeModelIsFireworks,
                      activeModelIsErgo,
                      activeModelIsSubq
                    })
                    if (providerBanner !== undefined) {
                      return providerBanner
                    }
                    if ((!activeModelIsLocal && !activeModelIsQwen4 && !activeModelIsAgentQ) || model.localModel === null) {
                      return null
                    }
                    const lm = model.localModel
                    const serverStarting = activeModelIsQwen4 || activeModelIsAgentQ
                      ? lm.qwen4?.server.state === "starting"
                      : lm.server.state === "starting"
                    if (serverStarting) {
                      const loadingModelName = activeModelIsAgentQ
                        ? "Agent Q"
                        : activeModelIsQwen4
                          ? "Qwen4 35B-A3B"
                          : "Inkling 2 Mini"
                      const srvEngine = activeModelIsQwen4 || activeModelIsAgentQ
                        ? (lm.qwen4?.server.engine ?? null)
                        : lm.server.engine
                      const startupPhase = activeModelIsQwen4 || activeModelIsAgentQ
                        ? (lm.qwen4?.server.startupPhase ?? null)
                        : null
                      const startupDetail = activeModelIsQwen4 || activeModelIsAgentQ
                        ? (lm.qwen4?.server.startupDetail ?? null)
                        : null
                      const engineLabel = formatServerEngineLabel(srvEngine, lm.hardware.backend)
                      // The server's own phase text names internal parts, so the
                      // line is at most three plain words and the rest is the tooltip.
                      return ComposerStatusBanner(h, {
                        key: "app-local-warmup",
                        testId: "app-local-warmup-banner",
                        ring: { state: "working" },
                        title: plainStatusLine(startupPhase ?? "Loading model"),
                        detail:
                          statusLineDetail(startupPhase, startupDetail) ??
                          `${loadingModelName} on ${engineLabel}`
                      })
                    }
                    if (activeModelIsAgentQ) {
                      return null
                    }
                    const activeVariant = activeModelIsQwen4
                      ? (lm.qwen4
                          ? lm.variants.find((v) => v.id === lm.qwen4?.activeVariantId) ?? null
                          : lm.variants.find((v) => v.modelFamily === "qwen4-35b-a3b") ?? null)
                      : (lm.variants.find((v) => v.id === lm.activeVariantId) ?? lm.variants[0] ?? null)
                    const dl = lm.download
                    if (dl.phase === "downloading" || dl.phase === "verifying" || dl.phase === "paused") {
                      const isCompanionDl =
                        dl.variantId === "dspark-mtp" ||
                        dl.variantId === "qwen4-mtp-q4km" ||
                        dl.variantId === "qwen4-mmproj-bf16"
                      if (showLocalOnlyHomeWidget && !isCompanionDl) {
                        return null
                      }
                      const dlLabel =
                        dl.variantId === "dspark-mtp"
                          ? "Fast Decode (DSpark)"
                          : dl.variantId === "qwen4-mtp-q4km"
                            ? "Qwen4 Turbo Decode (MTP)"
                            : dl.variantId === "qwen4-mmproj-bf16"
                              ? "Qwen4 Vision Encoder"
                              : (lm.variants.find((v) => v.id === dl.variantId)?.name ??
                                  (activeModelIsQwen4 ? "Qwen4 35B-A3B" : "Inkling 2 Mini"))
                      const pct =
                        dl.phase === "verifying"
                          ? Math.max(0, Math.min(100, Math.round(dl.verifyPct)))
                          : Math.max(0, Math.min(100, Math.round(dl.pct)))
                      const etaText = formatLocalEta(dl.etaSeconds)
                      const detail =
                        dl.phase === "verifying"
                          ? `Verifying ${dlLabel}`
                          : dl.phase === "paused"
                            ? `${dlLabel} · ${formatLocalBytes(dl.downloadedBytes)} of ${formatLocalBytes(dl.totalBytes)}`
                            : `${formatLocalSpeed(dl.bytesPerSec)}${etaText ? ` · ${etaText} left` : ""}`
                      return ComposerStatusBanner(h, {
                        key: "app-local-download-banner",
                        testId: "app-local-download-banner",
                        ring: dl.phase === "paused" ? { state: "idle" } : { state: "working" },
                        title:
                          dl.phase === "verifying"
                            ? `Verifying ${pct}%`
                            : dl.phase === "paused"
                              ? `Paused ${pct}%`
                              : `${dlLabel} ${pct}%`,
                        detail,
                        action:
                          dl.phase === "downloading"
                            ? isCompanionDl
                              ? Button(h, {
                                  color: "primary",
                                  variant: "solid",
                                  size: "xs",
                                  attrs: { "data-testid": "app-local-composer-cancel-btn" },
                                  onClick: AppMsg.LocalModelClickedCancel(),
                                  children: "Cancel"
                                })
                              : Button(h, {
                                  color: "primary",
                                  variant: "solid",
                                  size: "xs",
                                  attrs: { "data-testid": "app-local-composer-pause-btn" },
                                  onClick: AppMsg.LocalModelClickedPause(),
                                  children: "Pause"
                                })
                            : dl.phase === "paused"
                              ? Button(h, {
                                  color: "primary",
                                  variant: "solid",
                                  size: "xs",
                                  attrs: { "data-testid": "app-local-composer-resume-btn" },
                                  onClick: AppMsg.LocalModelClickedResume({
                                    variantId: dl.variantId || activeVariant?.id
                                  }),
                                  children: "Resume"
                                })
                              : undefined,
                        more: MoreMenu(h, {
                          key: "app-local-composer-more",
                          label: "More",
                          align: "end",
                          side: "top",
                          testId: "app-local-composer-more",
                          items: [{ value: "settings", label: "Local models" }],
                          onPick: (value) =>
                            value === "settings" ? AppMsg.RequestedOpenLocalModelsSettings() : undefined
                        })
                      })
                    }
                    const variantInstalled = activeModelIsQwen4
                      ? Boolean(lm.qwen4?.installed ?? activeVariant?.installed)
                      : Boolean(activeVariant?.installed)
                    if (activeVariant && !variantInstalled) {
                      if (showLocalOnlyHomeWidget) return null
                      const supported = activeModelIsQwen4
                        ? Boolean(lm.qwen4?.supported ?? lm.hardware.supported)
                        : lm.hardware.supported
                      return ComposerStatusBanner(h, {
                        key: "app-local-download-banner",
                        testId: "app-local-download-banner",
                        ring: supported ? { state: "idle" } : { state: "semantic", tone: "alert" },
                        title: supported
                          ? `${activeVariant.name} · ${formatLocalBytes(activeVariant.expectedBytes)}`
                          : "No local hardware",
                        detail: supported
                          ? undefined
                          : activeVariant.hardwareReason ||
                            "Local inference requires Apple Silicon ≥ 12 GB RAM or NVIDIA GPU ≥ 8 GB VRAM.",
                        action: supported
                          ? Button(h, {
                              color: "primary",
                              variant: "solid",
                              size: "xs",
                              disabled: model.localModelActionBusy,
                              attrs: { "data-testid": "app-local-composer-download-btn" },
                              onClick: AppMsg.LocalModelClickedDownload({
                                variantId: activeVariant.id
                              }),
                              children: "Download"
                            })
                          : Button(h, {
                              color: "secondary",
                              variant: "outline",
                              size: "xs",
                              attrs: { "data-testid": "app-local-composer-settings-btn" },
                              onClick: AppMsg.RequestedOpenLocalModelsSettings(),
                              children: "Local models"
                            }),
                        more: supported ? MoreMenu(h, {
                          key: "app-local-composer-more",
                          label: "More",
                          align: "end",
                          side: "top",
                          testId: "app-local-composer-more",
                          items: [{ value: "settings", label: "Local models" }],
                          onPick: (value) =>
                            value === "settings" ? AppMsg.RequestedOpenLocalModelsSettings() : undefined
                        }) : undefined
                      })
                    }
                    return null
                  })(),
                  SplitRoutingBar(h, {
                    key: "app-split-routing-bar",
                    props: {
                      sessionId: model.conversationId || "desktop-draft",
                      selectedModel: model.selectedModel
                    }
                  }),
                  (() => {
                    const RichComposer = OAComposer
                    const placeholderText = "Ask anything"
                    const contextStrip = h.div
                      .class("oa-app-context-strip")
                      .attrs({ "data-testid": "app-context-strip" })
                      .children(
                        WorkingDirPicker(h, {
                          key: "app-cwd-picker",
                          props: {
                            cwd: model.cwd,
                            recentCwds: [...model.recentCwds],
                            disabled: isBusy,
                            testId: "app-cwd-trigger"
                          },
                          onEmit: {
                            RequestedBrowse: () => AppMsg.RequestedPickCwd(),
                            SelectedDirectory: ({ path }) => AppMsg.SelectedCwd({ path })
                          }
                        }),
                        ModelPicker(h, {
                          key: "app-model-picker",
                          props: {
                            open: model.modelPickerOpen,
                            selectedModel: model.selectedModel,
                            models: buildAppModelPickerOptions(model),
                            favoriteModels: [...model.favoriteModels],
                            recentModels: [...model.recentModels],
                            disabled: isBusy,
                            hideTrigger: false,
                            showManageButton: true,
                            manageLabel: isElectronLocalModelHost()
                              ? "Manage models & local weights"
                              : "Model settings",
                            canDownloadLocal:
                              isElectronLocalModelHost() &&
                              model.localModel !== null &&
                              model.localModel.hardware.supported,
                            testId: "app-model-trigger"
                          },
                          onEmit: {
                            RequestedOpen: () => AppMsg.OpenedModelPicker(),
                            RequestedClose: () => AppMsg.ClosedModelPicker(),
                            SelectedModel: ({ modelId }) =>
                              AppMsg.SettingsSelectedModel({ model: modelId }),
                            ToggledFavorite: ({ modelId }) =>
                              AppMsg.ToggledFavoriteModel({ modelId }),
                            RequestedManage: () =>
                              isElectronLocalModelHost()
                                ? AppMsg.RequestedOpenLocalModelsSettings()
                                : AppMsg.RequestedOpenSettings(),
                            RequestedDownloadLocal: ({ modelId }) =>
                              AppMsg.ModelPickerRequestedDownloadLocal(
                                modelId ? { modelId } : {}
                              )
                          }
                        }),
                        !isElectronLocalModelHost()
                          ? renderMobileTargetChip(h, model.env, isBusy)
                          : null
                      )

                    {
                      const oaModels: Array<OAModelOption> = buildAppModelPickerOptions(model).map(
                        (opt) => {
                          const badge = opt.statusBadge ?? opt.costBadge
                          return {
                            id: opt.id,
                            label: opt.name,
                            provider: opt.providerName ?? opt.providerId ?? "OpenAgents",
                            providerIcon:
                              opt.providerId === "agent-q" || opt.id.toLowerCase().startsWith("agent-q")
                                ? ("openagents" as const)
                                : opt.local
                                  ? ("terminal" as const)
                                  : ("sparkles" as const),
                            ...(badge !== undefined ? { badge } : {}),
                            ...(opt.disabled === true ? { disabled: true } : {}),
                            supportsEffort: !opt.local
                          }
                        }
                      )
                      const promptHistory = model.messages
                        .filter((m) => m.role === "user" && m.text.trim().length > 0)
                        .map((m) => ({
                          id: m.id,
                          prompt: m.text.trim(),
                          chips: []
                        }))
                      const mentionThreads = model.conversations.slice(0, 24).map((c) => ({
                        id: c.id,
                        title: c.title || "Untitled conversation",
                        kind: "thread" as const
                      }))
                      // Agent Q only mode (#14457): direct @claude / @agy composer delegates are disabled.
                      const externalDelegates: ReadonlyArray<{
                        readonly id: string
                        readonly label: string
                        readonly mention: string
                        readonly slashCommand: "claude" | "agy"
                        readonly detail: string
                      }> = []
                      const localDictating =
                        model.dictation.status === "starting" ||
                        model.dictation.status === "dictating" ||
                        model.dictation.status === "transcribing" ||
                        model.dictation.status === "downloading"
                      const oaVoiceState = localDictating
                        ? ("dictating" as const)
                        : model.dictation.status === "error"
                          ? ("error" as const)
                          : model.voice.status === "error"
                            ? ("error" as const)
                            : model.voice.status === "connected"
                              ? model.voice.activity === "speaking"
                                ? ("speaking" as const)
                                : model.voice.activity === "thinking"
                                  ? ("thinking" as const)
                                  : ("listening" as const)
                              : ("off" as const)
                      const composerVoicePartial =
                        model.dictation.status === "downloading"
                          ? `Downloading Cohere Transcribe 2 (${model.dictation.downloadPercent ?? 0}%)…`
                          : model.dictation.status === "starting"
                            ? "Starting local dictation…"
                            : model.dictation.status === "transcribing"
                              ? model.dictation.partial || "Transcribing…"
                              : model.dictation.partial

                      return h.div.class("oa-app-form").children(
                        !isElectronLocalModelHost()
                          ? renderMobileOfflineTargetNotice(h, model.env)
                          : null,
                        model.attachmentError !== null
                          ? h.div
                              .key("app-att-error")
                              .class("oa-app-att-error")
                              .attrs({
                                role: "alert",
                                "data-testid": "app-attachment-error"
                              })
                              .children(
                                h.span(model.attachmentError),
                                model.attachmentError.includes("→ Claude Code") ||
                                model.attachmentError.includes("Antigravity")
                                  ? Button(h, {
                                      color: "primary",
                                      variant: "ghost",
                                      size: "2xs",
                                      attrs: { "data-testid": "app-open-delegate-settings-btn" },
                                      onClick: model.attachmentError.includes("Antigravity")
                                        ? AppMsg.RequestedOpenAntigravitySettings()
                                        : AppMsg.RequestedOpenClaudeDelegateSettings(),
                                      children: "Open Settings"
                                    })
                                  : null,
                                Button(h, {
                                  color: "secondary",
                                  variant: "ghost",
                                  size: "2xs",
                                  uniform: true,
                                  attrs: { "aria-label": "Dismiss attachment error" },
                                  onClick: AppMsg.DismissedAttachmentError(),
                                  children: Icon(h, { name: "x", size: 14 })
                                })
                              )
                          : null,
                        RichComposer(h, {
                          key: "desktop-oa-composer",
                          props: {
                            sessionId: model.conversationId || "desktop-draft",
                            draftKey: model.conversationId || "desktop-draft",
                            // Phones use the plain text field: it follows the system keyboard.
                            editorEngine: isMobileHost() ? "textarea" : "prosemirror",
                            models: oaModels,
                            model: model.selectedModel,
                            ...(model.streaming ? {} : { placeholder: placeholderText }),
                            controlSize: "sm",
                            compactNotch: false,
                            showContextStrip: false,
                            showModelPicker: false,
                            sendDisabled: localCloudBlocked,
                            ...(isAppModelTextOnly(model.selectedModel, model.localModel)
                              ? {
                                  attachDisabledReason: psionicTextOnlyTooltip(model.selectedModel)
                                }
                              : {}),
                            running: model.streaming,
                            dispatchMode: model.composerDispatchMode,
                            queuedTurns: model.queuedFollowUps
                              .filter((q) => q.conversationId === model.conversationId)
                              .map((q) => ({
                                id: q.id,
                                text: q.text,
                                ...(q.attachments ? { attachments: [...q.attachments] } : {}),
                                ...(q.fileAttachments
                                  ? { fileAttachments: [...q.fileAttachments] }
                                  : {}),
                                ...(q.chips ? { contextChips: [...q.chips] } : {}),
                                createdAtMs: q.createdAtMs,
                                updatedAtMs: q.createdAtMs
                              })),
                            submitting:
                              model.submitting ||
                              model.processingImages ||
                              model.loadingConversationId.length > 0,
                            autoFocus: true,
                            ariaLabel: "Message",
                            textareaTestId: "app-input",
                            sendAriaLabel: "Submit",
                            stopAriaLabel: "Stop",
                            sendTestId: "app-submit",
                            stopTestId: "app-stop",
                            testId: "app-composer-bar",
                            allowMultiModel: false,
                            promptHistory,
                            mentionThreads,
                            ...(externalDelegates.length > 0 ? { externalDelegates } : {}),
                            ...(model.tbenchTasks.length > 0
                              ? { tbenchTasks: model.tbenchTasks }
                              : {}),
                            voiceState: oaVoiceState,
                            voiceDuplexActive: model.voice.status === "connected",
                            voiceLevel: localDictating
                              ? model.dictation.level
                              : Math.max(model.voice.inputLevel, model.voice.outputLevel),
                            voicePartial: composerVoicePartial,
                            voiceError: model.dictation.error ?? model.voice.error
                          },
                          onEmit: {
                            Submitted: ({
                              action,
                              attachments,
                              chips,
                              fileAttachments,
                              model: selected,
                              prompt
                            }) =>
                              AppMsg.SubmittedRichComposer({
                                prompt,
                                attachments: [...attachments],
                                ...(fileAttachments !== undefined
                                  ? { fileAttachments: [...fileAttachments] }
                                  : {}),
                                ...(chips !== undefined ? { chips: [...chips] } : {}),
                                ...(action !== undefined ? { action } : {}),
                                model: selected
                              }),
                            SubmittedMultiModel: ({ prompt, attachments, fileAttachments, chips }) =>
                              AppMsg.SubmittedRichComposer({
                                prompt,
                                attachments: [...attachments],
                                ...(fileAttachments !== undefined
                                  ? { fileAttachments: [...fileAttachments] }
                                  : {}),
                                ...(chips !== undefined ? { chips: [...chips] } : {})
                              }),
                            RequestedTargetHandoff: () => undefined,
                            ChangedDraft: ({ prompt }) => AppMsg.DraftChanged({ value: prompt }),
                            Stopped: () => AppMsg.Interrupt(),
                            ChangedModel: ({ model: nextModel }) =>
                              AppMsg.SettingsSelectedModel({ model: nextModel }),
                            ChangedEffort: () => undefined,
                            ChangedRuntimeMode: () => undefined,
                            ChangedDispatchMode: ({ mode }) =>
                              AppMsg.ChangedComposerDispatchMode({ mode }),
                            RequestedSendQueuedNow: ({ id }) =>
                              AppMsg.RequestedSendQueuedNow({ id }),
                            RequestedRemoveQueued: ({ id }) =>
                              AppMsg.RequestedRemoveQueued({ id }),
                            SavedQueuedEdit: ({ id, prompt }) =>
                              AppMsg.SavedQueuedEdit({ id, text: prompt }),
                            ExecutedSlashCommand: ({ command, args }) => {
                              if (command === "model") return AppMsg.OpenedModelPicker()
                              if (command === "clear") return AppMsg.StartedNewConversation()
                              if (command === "tbench") {
                                return AppMsg.SubmittedRichComposer({
                                  prompt: args.trim().length > 0 ? `/tbench ${args.trim()}` : "/tbench",
                                  attachments: []
                                })
                              }
                              if (command === "plan" && args.trim().length > 0) {
                                return AppMsg.SubmittedRichComposer({
                                  prompt: `/plan ${args.trim()}`,
                                  attachments: []
                                })
                              }
                              if (command === "docs") {
                                return args.trim().length > 0
                                  ? AppMsg.SubmittedRichComposer({
                                      prompt: `/docs ${args.trim()}`,
                                      attachments: []
                                    })
                                  : AppMsg.SelectedThreadView({ view: "doc" })
                              }
                              return undefined
                            },
                            UpdatedStashEntries: () => undefined,
                            RequestedOpenEnvironments: () =>
                              isLocalOnly
                                ? AppMsg.RequestedPickCwd()
                                : AppMsg.EnvOpenedEnvironments(),
                            RequestedIngestUrl: () => undefined,
                            ToggledDictation: () => AppMsg.LocalDictationToggled(),
                            ToggledLiveVoice: () => AppMsg.ToggledVoiceView(),
                            StoppedVoice: () =>
                              localDictating
                                ? AppMsg.LocalDictationStopped()
                                : AppMsg.ToggledVoiceView()
                          }
                        }),
                        contextStrip,
                        !isElectronLocalModelHost()
                          ? renderMobileTargetSheet(h, model.env)
                          : null,
                        !isElectronLocalModelHost()
                          ? renderMobileTargetHandoffSheet(h, model.env)
                          : null,
                        !isElectronLocalModelHost()
                          ? renderMobilePairingSheet(h, model.env, {
                              onClose: () => AppMsg.EnvClosedPairSheet(),
                              onChangeMode: (mode) => AppMsg.EnvPairDraftChanged({ field: "mode", value: mode }),
                              onChangeCode: (value) => AppMsg.EnvPairDraftChanged({ field: "code", value }),
                              onSubmitCode: () => AppMsg.EnvSubmittedPairCode(),
                              onChangeLocalOrigin: (value) => AppMsg.EnvPairDraftChanged({ field: "origin", value }),
                              onChangeLocalToken: (value) => AppMsg.EnvPairDraftChanged({ field: "token", value }),
                              onSubmitLocalPair: () => AppMsg.EnvSubmittedLocalPair(),
                              onClearLocalPair: () => AppMsg.EnvClearedLocalPair(),
                              ...(isMobileHost()
                                ? { onScanQr: () => AppMsg.EnvRequestedScanPairQr() }
                                : {})
                            })
                          : null
                      )
                    }
                  })()
                )
              )
            ),
            threadViewColumn ? threadViewPane : null,
            effectiveRightPaneMode !== "closed"
              ? renderRightSplitPane(h, model, {
                  effectiveMode: effectiveRightPaneMode,
                  activeSubagent,
                  activeJob
                })
              : null
          )
              })()
        )
        )
      )
}
