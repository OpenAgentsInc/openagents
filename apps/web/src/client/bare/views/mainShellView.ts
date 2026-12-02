import { Html } from "effect/ui/html"
import { defaultImagePrompt, MAX_IMAGE_ATTACHMENTS } from "@openagentsinc/shared/wire.ts"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import { ActivityGroup } from "@openagentsinc/ui/ai/ActivityGroup.ts"
import {
  attachmentPreviewUrl,
  ImageAttachmentActionButton,
  ImageFilePickerControl,
  MessageAttachmentGallery
} from "@openagentsinc/ui/ai/ImageAttachments.ts"
import { MessageCopyAction, WorkingRow } from "@openagentsinc/ui/ai/Message.ts"
import { Button } from "@openagentsinc/ui/Button.ts"
import { Icon } from "@openagentsinc/ui/Icon.ts"
import { LoadingIndicator } from "@openagentsinc/ui/Indicator.ts"
import { MarkdownView } from "@openagentsinc/ui/Markdown.ts"
import {
  SidebarBackdrop,
  SidebarIconButton
} from "@openagentsinc/ui/Sidebar.ts"
import { Textarea } from "@openagentsinc/ui/Textarea.ts"
import { ModelPicker } from "@openagentsinc/ui/ModelPicker.ts"
import { WorkingDirPicker } from "@openagentsinc/ui/WorkingDirPicker.ts"
import {
  DesktopIdeWorkbench,
  hasElectronIdeBridge
} from "../../components/DesktopIdeWorkbench.ts"
import {
  BARE_PERSONAL_TEAM_VALUE,
  renderBareProjectsPane,
  renderBareProjectWorkspacePane,
  renderBareTeamsPane
} from "../../components/BareTeamsProjects.ts"
import {
  renderBareVoiceMiniPill,
  renderBareVoiceScreen
} from "../../components/BareVoiceScreen.ts"
import {
  type BareModel,
  isBareInteractiveAuth
} from "../schemas.ts"
import {
  buildBareModelPickerOptions,
  formatBareMessageMetricsText,
  formatBareMessageMetricsTooltip,
  formatLocalBytes,
  formatLocalEta,
  formatLocalSpeed,
  formatServerEngineLabel,
  isFireworksModel,
  isLocalPsionicModel,
  isPsionicErgoModel,
  isSubqModel,
  LOCAL_MODEL_TEXT_ONLY_TOOLTIP
} from "../helpers.ts"
import { BareMsg } from "../msg.ts"
import {
  IMAGE_ACCEPT_ATTR,
  isElectronLocalModelHost,
} from "../bridge.ts"
import { setLatestBareVoiceModel } from "../subscriptions.ts"
import {
  getBareAccountInitials,
  renderClaimCreditsGate,
  renderLocalOnlyHomeWidget,
  renderLoginGate
} from "./authAndHomeViews.ts"
import { renderBareSettingsPane } from "./settingsPaneView.ts"
import { renderBareSidebar } from "./sidebarView.ts"
import {
  renderBackgroundJobsLiveStrip,
  renderRightSplitPane,
  renderSubagentsLiveStrip
} from "./subagentsAndJobsViews.ts"

