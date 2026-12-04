import { Html } from "effect/ui/html"
import { defaultImagePrompt, MAX_IMAGE_ATTACHMENTS } from "@openagentsinc/shared/wire.ts"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import {
  ActivityGroup,
  MessageAttachmentGallery,
  MessageCopyAction,
  ModelPicker,
  WorkingDirPicker,
  WorkingRow
} from "@openagentsinc/ui/ai"
import { ComposerBar } from "@openagentsinc/ui/composer"
import type { OAModelOption } from "@openagentsinc/ui/composer"
import { Icon } from "@openagentsinc/ui/icons"
import { Button, LoadingIndicator, MarkdownView } from "@openagentsinc/ui/primitives"
import { SidebarBackdrop, SidebarIconButton } from "@openagentsinc/ui/workbench"
import { getDesktopComposer } from "../composerHost.ts"
import {
  APP_PERSONAL_TEAM_VALUE,
  renderAppProjectsPane,
  renderAppProjectWorkspacePane,
  renderAppTeamsPane
} from "../../components/AppTeamsProjects.ts"
import { renderAppEnvironmentsPane } from "../../components/AppEnvironments.ts"
import {
  renderAppVoiceMiniPill,
  renderAppVoiceScreen
} from "../../components/AppVoiceScreen.ts"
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
  isAppModelTextOnly,
  isFireworksModel,
  isLocalPsionicModel,
  isPsionicErgoLocalModel,
  isPsionicErgoModel,
  isPsionicQwen4Model,
  isSubqModel,
  psionicTextOnlyTooltip
} from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import { isElectronLocalModelHost } from "../bridge.ts"
import { setLatestAppVoiceModel } from "../subscriptions.ts"
import {
  getAppAccountInitials,
  renderClaimCreditsGate,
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
  renderQwen4HeaderHudPill,
  renderQwen4VizPane
} from "./qwen4VizPaneView.ts"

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
    const activeModelIsLocal = isLocalPsionicModel(model.selectedModel)
    const activeModelIsQwen4 = isPsionicQwen4Model(model.selectedModel)
    const activeModelIsErgo = isPsionicErgoModel(model.selectedModel)
    const activeModelIsErgoLocal = isPsionicErgoLocalModel(model.selectedModel)
    const activeModelIsSubq = isSubqModel(model.selectedModel)
    const activeModelIsFireworks = isFireworksModel(model.selectedModel)
    const activeModelIsPsionic =
      activeModelIsLocal || activeModelIsQwen4 || activeModelIsErgo || activeModelIsErgoLocal
    const activeModelTextOnly = isAppModelTextOnly(model.selectedModel, model.localModel)
    const activeModelBypassesCloudCredits =
      activeModelIsPsionic || activeModelIsSubq || activeModelIsFireworks
    const shouldShowClaimGate =
      !isLocalOnly &&
      (model.creditsClaimModalOpen ||
        (!activeModelBypassesCloudCredits &&
          model.credits.loaded &&
          !model.credits.starterClaimed &&
          !model.credits.starterCapReached &&
          model.credits.balanceUsdMicros <= 0 &&
          !model.creditsClaimDismissed))
    if (shouldShowClaimGate) {
      return renderClaimCreditsGate(h, model)
    }

    const accountLabel = isLocalOnly
      ? "Local Mode"
      : model.authLabel.trim() || model.authEmail.trim() || "Account"
    const accountEmail = isLocalOnly
      ? activeModelIsSubq
        ? "SubQ Savant · 4M Context (BYOK)"
        : activeModelIsFireworks
          ? "Fireworks AI · DeepSeek V4.1 Flash Ultra-fast"
          : activeModelIsQwen4
            ? "Offline · Qwen4 35B-A3B ($0.00)"
            : activeModelIsErgoLocal
              ? "Offline · Ergo E32 Maya-S ($0.00)"
              : activeModelIsErgo
                ? "Psionic · Amazon Ergo 1.1T ($0.00)"
                : "Offline · Inkling 2 Mini ($0.00)"
      : model.authEmail.trim() || null
    const accountInitials = isLocalOnly ? "LO" : getAppAccountInitials(accountLabel)
    const sidebarCreditsBadge =
      activeModelIsSubq
        ? "BYOK (SubQ)"
        : activeModelIsFireworks
          ? "BYOK (Fireworks)"
          : activeModelIsErgo || activeModelIsErgoLocal
            ? "$0.00 (Ergo)"
            : activeModelIsQwen4
              ? "$0.00 (Qwen4)"
              : activeModelIsLocal || isLocalOnly
                ? "$0.00 (Local)"
                : model.credits.loaded
                  ? formatUsdCredits(model.credits.balanceUsdMicros)
                  : null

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
      activeModelIsLocal &&
      !hasMessages &&
      !isLoadingConv &&
      !Boolean(localActiveVariant?.installed)
    const isBusy = model.submitting || model.streaming
    const activePendingQuestions = selectActivePendingQuestions(model)
    const localCloudBlocked = isLocalOnly && !activeModelBypassesCloudCredits
    const canSubmit =
      !model.submitting &&
      !isLoadingConv &&
      !model.processingImages &&
      !localCloudBlocked &&
      (model.draft.trim().length > 0 || (!isBusy && !activeModelTextOnly && model.attachments.length > 0))
    const atAttachmentLimit = model.attachments.length >= MAX_IMAGE_ATTACHMENTS
    const attachDisabled =
      activeModelTextOnly || isBusy || isLoadingConv || model.processingImages || atAttachmentLimit

    const runningSubagents = model.subagents.filter((s) => s.status === "running").length
    const hasSubagents = model.subagents.length > 0
    const runningJobs = model.jobs.filter((j) => j.status === "running").length
    const showJobsHeaderPill =
      runningJobs > 0 || (model.rightPaneMode === "jobs" && model.activeJobId !== null)
    const showQwen4HudPill = isAppQwen4InferenceVizEligible(model)

    return h.div
      .class("oa-app-workspace")
      .attrs({ "data-sidebar-open": model.sidebarOpen ? "true" : "false" })
      .children(
        h.header
          .class("oa-app-header")
          .attrs({
            "data-slot": "app-header",
            "data-testid": "app-header",
            "data-sidebar-open": model.sidebarOpen ? "true" : "false"
          })
          .children(
            h.div.class("oa-app-header-left").children(
              SidebarIconButton(h, {
                icon: "panel-left",
                label: model.sidebarOpen ? "Hide sidebar" : "Show sidebar",
                title: model.sidebarOpen ? "Hide sidebar (⌘B)" : "Show sidebar (⌘B)",
                className: "oa-app-sidebar-toggle",
                testId: "app-sidebar-toggle",
                onClick: AppMsg.ToggledSidebar()
              }),
              SidebarIconButton(h, {
                icon: "mic",
                label:
                  model.activeView === "voice"
                    ? "Close Voice"
                    : `Voice (${model.voice.voiceName})`,
                title:
                  model.voice.status === "connected"
                    ? `Live Voice connected (${model.voice.voiceName} · ${model.voice.model})`
                    : `Start Live Voice with Sarah (${model.voice.voiceName} · ${model.voice.model})`,
                active:
                  model.activeView === "voice" ||
                  model.voice.status === "connected" ||
                  model.voice.status === "connecting",
                className:
                  model.voice.status === "connected"
                    ? "oa-app-voice-toggle oa-app-voice-toggle-live"
                    : "oa-app-voice-toggle",
                testId: "app-header-voice-btn",
                onClick: AppMsg.ToggledVoiceView()
              }),
              model.activeView === "project"
                ? Button(h, {
                    size: "xs",
                    variant: "ghost",
                    color: "secondary",
                    attrs: { "data-testid": "app-project-back" },
                    onClick: AppMsg.TpOpenedProjects(),
                    children: [
                      Icon(h, { name: "arrow-left", size: 13 }),
                      h.span("Projects")
                    ]
                  })
                : model.activeView !== "chat"
                  ? Button(h, {
                      size: "xs",
                      variant: "ghost",
                      color: "secondary",
                      attrs: { "data-testid": "app-settings-back" },
                      onClick:
                        model.activeView === "settings"
                          ? AppMsg.ClosedSettings()
                          : AppMsg.TpBackToChat(),
                      children: [
                        Icon(h, { name: "arrow-left", size: 13 }),
                        h.span("Back to chat")
                      ]
                    })
                  : null
            ),
            (model.activeView !== "voice" &&
              (model.voice.status === "connected" || model.voice.status === "connecting")) ||
            (model.activeView === "chat" &&
              (showQwen4HudPill || showJobsHeaderPill || hasSubagents))
              ? h.div.class("oa-app-header-right").children(
                  model.voice.status === "connected" || model.voice.status === "connecting"
                    ? renderAppVoiceMiniPill(h, model.voice, {
                        onExpand: () =>
                          AppMsg.VoiceOpenTargetRequested({
                            view: "voice",
                            projectId: null,
                            conversationId: null
                          }),
                        onToggleMute: () => AppMsg.VoiceToggledMute(),
                        onDisconnect: () => AppMsg.VoiceDisconnectRequested()
                      })
                    : null,
                  model.activeView === "chat" ? renderQwen4HeaderHudPill(h, model) : null,
                  model.activeView === "chat" && showJobsHeaderPill
                    ? Button(h, {
                        key: "app-header-jobs-btn",
                        color: "secondary",
                        variant: "outline",
                        size: "xs",
                        pill: true,
                        selected:
                          model.rightPaneMode === "jobs" && model.activeJobId !== null,
                        className: "oa-subagents-header-pill oa-jobs-header-pill",
                        attrs: {
                          "data-active":
                            model.rightPaneMode === "jobs" && model.activeJobId !== null
                              ? "true"
                              : undefined,
                          "data-running": runningJobs > 0 ? "true" : undefined,
                          "data-testid": "app-header-jobs-btn",
                          title: "Toggle background jobs output pane"
                        },
                        onClick: AppMsg.ToggledJobPane(),
                        children: [
                          runningJobs > 0
                            ? Icon(h, { name: "loader", size: 12, className: "oa-ai-spin" })
                            : Icon(h, { name: "terminal", size: 12 }),
                          h.span(
                            runningJobs > 0
                              ? `${runningJobs} ${runningJobs === 1 ? "job" : "jobs"} running`
                              : `${model.jobs.length} ${model.jobs.length === 1 ? "job" : "jobs"}`
                          )
                        ]
                      })
                    : null,
                  model.activeView === "chat" && hasSubagents
                    ? Button(h, {
                        key: "app-header-subagents-btn",
                        color: "secondary",
                        variant: "outline",
                        size: "xs",
                        pill: true,
                        selected:
                          model.rightPaneMode === "subagent" &&
                          model.activeSubagentId !== null,
                        className: "oa-subagents-header-pill",
                        attrs: {
                          "data-active":
                            model.rightPaneMode === "subagent" &&
                            model.activeSubagentId !== null
                              ? "true"
                              : undefined,
                          "data-running": runningSubagents > 0 ? "true" : undefined,
                          "data-testid": "app-header-subagents-btn",
                          title: "Toggle subagents transcript pane"
                        },
                        onClick: AppMsg.ToggledSubagentPane(),
                        children: [
                          runningSubagents > 0
                            ? Icon(h, { name: "loader", size: 12, className: "oa-ai-spin" })
                            : Icon(h, { name: "bot", size: 12 }),
                          h.span(
                            runningSubagents > 0
                              ? `${runningSubagents} ${runningSubagents === 1 ? "subagent" : "subagents"} running`
                              : `${model.subagents.length} ${model.subagents.length === 1 ? "subagent" : "subagents"}`
                          )
                        ]
                      })
                    : null
                )
              : null
          ),
        h.div.class("oa-app-body").children(
          model.sidebarOpen
            ? SidebarBackdrop(h, {
                testId: "app-sidebar-backdrop",
                onClose: AppMsg.ClosedSidebar()
              })
            : null,
          model.sidebarOpen
          ? renderAppSidebar(h, model, {
              isLocalOnly,
              activeModelIsLocal:
                activeModelIsLocal || activeModelIsQwen4 || activeModelIsErgoLocal,
              isBusy,
              accountLabel,
              accountEmail,
              accountInitials,
              sidebarCreditsBadge
            })
          : null,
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
                    onSelectTab: (tab) => AppMsg.EnvTabSelected({ tab }),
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
                    onRevokeHost: (hostId) => AppMsg.EnvRevokedHost({ hostId })
                  }
                })
            : model.activeView === "teams"
              ? renderAppTeamsPane(h, model.tp, {
                  onRefresh: () => AppMsg.TpRefreshedAll(),
                  onSelectTab: (tab) => AppMsg.TpTeamsTabSelected({ tab }),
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
                      onSaveProject: () => AppMsg.TpSavedProject(),
                      onCancelProjectForm: () => AppMsg.TpCancelledProjectForm(),
                      onToggleArchiveProject: (projectId, archived) =>
                        AppMsg.TpToggledArchiveProject({ projectId, archived }),
                      onDeleteProject: (projectId) => AppMsg.TpDeletedProject({ projectId })
                    })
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
                        showQwen4HudPill && model.rightPaneMode === "qwen4_inference"
                          ? "qwen4_inference"
                          : model.rightPaneMode === "jobs" && activeJob !== null
                            ? "jobs"
                            : model.rightPaneMode === "subagent" && activeSubagent !== null
                              ? "subagent"
                              : "closed"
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
                : hasMessages
                  ? h.div
                      .key("app-thread")
                      .class("oa-app-thread")
                      .attrs({ "data-testid": "app-thread" })
                      .children(
                        h.div.class("oa-app-thread-inner").children(
                          ...model.messages.map((msg) => {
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
                                .attrs({ "data-role": "user", "data-testid": "app-user-msg" })
                                .children(
                                  h.div.class("oa-app-user-bubble").children(
                                    attachments.length > 0
                                      ? MessageAttachmentGallery(h, {
                                          key: `att-${msg.id}`,
                                          props: { attachments: [...attachments] }
                                        })
                                      : null,
                                    displayText.trim().length > 0
                                      ? h.div.class("oa-app-user-bubble-text").children(displayText)
                                      : null
                                  )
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
                              workingLabel = "Waiting for your answer…"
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
                                  ? "Reading file…"
                                  : isWebSearchTool
                                    ? "Searching web…"
                                    : isWebFetchTool
                                      ? "Fetching web page…"
                                      : "Running command…"
                              const displayTarget = isWebSearchTool
                                ? trimmedTarget.replace(/^websearch\s*/i, "").trim()
                                : isWebFetchTool
                                  ? trimmedTarget.replace(/^webfetch\s*/i, "").trim()
                                  : trimmedTarget
                              workingDetail =
                                displayTarget.length > 72
                                  ? `${displayTarget.slice(0, 69)}…`
                                  : displayTarget || msgModelLabel
                            } else if (hasReply) {
                              workingLabel = "Responding…"
                              workingDetail = msgModelLabel
                            } else if (hasRunningThought) {
                              workingLabel = "Thinking…"
                              workingDetail = msgModelLabel
                            } else if (msg.statusPhase && msg.statusPhase.length > 0) {
                              workingLabel = msg.statusPhase
                              workingDetail = msg.statusDetail || msgModelLabel
                            } else if (q4LiveStarting) {
                              workingLabel = q4Srv?.startupPhase || "Loading Qwen4 35B-A3B…"
                              workingDetail =
                                q4Srv?.startupDetail ||
                                `Metal 4 · ${formatServerEngineLabel(
                                  q4Srv?.engine ?? null,
                                  model.localModel?.hardware.backend ?? "metal"
                                )}`
                            } else {
                              workingLabel = "Preparing response…"
                              workingDetail = msgModelLabel
                            }

                            return h.div
                              .key(msg.id)
                              .class("oa-app-msg")
                              .attrs({
                                "data-role": "assistant",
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
                                            streaming: msg.fadeActive
                                          })
                                        )
                                    : null,
                                  msg.errorText.length > 0
                                    ? h.div
                                        .key(`err-${msg.id}`)
                                        .class("oa-app-error")
                                        .attrs({ "data-testid": "app-error" })
                                        .children(msg.errorText)
                                    : null,
                                  msg.streaming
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
                                              : null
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
              h.div.key("app-composer").class("oa-app-composer-wrap").children(
                h.div.class("oa-app-composer-col").children(
                  renderBackgroundJobsLiveStrip(h, model),
                  renderSubagentsLiveStrip(h, model),
                  renderPendingQuestionsStrip(h, model, activePendingQuestions),
                  (() => {
                    if (localCloudBlocked) {
                      const selectedCloudName =
                        model.availableModels.find((m) => m.id === model.selectedModel)?.name ??
                        model.selectedModel
                      return h.div
                        .key("app-local-cloud-auth-banner")
                        .class("oa-app-local-composer-banner")
                        .attrs({
                          role: "status",
                          "data-testid": "app-local-cloud-auth-banner"
                        })
                        .children(
                          h.div.class("oa-app-local-composer-banner-copy").children(
                            h.div.class("oa-app-local-composer-banner-title").children(
                              Icon(h, { name: "lock", size: 13 }),
                              h.span(
                                `Sign in to run ${selectedCloudName} on OpenAgents Cloud, or switch back to Inkling 2 Mini ($0 Local).`
                              )
                            )
                          ),
                          h.div.class("oa-app-local-composer-banner-actions").children(
                            Button(h, {
                              color: "primary",
                              variant: "solid",
                              size: "xs",
                              attrs: { "data-testid": "app-local-cloud-signin-btn" },
                              onClick: AppMsg.RequestedSignInFromLocalOnly(),
                              children: "Sign in"
                            }),
                            Button(h, {
                              color: "secondary",
                              variant: "outline",
                              size: "xs",
                              attrs: { "data-testid": "app-local-cloud-switch-local-btn" },
                              onClick: AppMsg.SettingsSelectedModel({
                                model: "psionic/inkling-2-mini"
                              }),
                              children: "Use Inkling 2 Mini ($0)"
                            })
                          )
                        )
                    }
                    if (activeModelIsFireworks && isElectronLocalModelHost()) {
                      const fw = model.fireworksStatus
                      const readyOrPending = Boolean(
                        fw?.reachable || (fw?.hasApiKey && fw.checkedAtMs === 0)
                      )
                      if (!readyOrPending && !model.fireworksActionBusy) {
                        const titleText =
                          fw && fw.hasApiKey
                            ? `Fireworks AI authentication failed${fw.error ? ` (${fw.error})` : ""}.`
                            : "Add your Fireworks AI API key in Settings to chat with DeepSeek V4.1 Flash Ultra-fast."
                        return h.div
                          .key("app-fireworks-setup-banner")
                          .class("oa-app-local-composer-banner")
                          .attrs({
                            role: "status",
                            "data-testid": "app-fireworks-setup-banner"
                          })
                          .children(
                            h.div.class("oa-app-local-composer-banner-copy").children(
                              h.div.class("oa-app-local-composer-banner-title").children(
                                Icon(h, { name: "sparkles", size: 13 }),
                                h.span(titleText)
                              )
                            ),
                            h.div.class("oa-app-local-composer-banner-actions").children(
                              Button(h, {
                                color: "primary",
                                variant: "solid",
                                size: "xs",
                                attrs: { "data-testid": "app-fireworks-configure-btn" },
                                onClick: AppMsg.RequestedOpenFireworksSettings(),
                                children: fw?.hasApiKey ? "Settings" : "Add API Key"
                              }),
                              fw?.hasApiKey
                                ? Button(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "xs",
                                    disabled: model.fireworksActionBusy,
                                    attrs: { "data-testid": "app-fireworks-retry-btn" },
                                    onClick: AppMsg.FireworksClickedTest(),
                                    children: model.fireworksActionBusy ? "Checking…" : "Retry"
                                  })
                                : null
                            )
                          )
                      }
                      return null
                    }
                    if (activeModelIsErgo && isElectronLocalModelHost()) {
                      const es = model.ergoStatus
                      if (!es || !es.reachable) {
                        const titleText =
                          es && es.configured
                            ? `Amazon Ergo 1.1T server unreachable at ${es.url}${es.error ? ` (${es.error})` : ""}.`
                            : "Configure your Psionic Ergo 1.1T server URL (e.g. http://127.0.0.1:8091/v1) to chat with Ergo 1.1T."
                        return h.div
                          .key("app-ergo-setup-banner")
                          .class("oa-app-local-composer-banner")
                          .attrs({
                            role: "status",
                            "data-testid": "app-ergo-setup-banner"
                          })
                          .children(
                            h.div.class("oa-app-local-composer-banner-copy").children(
                              h.div.class("oa-app-local-composer-banner-title").children(
                                Icon(h, { name: "globe", size: 13 }),
                                h.span(titleText)
                              )
                            ),
                            h.div.class("oa-app-local-composer-banner-actions").children(
                              Button(h, {
                                color: "primary",
                                variant: "solid",
                                size: "xs",
                                attrs: { "data-testid": "app-ergo-configure-btn" },
                                onClick: AppMsg.RequestedOpenErgoSettings(),
                                children: es?.configured ? "Settings" : "Configure Server"
                              }),
                              es?.configured
                                ? Button(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "xs",
                                    disabled: model.ergoActionBusy,
                                    attrs: { "data-testid": "app-ergo-retry-btn" },
                                    onClick: AppMsg.ErgoClickedTest(),
                                    children: model.ergoActionBusy ? "Checking…" : "Retry"
                                  })
                                : null
                            )
                          )
                      }
                      return null
                    }
                    if (activeModelIsSubq && isElectronLocalModelHost()) {
                      const sq = model.subqStatus
                      if (!sq || !sq.configured || (sq.error && !sq.reachable)) {
                        const titleText =
                          sq && sq.configured
                            ? `SubQ Savant check failed (${sq.error ?? "unreachable"}).`
                            : "Add your SubQ API key in Settings to chat with SubQ Savant (4M context)."
                        return h.div
                          .key("app-subq-setup-banner")
                          .class("oa-app-local-composer-banner")
                          .attrs({
                            role: "status",
                            "data-testid": "app-subq-setup-banner"
                          })
                          .children(
                            h.div.class("oa-app-local-composer-banner-copy").children(
                              h.div.class("oa-app-local-composer-banner-title").children(
                                Icon(h, { name: "key", size: 13 }),
                                h.span(titleText)
                              )
                            ),
                            h.div.class("oa-app-local-composer-banner-actions").children(
                              Button(h, {
                                color: "primary",
                                variant: "solid",
                                size: "xs",
                                attrs: { "data-testid": "app-subq-configure-btn" },
                                onClick: AppMsg.RequestedOpenSubqSettings(),
                                children: sq?.configured ? "Settings" : "Configure API Key"
                              }),
                              sq?.configured
                                ? Button(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "xs",
                                    disabled: model.subqActionBusy,
                                    attrs: { "data-testid": "app-subq-retry-btn" },
                                    onClick: AppMsg.SubqClickedTest(),
                                    children: model.subqActionBusy ? "Checking…" : "Retry"
                                  })
                                : null
                            )
                          )
                      }
                      return null
                    }
                    if ((!activeModelIsLocal && !activeModelIsQwen4) || model.localModel === null) {
                      return null
                    }
                    const lm = model.localModel
                    const serverStarting = activeModelIsQwen4
                      ? lm.qwen4?.server.state === "starting"
                      : lm.server.state === "starting"
                    if (serverStarting) {
                      const loadingModelName = activeModelIsQwen4 ? "Qwen4 35B-A3B" : "Inkling 2 Mini"
                      const srvEngine = activeModelIsQwen4 ? (lm.qwen4?.server.engine ?? null) : lm.server.engine
                      const startupPhase = activeModelIsQwen4 ? (lm.qwen4?.server.startupPhase ?? null) : null
                      const startupDetail = activeModelIsQwen4 ? (lm.qwen4?.server.startupDetail ?? null) : null
                      const warmupText = startupPhase
                        ? startupDetail
                          ? `${startupPhase} · ${startupDetail}`
                          : startupPhase
                        : `Loading ${loadingModelName} on ${formatServerEngineLabel(
                            srvEngine,
                            lm.hardware.backend
                          )}…`
                      return h.div
                        .key("app-local-warmup")
                        .class("oa-app-local-warmup")
                        .attrs({
                          role: "status",
                          "data-testid": "app-local-warmup-banner"
                        })
                        .children(
                          LoadingIndicator(h, { size: 12, label: startupPhase || `Loading ${loadingModelName}` }),
                          h.span(warmupText)
                        )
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
                          ? `Verifying ${dlLabel} SHA-256… ${pct}%`
                          : dl.phase === "paused"
                            ? `${dlLabel} paused at ${pct}% (${formatLocalBytes(dl.downloadedBytes)} / ${formatLocalBytes(dl.totalBytes)})`
                            : `Downloading ${dlLabel}… ${pct}% · ${formatLocalSpeed(dl.bytesPerSec)}${etaText ? ` · ${etaText} left` : ""}`
                      return h.div
                        .key("app-local-download-banner")
                        .class("oa-app-local-composer-banner")
                        .attrs({
                          role: "status",
                          "data-testid": "app-local-download-banner"
                        })
                        .children(
                          h.div.class("oa-app-local-composer-banner-copy").children(
                            h.div.class("oa-app-local-composer-banner-title").children(
                              dl.phase === "paused"
                                ? Icon(h, { name: "download", size: 13 })
                                : LoadingIndicator(h, { size: 12, label: `Downloading ${dlLabel}` }),
                              h.span(detail)
                            ),
                            h.div.class("oa-app-local-progress-track").children(
                              h.div
                                .class("oa-app-local-progress-fill")
                                .attrs({ style: `width: ${pct}%` })
                            )
                          ),
                          h.div.class("oa-app-local-composer-banner-actions").children(
                            dl.phase === "downloading"
                              ? isCompanionDl
                                ? Button(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "xs",
                                    attrs: { "data-testid": "app-local-composer-cancel-btn" },
                                    onClick: AppMsg.LocalModelClickedCancel(),
                                    children: "Cancel"
                                  })
                                : Button(h, {
                                    color: "secondary",
                                    variant: "outline",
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
                                : null,
                            Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "xs",
                              attrs: { "data-testid": "app-local-composer-settings-btn" },
                              onClick: AppMsg.RequestedOpenLocalModelsSettings(),
                              children: "Local Models"
                            })
                          )
                        )
                    }
                    const variantInstalled = activeModelIsQwen4
                      ? Boolean(lm.qwen4?.installed ?? activeVariant?.installed)
                      : Boolean(activeVariant?.installed)
                    if (activeVariant && !variantInstalled) {
                      if (showLocalOnlyHomeWidget) return null
                      const supported = activeModelIsQwen4
                        ? Boolean(lm.qwen4?.supported ?? lm.hardware.supported)
                        : lm.hardware.supported
                      return h.div
                        .key("app-local-download-banner")
                        .class("oa-app-local-composer-banner")
                        .attrs({
                          role: "status",
                          "data-testid": "app-local-download-banner"
                        })
                        .children(
                          h.div.class("oa-app-local-composer-banner-copy").children(
                            h.div.class("oa-app-local-composer-banner-title").children(
                              Icon(h, { name: supported ? "download" : "warning", size: 13 }),
                              h.span(
                                supported
                                  ? `Download ${activeVariant.name} (${formatLocalBytes(activeVariant.expectedBytes)}) to run locally at $0.00.`
                                  : activeVariant.hardwareReason ||
                                    "Local inference requires Apple Silicon ≥ 12 GB RAM or NVIDIA GPU ≥ 8 GB VRAM."
                              )
                            )
                          ),
                          h.div.class("oa-app-local-composer-banner-actions").children(
                            supported
                              ? Button(h, {
                                  color: "primary",
                                  variant: "solid",
                                  size: "xs",
                                  disabled: model.localModelActionBusy,
                                  attrs: { "data-testid": "app-local-composer-download-btn" },
                                  onClick: AppMsg.LocalModelClickedDownload({
                                    variantId: activeVariant.id
                                  }),
                                  children: [
                                    Icon(h, { name: "download", size: 12 }),
                                    h.span("Download")
                                  ]
                                })
                              : null,
                            Button(h, {
                              color: "secondary",
                              variant: "outline",
                              size: "xs",
                              attrs: { "data-testid": "app-local-composer-settings-btn" },
                              onClick: AppMsg.RequestedOpenLocalModelsSettings(),
                              children: "Local Models"
                            })
                          )
                        )
                    }
                    return null
                  })(),
                  (() => {
                    const RichComposer = getDesktopComposer()
                    const placeholderText = showLocalOnlyHomeWidget
                      ? model.localModel?.hardware.probed && !model.localModel.hardware.supported
                        ? "Sign in or import a local model to chat"
                        : "Download Inkling 2 Mini above to start chatting locally"
                      : "Ask OpenAgents"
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
                        RichComposer === null
                          ? h.span
                              .class("oa-app-context-sep")
                              .attrs({ "aria-hidden": "true" })
                          : null,
                        ModelPicker(h, {
                          key: "app-model-picker",
                          props: {
                            open: model.modelPickerOpen,
                            selectedModel: model.selectedModel,
                            models: buildAppModelPickerOptions(model),
                            favoriteModels: [...model.favoriteModels],
                            recentModels: [...model.recentModels],
                            disabled: isBusy,
                            hideTrigger: RichComposer !== null,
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
                        })
                      )

                    if (RichComposer !== null) {
                      const oaModels: Array<OAModelOption> = buildAppModelPickerOptions(model).map(
                        (opt) => {
                          const badge = opt.statusBadge ?? opt.costBadge
                          return {
                            id: opt.id,
                            label: opt.name,
                            provider: opt.providerName ?? opt.providerId ?? "OpenAgents",
                            providerIcon: opt.local ? ("terminal" as const) : ("sparkles" as const),
                            ...(badge !== undefined ? { badge } : {}),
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
                      const externalDelegates = isElectronLocalModelHost()
                        ? [
                            ...(model.claudeDelegateStatus?.enabled === true
                              ? [
                                  {
                                    id: "claude",
                                    label: "@claude",
                                    mention: "@claude",
                                    slashCommand: "claude" as const,
                                    detail: "Delegate task to local Claude Code (Agent SDK)"
                                  }
                                ]
                              : []),
                            ...(model.antigravity.status?.enabled === true
                              ? [
                                  {
                                    id: "antigravity",
                                    label: "@agy",
                                    mention: "@agy",
                                    slashCommand: "agy" as const,
                                    detail: "Delegate task to local Google Antigravity (ACP)"
                                  }
                                ]
                              : [])
                          ]
                        : []
                      const oaVoiceState =
                        model.voice.status === "error"
                          ? ("error" as const)
                          : model.voice.status === "connected"
                            ? model.voice.activity === "speaking"
                              ? ("speaking" as const)
                              : model.voice.activity === "thinking"
                                ? ("thinking" as const)
                                : ("listening" as const)
                            : ("off" as const)

                      return h.div.class("oa-app-form").children(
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
                                model.attachmentError.includes("External Delegates") ||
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
                                  children: Icon(h, { name: "x", size: 12 })
                                })
                              )
                          : null,
                        RichComposer(h, {
                          key: "desktop-oa-composer",
                          props: {
                            sessionId: model.conversationId || "desktop-draft",
                            draftKey: model.conversationId || "desktop-draft",
                            editorEngine: "prosemirror",
                            models: oaModels,
                            model: model.selectedModel,
                            ...(model.streaming ? {} : { placeholder: placeholderText }),
                            controlSize: "sm",
                            compactNotch: false,
                            showContextStrip: false,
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
                            voiceState: oaVoiceState,
                            voiceDuplexActive: model.voice.status === "connected",
                            voiceLevel: Math.max(model.voice.inputLevel, model.voice.outputLevel),
                            voiceError: model.voice.error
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
                              if (command === "plan" && args.trim().length > 0) {
                                return AppMsg.SubmittedRichComposer({
                                  prompt: `/plan ${args.trim()}`,
                                  attachments: []
                                })
                              }
                              return undefined
                            },
                            UpdatedStashEntries: () => undefined,
                            RequestedOpenEnvironments: () =>
                              isLocalOnly
                                ? AppMsg.RequestedPickCwd()
                                : AppMsg.EnvOpenedEnvironments(),
                            RequestedIngestUrl: () => undefined,
                            ToggledDictation: () => AppMsg.ToggledVoiceView(),
                            ToggledLiveVoice: () => AppMsg.ToggledVoiceView(),
                            StoppedVoice: () => AppMsg.ToggledVoiceView()
                          }
                        }),
                        contextStrip
                      )
                    }

                    return h.form
                      .class("oa-app-form")
                      .on(
                        "submit",
                        () =>
                          isBusy && model.draft.trim().length === 0
                            ? AppMsg.Interrupt()
                            : AppMsg.Submit(),
                        {
                          preventDefault: true
                        }
                      )
                      .children(
                        ComposerBar(h, {
                          draft: model.draft,
                          placeholder: placeholderText,
                          draggingImages: model.draggingImages,
                          attachments: model.attachments,
                          processingImages: model.processingImages,
                          attachmentError: model.attachmentError,
                          attachDisabled,
                          attachTitle: activeModelTextOnly
                            ? psionicTextOnlyTooltip(model.selectedModel)
                            : atAttachmentLimit
                              ? `Maximum ${MAX_IMAGE_ATTACHMENTS} images attached`
                              : "Attach images (or paste / drag & drop)",
                          attachAriaLabel: activeModelTextOnly
                            ? psionicTextOnlyTooltip(model.selectedModel)
                            : "Attach image",
                          isBusy,
                          canSubmit,
                          onDraftChanged: (value): AppMsg => AppMsg.DraftChanged({ value }),
                          onSubmit: AppMsg.Submit() as AppMsg,
                          onInterrupt: AppMsg.Interrupt() as AppMsg,
                          onAddedImageFiles: (files): AppMsg | undefined =>
                            files.length > 0 ? AppMsg.AddedImageFiles({ files }) : undefined,
                          onRemovedAttachment: (id): AppMsg => AppMsg.RemovedAttachment({ id }),
                          onDismissedAttachmentError: AppMsg.DismissedAttachmentError() as AppMsg
                        }),
                        contextStrip
                      )
                  })()
                )
              )
            ),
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