export const renderBareAppView = (h: Html.H<BareMsg>, model: BareModel) => {
    setLatestBareVoiceModel(model)
    if (model.authState === "checking") {
      return h.main
        .class("lw-page")
        .attrs({ "data-testid": "bare-auth-checking" })
        .children(LoadingIndicator(h, { size: 18 }))
    }

    if (!isBareInteractiveAuth(model.authState)) {
      return renderLoginGate(h, model)
    }

    const isLocalOnly = model.authState === "local_only"
    const activeModelIsLocal = isLocalPsionicModel(model.selectedModel)
    const activeModelIsErgo = isPsionicErgoModel(model.selectedModel)
    const activeModelIsSubq = isSubqModel(model.selectedModel)
    const activeModelIsFireworks = isFireworksModel(model.selectedModel)
    const activeModelIsPsionic = activeModelIsLocal || activeModelIsErgo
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

    const ideBridgeAvailable = hasElectronIdeBridge()
    const accountLabel = isLocalOnly
      ? "Local Mode"
      : model.authLabel.trim() || model.authEmail.trim() || "Account"
    const accountEmail = isLocalOnly
      ? activeModelIsSubq
        ? "SubQ Savant · 4M Context (BYOK)"
        : activeModelIsFireworks
          ? "Fireworks AI · DeepSeek V4.1 Flash Ultra-fast"
          : activeModelIsErgo
            ? "Psionic · Amazon Ergo 1.1T ($0.00)"
            : "Offline · Inkling 2 Mini ($0.00)"
      : model.authEmail.trim() || null
    const accountInitials = isLocalOnly ? "LO" : getBareAccountInitials(accountLabel)
    const sidebarCreditsBadge =
      activeModelIsSubq
        ? "BYOK (SubQ)"
        : activeModelIsFireworks
          ? "BYOK (Fireworks)"
          : activeModelIsErgo
            ? "$0.00 (Ergo)"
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
    const localCloudBlocked = isLocalOnly && !activeModelBypassesCloudCredits
    const canSubmit =
      !isBusy &&
      !isLoadingConv &&
      !model.processingImages &&
      !localCloudBlocked &&
      (model.draft.trim().length > 0 || (!activeModelIsPsionic && model.attachments.length > 0))
    const atAttachmentLimit = model.attachments.length >= MAX_IMAGE_ATTACHMENTS
    const attachDisabled =
      activeModelIsLocal || isBusy || isLoadingConv || model.processingImages || atAttachmentLimit

    const runningSubagents = model.subagents.filter((s) => s.status === "running").length
    const hasSubagents = model.subagents.length > 0
    const runningJobs = model.jobs.filter((j) => j.status === "running").length
    const hasJobs = model.jobs.length > 0

    return h.div
      .class("oa-bare-workspace")
      .attrs({ "data-sidebar-open": model.sidebarOpen ? "true" : "false" })
      .children(
        h.header
          .class("oa-bare-header")
          .attrs({
            "data-slot": "bare-header",
            "data-testid": "bare-header",
            "data-sidebar-open": model.sidebarOpen ? "true" : "false"
          })
          .children(
            h.div.class("oa-bare-header-left").children(
              SidebarIconButton(h, {
                icon: "panel-left",
                label: model.sidebarOpen ? "Hide sidebar" : "Show sidebar",
                title: model.sidebarOpen ? "Hide sidebar (⌘B)" : "Show sidebar (⌘B)",
                className: "oa-bare-sidebar-toggle",
                testId: "bare-sidebar-toggle",
                onClick: BareMsg.ToggledSidebar()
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
                    ? "oa-bare-voice-toggle oa-bare-voice-toggle-live"
                    : "oa-bare-voice-toggle",
                testId: "bare-header-voice-btn",
                onClick: BareMsg.ToggledVoiceView()
              }),
              model.activeView === "project"
                ? Button(h, {
                    size: "xs",
                    variant: "ghost",
                    color: "secondary",
                    attrs: { "data-testid": "bare-project-back" },
                    onClick: BareMsg.TpOpenedProjects(),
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
                      attrs: { "data-testid": "bare-settings-back" },
                      onClick:
                        model.activeView === "settings"
                          ? BareMsg.ClosedSettings()
                          : BareMsg.TpBackToChat(),
                      children: [
                        Icon(h, { name: "arrow-left", size: 13 }),
                        h.span("Back to chat")
                      ]
                    })
                  : null
            ),
            (model.activeView !== "voice" &&
              (model.voice.status === "connected" || model.voice.status === "connecting")) ||
            (model.activeView === "chat" && (hasJobs || hasSubagents))
              ? h.div.class("oa-bare-header-right").children(
                  model.voice.status === "connected" || model.voice.status === "connecting"
                    ? renderBareVoiceMiniPill(h, model.voice, {
                        onExpand: () =>
                          BareMsg.VoiceOpenTargetRequested({
                            view: "voice",
                            projectId: null,
                            conversationId: null
                          }),
                        onToggleMute: () => BareMsg.VoiceToggledMute(),
                        onDisconnect: () => BareMsg.VoiceDisconnectRequested()
                      })
                    : null,
                  model.activeView === "chat" && hasJobs
                    ? Button(h, {
                        key: "bare-header-jobs-btn",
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
                          "data-testid": "bare-header-jobs-btn",
                          title: "Toggle background jobs output pane"
                        },
                        onClick: BareMsg.ToggledJobPane(),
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
                        key: "bare-header-subagents-btn",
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
                          "data-testid": "bare-header-subagents-btn",
                          title: "Toggle subagents transcript pane"
                        },
                        onClick: BareMsg.ToggledSubagentPane(),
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
        h.div.class("oa-bare-body").children(
          model.sidebarOpen
            ? SidebarBackdrop(h, {
                testId: "bare-sidebar-backdrop",
                onClose: BareMsg.ClosedSidebar()
              })
            : null,
          model.sidebarOpen
          ? renderBareSidebar(h, model, {
              isLocalOnly,
              activeModelIsLocal,
              isBusy,
              accountLabel,
              accountEmail,
              accountInitials,
              sidebarCreditsBadge
            })
          : null,
        h.div.class("oa-bare-main").children(
          model.activeView === "settings"
            ? renderBareSettingsPane(h, model, {
                accountLabel,
                accountEmail,
                accountInitials
              })
            : model.activeView === "teams"
              ? renderBareTeamsPane(h, model.tp, {
                  onRefresh: () => BareMsg.TpRefreshedAll(),
                  onSelectTab: (tab) => BareMsg.TpTeamsTabSelected({ tab }),
                  onSelectActiveTeam: (teamId) =>
                    BareMsg.TpPickedTeamContext({
                      value: teamId ?? BARE_PERSONAL_TEAM_VALUE
                    }),
                  onInspectTeam: (teamId) => BareMsg.TpInspectedTeam({ teamId }),
                  onStartCreateTeam: () => BareMsg.TpStartedCreateTeam(),
                  onStartEditTeam: (teamId) => BareMsg.TpStartedEditTeam({ teamId }),
                  onCancelTeamForm: () => BareMsg.TpCancelledTeamForm(),
                  onChangeTeamName: (value) =>
                    BareMsg.TpTeamDraftChanged({ field: "name", value }),
                  onChangeTeamDescription: (value) =>
                    BareMsg.TpTeamDraftChanged({ field: "description", value }),
                  onChangeTeamPlan: (value) =>
                    BareMsg.TpTeamDraftChanged({ field: "plan", value }),
                  onSubmitTeamForm: () => BareMsg.TpSubmittedTeamForm(),
                  onArchiveTeam: (teamId) => BareMsg.TpArchivedTeam({ teamId }),
                  onChangeInviteEmail: (value) =>
                    BareMsg.TpInviteFieldChanged({ field: "email", value }),
                  onChangeInviteRole: (value) =>
                    BareMsg.TpInviteFieldChanged({ field: "role", value }),
                  onSendInvite: () => BareMsg.TpSentTeamInvite(),
                  onChangeMemberRole: (memberAccountId, role) =>
                    BareMsg.TpChangedMemberRole({ memberAccountId, role }),
                  onRemoveMember: (memberAccountId) =>
                    BareMsg.TpRemovedMember({ memberAccountId }),
                  onAcceptInvite: (inviteId) => BareMsg.TpAcceptedInvite({ inviteId }),
                  onRevokeInvite: (inviteId) => BareMsg.TpRevokedInvite({ inviteId })
                })
              : model.activeView === "projects"
                ? renderBareProjectsPane(h, model.tp, {
                    onRefresh: () => BareMsg.TpRefreshedAll(),
                    onOpenTeams: () => BareMsg.TpOpenedTeams(),
                    onSearchChange: (value) => BareMsg.TpProjectSearchChanged({ value }),
                    onToggleShowArchived: (checked) =>
                      BareMsg.TpToggledShowArchived({ checked }),
                    onOpenProject: (projectId) => BareMsg.TpOpenedProject({ projectId }),
                    onStartNewProject: () => BareMsg.TpStartedNewProject(),
                    onStartEditProject: (projectId) =>
                      BareMsg.TpStartedEditProject({ projectId }),
                    onCancelProjectForm: () => BareMsg.TpCancelledProjectForm(),
                    onChangeName: (value) =>
                      BareMsg.TpProjectDraftChanged({ field: "name", value }),
                    onChangeGoal: (value) =>
                      BareMsg.TpProjectDraftChanged({ field: "goal", value }),
                    onChangeDescription: (value) =>
                      BareMsg.TpProjectDraftChanged({ field: "description", value }),
                    onChangeInstructions: (value) =>
                      BareMsg.TpProjectDraftChanged({ field: "instructions", value }),
                    onChangeRepoInput: (value) =>
                      BareMsg.TpProjectDraftChanged({ field: "repoInput", value }),
                    onAddRepo: () => BareMsg.TpProjectRepoAdded({}),
                    onQuickAddRepo: (slug) => BareMsg.TpProjectRepoAdded({ slug }),
                    onRemoveRepo: (slug) => BareMsg.TpProjectRepoRemoved({ slug }),
                    onChangeVisibility: (value) =>
                      BareMsg.TpProjectDraftChanged({ field: "visibility", value }),
                    onTogglePinned: (checked) =>
                      BareMsg.TpProjectPinnedToggled({ checked }),
                    onSaveProject: () => BareMsg.TpSavedProject(),
                    onToggleArchiveProject: (projectId, archived) =>
                      BareMsg.TpToggledArchiveProject({ projectId, archived }),
                    onDeleteProject: (projectId) => BareMsg.TpDeletedProject({ projectId })
                  })
                : model.activeView === "project"
                  ? renderBareProjectWorkspacePane(h, model.tp, {
                      onBackToProjects: () => BareMsg.TpOpenedProjects(),
                      onRefreshWorkspace: () => BareMsg.TpRefreshedProjectWorkspace(),
                      onSelectTab: (tab) => BareMsg.TpWorkspaceTabSelected({ tab }),
                      onOpenConversation: (conversationId) =>
                        BareMsg.SelectedConversation({ id: conversationId }),
                      onChangeCoordinatorDraft: (value) =>
                        BareMsg.TpCoordinatorDraftChanged({ value }),
                      onSendCoordinatorMessage: () => BareMsg.TpSentCoordinatorMessage(),
                      onChangeThreadTitle: (value) =>
                        BareMsg.TpThreadDraftChanged({ field: "title", value }),
                      onChangeThreadPrompt: (value) =>
                        BareMsg.TpThreadDraftChanged({ field: "prompt", value }),
                      onSpawnThread: () => BareMsg.TpSpawnedProjectThread(),
                      onChangeName: (value) =>
                        BareMsg.TpProjectDraftChanged({ field: "name", value }),
                      onChangeGoal: (value) =>
                        BareMsg.TpProjectDraftChanged({ field: "goal", value }),
                      onChangeDescription: (value) =>
                        BareMsg.TpProjectDraftChanged({ field: "description", value }),
                      onChangeInstructions: (value) =>
                        BareMsg.TpProjectDraftChanged({ field: "instructions", value }),
                      onChangeRepoInput: (value) =>
                        BareMsg.TpProjectDraftChanged({ field: "repoInput", value }),
                      onAddRepo: () => BareMsg.TpProjectRepoAdded({}),
                      onQuickAddRepo: (slug) => BareMsg.TpProjectRepoAdded({ slug }),
                      onRemoveRepo: (slug) => BareMsg.TpProjectRepoRemoved({ slug }),
                      onChangeVisibility: (value) =>
                        BareMsg.TpProjectDraftChanged({ field: "visibility", value }),
                      onTogglePinned: (checked) =>
                        BareMsg.TpProjectPinnedToggled({ checked }),
                      onSaveProject: () => BareMsg.TpSavedProject(),
                      onCancelProjectForm: () => BareMsg.TpCancelledProjectForm(),
                      onToggleArchiveProject: (projectId, archived) =>
                        BareMsg.TpToggledArchiveProject({ projectId, archived }),
                      onDeleteProject: (projectId) => BareMsg.TpDeletedProject({ projectId })
                    })
                  : model.activeView === "voice"
                    ? renderBareVoiceScreen(h, model.voice, {
                        onConnect: () => BareMsg.VoiceConnectRequested(),
                        onDisconnect: () => BareMsg.VoiceDisconnectRequested(),
                        onToggleMute: () => BareMsg.VoiceToggledMute(),
                        onInterrupt: () => BareMsg.VoiceInterrupted(),
                        onSelectVoice: (voiceName) =>
                          BareMsg.VoicePresetSelected({ voiceName }),
                        onSelectThinkingLevel: (thinkingLevel) =>
                          BareMsg.VoiceThinkingLevelSelected({ thinkingLevel }),
                        onChangePromptDraft: (value) =>
                          BareMsg.VoicePromptDraftChanged({ value }),
                        onSendPrompt: () => BareMsg.VoicePromptSent(),
                        onQuickPrompt: (text) => BareMsg.VoiceQuickPromptSent({ text }),
                        onToggleKeyPanel: () => BareMsg.VoiceKeyPanelToggled(),
                        onChangeApiKeyDraft: (value) =>
                          BareMsg.VoiceApiKeyDraftChanged({ value }),
                        onSaveApiKey: () => BareMsg.VoiceApiKeySaveRequested(),
                        onClearApiKey: () => BareMsg.VoiceApiKeyClearRequested(),
                        onOpenActionTarget: ({ conversationId, projectId, view }) =>
                          BareMsg.VoiceOpenTargetRequested({ view, projectId, conversationId }),
                        onOpenSavedConversation: (conversationId) =>
                          BareMsg.VoiceOpenTargetRequested({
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
                      const effectiveRightPaneMode: "closed" | "subagent" | "jobs" =
                        model.rightPaneMode === "jobs" && activeJob !== null
                          ? "jobs"
                          : model.rightPaneMode === "subagent" && activeSubagent !== null
                            ? "subagent"
                            : "closed"
                      return h.div
                        .class("oa-bare-content-split")
                        .attrs({
                          "data-right-pane-mode": effectiveRightPaneMode,
                          "data-subagent-pane-open":
                            effectiveRightPaneMode === "subagent" ? "true" : "false",
                          "data-job-pane-open":
                            effectiveRightPaneMode === "jobs" ? "true" : "false"
                        })
                        .children(
                          h.main
                            .key("bare-shell")
                            .class("oa-bare-shell")
                            .attrs({ "data-has-messages": hasMessages ? "true" : "false" })
                            .children(
              isLoadingConv && !hasMessages
                ? h.div
                    .key("bare-conv-loading")
                    .class("oa-bare-conv-loading")
                    .attrs({ "data-testid": "bare-conv-loading" })
                    .children(LoadingIndicator(h, { size: 16, label: "Loading chat" }))
                : hasMessages
                  ? h.div
                      .key("bare-thread")
                      .class("oa-bare-thread")
                      .attrs({ "data-testid": "bare-thread" })
                      .children(
                        h.div.class("oa-bare-thread-inner").children(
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
                                .class("oa-bare-msg")
                                .attrs({ "data-role": "user", "data-testid": "bare-user-msg" })
                                .children(
                                  h.div.class("oa-bare-user-bubble").children(
                                    attachments.length > 0
                                      ? MessageAttachmentGallery(h, {
                                          key: `att-${msg.id}`,
                                          props: { attachments: [...attachments] }
                                        })
                                      : null,
                                    displayText.trim().length > 0
                                      ? h.div.class("oa-bare-user-bubble-text").children(displayText)
                                      : null
                                  )
                                )
                            }
                            const hasActivity = msg.activity.length > 0
                            const hasReply = msg.text.length > 0
                            const hasRunningTool = msg.activity.some(
                              (item) =>
                                item.running === true &&
                                (item.kind === "command" || item.kind === "view")
                            )
                            const hasRunningThought = msg.activity.some(
                              (item) => item.running === true && item.kind === "thought"
                            )
                            const workingLabel = hasReply
                              ? "Responding…"
                              : hasRunningTool
                                ? "Working…"
                                : hasRunningThought
                                  ? "Thinking…"
                                  : "Working…"

                            return h.div
                              .key(msg.id)
                              .class("oa-bare-msg")
                              .attrs({
                                "data-role": "assistant",
                                "data-testid": "bare-assistant-msg"
                              })
                              .children(
                                h.div.class("oa-bare-assistant").children(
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
                                            BareMsg.OpenedSubagent({ id }),
                                          StopSubagent: ({ id }) =>
                                            BareMsg.RequestedStopSubagent({ id })
                                        }
                                      })
                                    : null,
                                  hasReply
                                    ? h.div
                                        .key(`reply-${msg.id}`)
                                        .attrs({ "data-testid": "bare-reply" })
                                        .children(
                                          MarkdownView(h, {
                                            content: msg.text,
                                            className: "oa-bare-reply",
                                            streaming: msg.fadeActive
                                          })
                                        )
                                    : null,
                                  msg.errorText.length > 0
                                    ? h.div
                                        .key(`err-${msg.id}`)
                                        .class("oa-bare-error")
                                        .attrs({ "data-testid": "bare-error" })
                                        .children(msg.errorText)
                                    : null,
                                  msg.streaming
                                    ? WorkingRow(h, {
                                        label: workingLabel
                                      })
                                    : (() => {
                                        const metricsText = formatBareMessageMetricsText(msg)
                                        const metricsTooltip = formatBareMessageMetricsTooltip(msg)
                                        const showFooter =
                                          hasReply || metricsText !== undefined
                                        if (!showFooter) return null
                                        return h.div
                                          .key(`footer-${msg.id}`)
                                          .class("oa-bare-msg-footer")
                                          .attrs({ "data-testid": "bare-msg-footer" })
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
                                                  .class("oa-bare-msg-metrics")
                                                  .attrs({
                                                    "data-testid": "bare-msg-metrics",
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
              h.div.key("bare-composer").class("oa-bare-composer-wrap").children(
                h.div.class("oa-bare-composer-col").children(
                  renderBackgroundJobsLiveStrip(h, model),
                  renderSubagentsLiveStrip(h, model),
                  (() => {
                    if (localCloudBlocked) {
                      const selectedCloudName =
                        model.availableModels.find((m) => m.id === model.selectedModel)?.name ??
                        model.selectedModel
                      return h.div
                        .key("bare-local-cloud-auth-banner")
                        .class("oa-bare-local-composer-banner")
                        .attrs({
                          role: "status",
                          "data-testid": "bare-local-cloud-auth-banner"
                        })
                        .children(
                          h.div.class("oa-bare-local-composer-banner-copy").children(
                            h.div.class("oa-bare-local-composer-banner-title").children(
                              Icon(h, { name: "lock", size: 13 }),
                              h.span(
                                `Sign in to run ${selectedCloudName} on OpenAgents Cloud, or switch back to Inkling 2 Mini ($0 Local).`
                              )
                            )
                          ),
                          h.div.class("oa-bare-local-composer-banner-actions").children(
                            Button(h, {
                              color: "primary",
                              variant: "solid",
                              size: "xs",
                              attrs: { "data-testid": "bare-local-cloud-signin-btn" },
                              onClick: BareMsg.RequestedSignInFromLocalOnly(),
                              children: "Sign in"
                            }),
                            Button(h, {
                              color: "secondary",
                              variant: "outline",
                              size: "xs",
                              attrs: { "data-testid": "bare-local-cloud-switch-local-btn" },
                              onClick: BareMsg.SettingsSelectedModel({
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
                          .key("bare-fireworks-setup-banner")
                          .class("oa-bare-local-composer-banner")
                          .attrs({
                            role: "status",
                            "data-testid": "bare-fireworks-setup-banner"
                          })
                          .children(
                            h.div.class("oa-bare-local-composer-banner-copy").children(
                              h.div.class("oa-bare-local-composer-banner-title").children(
                                Icon(h, { name: "sparkles", size: 13 }),
                                h.span(titleText)
                              )
                            ),
                            h.div.class("oa-bare-local-composer-banner-actions").children(
                              Button(h, {
                                color: "primary",
                                variant: "solid",
                                size: "xs",
                                attrs: { "data-testid": "bare-fireworks-configure-btn" },
                                onClick: BareMsg.RequestedOpenFireworksSettings(),
                                children: fw?.hasApiKey ? "Settings" : "Add API Key"
                              }),
                              fw?.hasApiKey
                                ? Button(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "xs",
                                    disabled: model.fireworksActionBusy,
                                    attrs: { "data-testid": "bare-fireworks-retry-btn" },
                                    onClick: BareMsg.FireworksClickedTest(),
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
                          .key("bare-ergo-setup-banner")
                          .class("oa-bare-local-composer-banner")
                          .attrs({
                            role: "status",
                            "data-testid": "bare-ergo-setup-banner"
                          })
                          .children(
                            h.div.class("oa-bare-local-composer-banner-copy").children(
                              h.div.class("oa-bare-local-composer-banner-title").children(
                                Icon(h, { name: "globe", size: 13 }),
                                h.span(titleText)
                              )
                            ),
                            h.div.class("oa-bare-local-composer-banner-actions").children(
                              Button(h, {
                                color: "primary",
                                variant: "solid",
                                size: "xs",
                                attrs: { "data-testid": "bare-ergo-configure-btn" },
                                onClick: BareMsg.RequestedOpenErgoSettings(),
                                children: es?.configured ? "Settings" : "Configure Server"
                              }),
                              es?.configured
                                ? Button(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "xs",
                                    disabled: model.ergoActionBusy,
                                    attrs: { "data-testid": "bare-ergo-retry-btn" },
                                    onClick: BareMsg.ErgoClickedTest(),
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
                          .key("bare-subq-setup-banner")
                          .class("oa-bare-local-composer-banner")
                          .attrs({
                            role: "status",
                            "data-testid": "bare-subq-setup-banner"
                          })
                          .children(
                            h.div.class("oa-bare-local-composer-banner-copy").children(
                              h.div.class("oa-bare-local-composer-banner-title").children(
                                Icon(h, { name: "key", size: 13 }),
                                h.span(titleText)
                              )
                            ),
                            h.div.class("oa-bare-local-composer-banner-actions").children(
                              Button(h, {
                                color: "primary",
                                variant: "solid",
                                size: "xs",
                                attrs: { "data-testid": "bare-subq-configure-btn" },
                                onClick: BareMsg.RequestedOpenSubqSettings(),
                                children: sq?.configured ? "Settings" : "Configure API Key"
                              }),
                              sq?.configured
                                ? Button(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "xs",
                                    disabled: model.subqActionBusy,
                                    attrs: { "data-testid": "bare-subq-retry-btn" },
                                    onClick: BareMsg.SubqClickedTest(),
                                    children: model.subqActionBusy ? "Checking…" : "Retry"
                                  })
                                : null
                            )
                          )
                      }
                      return null
                    }
                    if (!activeModelIsLocal || model.localModel === null) return null
                    const lm = model.localModel
                    if (lm.server.state === "starting") {
                      return h.div
                        .key("bare-local-warmup")
                        .class("oa-bare-local-warmup")
                        .attrs({
                          role: "status",
                          "data-testid": "bare-local-warmup-banner"
                        })
                        .children(
                          LoadingIndicator(h, { size: 12, label: "Loading Inkling 2 Mini" }),
                          h.span(
                            `Loading Inkling 2 Mini on ${formatServerEngineLabel(
                              lm.server.engine,
                              lm.hardware.backend
                            )}…`
                          )
                        )
                    }
                    const activeVariant =
                      lm.variants.find((v) => v.id === lm.activeVariantId) ?? lm.variants[0] ?? null
                    const dl = lm.download
                    if (dl.phase === "downloading" || dl.phase === "verifying" || dl.phase === "paused") {
                      const isDsparkDl = dl.variantId === "dspark-mtp"
                      if (showLocalOnlyHomeWidget && !isDsparkDl) {
                        return null
                      }
                      const dlLabel = isDsparkDl
                        ? "Fast Decode (DSpark)"
                        : (lm.variants.find((v) => v.id === dl.variantId)?.name ?? "Inkling 2 Mini")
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
                        .key("bare-local-download-banner")
                        .class("oa-bare-local-composer-banner")
                        .attrs({
                          role: "status",
                          "data-testid": "bare-local-download-banner"
                        })
                        .children(
                          h.div.class("oa-bare-local-composer-banner-copy").children(
                            h.div.class("oa-bare-local-composer-banner-title").children(
                              dl.phase === "paused"
                                ? Icon(h, { name: "download", size: 13 })
                                : LoadingIndicator(h, { size: 12, label: `Downloading ${dlLabel}` }),
                              h.span(detail)
                            ),
                            h.div.class("oa-bare-local-progress-track").children(
                              h.div
                                .class("oa-bare-local-progress-fill")
                                .attrs({ style: `width: ${pct}%` })
                            )
                          ),
                          h.div.class("oa-bare-local-composer-banner-actions").children(
                            dl.phase === "downloading"
                              ? isDsparkDl
                                ? Button(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "xs",
                                    attrs: { "data-testid": "bare-local-composer-cancel-btn" },
                                    onClick: BareMsg.LocalModelClickedCancel(),
                                    children: "Cancel"
                                  })
                                : Button(h, {
                                    color: "secondary",
                                    variant: "outline",
                                    size: "xs",
                                    attrs: { "data-testid": "bare-local-composer-pause-btn" },
                                    onClick: BareMsg.LocalModelClickedPause(),
                                    children: "Pause"
                                  })
                              : dl.phase === "paused"
                                ? Button(h, {
                                    color: "primary",
                                    variant: "solid",
                                    size: "xs",
                                    attrs: { "data-testid": "bare-local-composer-resume-btn" },
                                    onClick: BareMsg.LocalModelClickedResume({
                                      variantId: dl.variantId || activeVariant?.id
                                    }),
                                    children: "Resume"
                                  })
                                : null,
                            Button(h, {
                              color: "secondary",
                              variant: "ghost",
                              size: "xs",
                              attrs: { "data-testid": "bare-local-composer-settings-btn" },
                              onClick: BareMsg.RequestedOpenLocalModelsSettings(),
                              children: "Local Models"
                            })
                          )
                        )
                    }
                    if (activeVariant && !activeVariant.installed) {
                      if (showLocalOnlyHomeWidget) return null
                      const supported = lm.hardware.supported
                      return h.div
                        .key("bare-local-download-banner")
                        .class("oa-bare-local-composer-banner")
                        .attrs({
                          role: "status",
                          "data-testid": "bare-local-download-banner"
                        })
                        .children(
                          h.div.class("oa-bare-local-composer-banner-copy").children(
                            h.div.class("oa-bare-local-composer-banner-title").children(
                              Icon(h, { name: supported ? "download" : "warning", size: 13 }),
                              h.span(
                                supported
                                  ? `Download ${activeVariant.name} (${formatLocalBytes(activeVariant.expectedBytes)}) to run locally at $0.`
                                  : "Local inference requires Apple Silicon ≥ 12 GB RAM or NVIDIA GPU ≥ 8 GB VRAM."
                              )
                            )
                          ),
                          h.div.class("oa-bare-local-composer-banner-actions").children(
                            supported
                              ? Button(h, {
                                  color: "primary",
                                  variant: "solid",
                                  size: "xs",
                                  disabled: model.localModelActionBusy,
                                  attrs: { "data-testid": "bare-local-composer-download-btn" },
                                  onClick: BareMsg.LocalModelClickedDownload({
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
                              attrs: { "data-testid": "bare-local-composer-settings-btn" },
                              onClick: BareMsg.RequestedOpenLocalModelsSettings(),
                              children: "Local Models"
                            })
                          )
                        )
                    }
                    return null
                  })(),
                  h.form
                    .class("oa-bare-form")
                    .on("submit", () => (isBusy ? BareMsg.Interrupt() : BareMsg.Submit()), {
                      preventDefault: true
                    })
                    .children(
                    h.div
                      .class("oa-bare-bar")
                      .attrs({
                        "data-dragging": model.draggingImages ? "true" : "false",
                        "data-testid": "bare-composer-bar"
                      })
                      .children(
                        model.draggingImages
                          ? h.div
                              .key("bare-drop-banner")
                              .class("oa-bare-drop-banner")
                              .attrs({ "data-testid": "bare-drop-banner" })
                              .children(
                                Icon(h, { name: "image", size: 14 }),
                                h.span("Drop images to attach")
                              )
                          : null,
                        model.attachments.length > 0 || model.processingImages
                          ? h.div
                              .key("bare-attachments")
                              .class("oa-bare-attachments")
                              .attrs({ "data-testid": "bare-composer-attachments" })
                              .children(
                                ...model.attachments.map((att) => {
                                  const src = attachmentPreviewUrl(att)
                                  return h.div
                                    .key(att.id)
                                    .class("oa-bare-thumb")
                                    .attrs({
                                      title: att.name,
                                      "data-testid": "bare-composer-thumb"
                                    })
                                    .children(
                                      src.length > 0
                                        ? h.img.class("oa-bare-thumb-img").attrs({
                                            src,
                                            alt: att.name
                                          })
                                        : null,
                                      ImageAttachmentActionButton(h, {
                                        className: "oa-bare-thumb-remove",
                                        ariaLabel: `Remove ${att.name}`,
                                        testId: "bare-composer-thumb-remove",
                                        iconSize: 11,
                                        onClick: BareMsg.RemovedAttachment({ id: att.id })
                                      })
                                    )
                                }),
                                model.processingImages
                                  ? h.div
                                      .key("bare-att-processing")
                                      .class("oa-bare-att-processing")
                                      .attrs({ "data-testid": "bare-att-processing" })
                                      .children(
                                        LoadingIndicator(h, { size: 12, label: "Processing image" }),
                                        h.span("Optimizing…")
                                      )
                                  : null
                              )
                          : null,
                        model.attachmentError !== null
                          ? h.div
                              .key("bare-att-error")
                              .class("oa-bare-att-error")
                              .attrs({
                                role: "alert",
                                "data-testid": "bare-attachment-error"
                              })
                              .children(
                                h.span(model.attachmentError),
                                ImageAttachmentActionButton(h, {
                                  className: "oa-bare-att-error-close",
                                  ariaLabel: "Dismiss attachment error",
                                  iconSize: 13,
                                  onClick: BareMsg.DismissedAttachmentError()
                                })
                              )
                          : null,
                        h.div.class("oa-bare-bar-row").children(
                          h.label
                            .class("oa-bare-attach-btn")
                            .attrs({
                              "data-disabled": attachDisabled ? "true" : "false",
                              "data-testid": "bare-attach-image-btn",
                              title: activeModelIsLocal
                                ? LOCAL_MODEL_TEXT_ONLY_TOOLTIP
                                : atAttachmentLimit
                                  ? `Maximum ${MAX_IMAGE_ATTACHMENTS} images attached`
                                  : "Attach images (or paste / drag & drop)",
                              "aria-label": activeModelIsLocal
                                ? LOCAL_MODEL_TEXT_ONLY_TOOLTIP
                                : "Attach image"
                            })
                            .children(
                              Icon(h, { name: "image", size: 16 }),
                              ImageFilePickerControl(h, {
                                className: "oa-bare-attach-input",
                                accept: IMAGE_ACCEPT_ATTR,
                                disabled: attachDisabled,
                                ariaLabel: "Attach images",
                                testId: "bare-attach-image-input",
                                onFiles: (files): BareMsg | undefined =>
                                  files.length > 0 ? BareMsg.AddedImageFiles({ files }) : undefined
                              })
                            ),
                          Textarea(h, {
                            value: model.draft,
                            placeholder: showLocalOnlyHomeWidget
                              ? model.localModel?.hardware.probed && !model.localModel.hardware.supported
                                ? "Sign in or import a local model to chat"
                                : "Download Inkling 2 Mini above to start chatting locally"
                              : "Message OpenAgents",
                            rows: 1,
                            maxRows: 6,
                            autoResize: true,
                            autoFocus: true,
                            variant: "outline",
                            attrs: {
                              "aria-label": "Message",
                              "data-testid": "bare-input"
                            },
                            onInput: (value): BareMsg => BareMsg.DraftChanged({ value }),
                            onKeyDown: (evt): BareMsg | undefined => {
                              if (evt.key === "Enter" && !evt.shift && !evt.composing) {
                                return BareMsg.Submit()
                              }
                              return undefined
                            }
                          }),
                          isBusy
                            ? Button(h, {
                                type: "button",
                                color: "primary",
                                variant: "solid",
                                size: "sm",
                                pill: true,
                                uniform: true,
                                className: "oa-bare-submit",
                                onClick: BareMsg.Interrupt() as BareMsg,
                                attrs: {
                                  "aria-label": "Stop",
                                  "data-testid": "bare-stop"
                                },
                                children: Icon(h, { name: "stop", size: 14 })
                              })
                            : Button(h, {
                                type: "submit",
                                color: "primary",
                                variant: "solid",
                                size: "sm",
                                pill: true,
                                uniform: true,
                                disabled: !canSubmit,
                                className: "oa-bare-submit",
                                attrs: {
                                  "aria-label": "Submit",
                                  "data-testid": "bare-submit"
                                },
                                children: Icon(h, { name: "arrow-up", size: 16 })
                              })
                        )
                      ),
                    h.div
                      .class("oa-bare-context-strip")
                      .attrs({ "data-testid": "bare-context-strip" })
                      .children(
                        WorkingDirPicker(h, {
                          key: "bare-cwd-picker",
                          props: {
                            cwd: model.cwd,
                            recentCwds: [...model.recentCwds],
                            disabled: isBusy,
                            testId: "bare-cwd-trigger"
                          },
                          onEmit: {
                            RequestedBrowse: () => BareMsg.RequestedPickCwd(),
                            SelectedDirectory: ({ path }) => BareMsg.SelectedCwd({ path })
                          }
                        }),
                        h.span
                          .class("oa-bare-context-sep")
                          .attrs({ "aria-hidden": "true" }),
                        ModelPicker(h, {
                          key: "bare-model-picker",
                          props: {
                            open: model.modelPickerOpen,
                            selectedModel: model.selectedModel,
                            models: buildBareModelPickerOptions(model),
                            favoriteModels: [...model.favoriteModels],
                            recentModels: [...model.recentModels],
                            disabled: isBusy,
                            showManageButton: true,
                            manageLabel: isElectronLocalModelHost()
                              ? "Manage models & local weights"
                              : "Model settings",
                            canDownloadLocal:
                              isElectronLocalModelHost() &&
                              model.localModel !== null &&
                              model.localModel.hardware.supported,
                            testId: "bare-model-trigger"
                          },
                          onEmit: {
                            RequestedOpen: () => BareMsg.OpenedModelPicker(),
                            RequestedClose: () => BareMsg.ClosedModelPicker(),
                            SelectedModel: ({ modelId }) =>
                              BareMsg.SettingsSelectedModel({ model: modelId }),
                            ToggledFavorite: ({ modelId }) =>
                              BareMsg.ToggledFavoriteModel({ modelId }),
                            RequestedManage: () =>
                              isElectronLocalModelHost()
                                ? BareMsg.RequestedOpenLocalModelsSettings()
                                : BareMsg.RequestedOpenSettings(),
                            RequestedDownloadLocal: () =>
                              BareMsg.ModelPickerRequestedDownloadLocal()
                          }
                        })
                      )
                  )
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
        ),
        ideBridgeAvailable
          ? DesktopIdeWorkbench(h, {
              key: "desktop-ide-workbench",
              props: {
                cwd: model.cwd,
                hideTopbar: model.settingsOpen
              },
              onEmit: {
                RequestedInsertMention: ({ text }) => BareMsg.InsertedMentionText({ text }),
                RequestedNewChat: () => BareMsg.StartedNewConversation(),
                RequestedPickFolder: () => BareMsg.RequestedPickCwd(),
                RequestedOpenSettings: () => BareMsg.ToggledSettings(),
                PreferencesSynced: ({ selectedModel, interactiveApprovals, models }) =>
                  BareMsg.IdePreferencesSynced({
                    selectedModel,
                    interactiveApprovals,
                    models: models.map((m) => ({
                      id: m.id,
                      name: m.name,
                      contextLimit: m.contextLimit,
                      outputLimit: m.outputLimit,
                      ...(m.local !== undefined ? { local: m.local } : {}),
                      ...(m.ready !== undefined ? { ready: m.ready } : {})
                    }))
                  })
              }
            })
          : null
        )
      )
}
