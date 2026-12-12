import { Html } from "effect/ui/html"
import { defaultImagePrompt } from "@openagentsinc/shared/wire.ts"
import { RingGlyph } from "@openagentsinc/ui"
import {
  ActivityGroup,
  MessageActions,
  MessageAttachmentGallery,
  MessageCopyAction,
  MessageError,
  messageErrorLine,
  ModelPicker,
  WorkingDirPicker,
  WorkingRow
} from "@openagentsinc/ui/ai"
import { OAComposer } from "@openagentsinc/ui/composer/prosemirror"
import { isMobileHost } from "../../services/MobileBridge.ts"
import type { OAModelOption } from "@openagentsinc/ui/composer"
import { Icon } from "@openagentsinc/ui/icons"
import { Button, LoadingIndicator, MarkdownView } from "@openagentsinc/ui/primitives"
import { PlatformConsoleShell } from "@openagentsinc/ui/showcase"
import { renderChatAppShellFrame } from "../../shell/ChatAppShell.ts"
import { ChatWaitingQueueBar } from "../../components/ChatWaitingQueueBar.ts"
import { GovernanceApprovalsDrawer } from "../../components/GovernanceApprovalsDrawer.ts"
import { EmbeddedMeshPage } from "../../pages/MeshPage.ts"
import {
  type AppModel,
  isAppInteractiveAuth
} from "../schemas.ts"
import {
  buildAppModelPickerOptions,
  formatAppMessageMetricsText,
  formatAppMessageMetricsTooltip,
  formatServerEngineLabel,
  isAgentQModel,
  isFireworksModel,
  isLocalPsionicModel,
  isPsionicErgoLocalModel,
  isPsionicErgoModel,
  isPsionicQwen4Model,
  isAppModelTextOnly,
  isSubqModel,
  psionicTextOnlyTooltip
} from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import { renderAppCommandPalette } from "./commandPaletteView.ts"
import { renderAppHeader } from "./headerView.ts"
import { renderAppSettingsDialog } from "./settingsDialogView.ts"
import { isElectronLocalModelHost } from "../bridge.ts"
import { setLatestAppVoiceModel } from "../subscriptions.ts"
import {
  getAppAccountInitials,
  renderLocalOnlyHomeWidget,
  renderLoginGate,
  renderUnauthenticatedHomeStage
} from "./authAndHomeViews.ts"
import {
  renderPendingQuestionsStrip,
  selectActivePendingQuestions
} from "./pendingQuestionsView.ts"
import { renderAppSidebar } from "./sidebarView.ts"
import { renderSwarmClientPane } from "./swarmClientView.ts"
import { renderSwarmReadOnlyPane } from "./swarmReadOnlyView.ts"
import { renderAppChatInfoSidebar } from "./chatInfoView.ts"
import {
  renderQwen4DebugRightPane,
  renderSurgeryStudioRightPane
} from "./subagentsAndJobsViews.ts"
import {
  isAppQwen4InferenceVizEligible,
  isQwen4PopoutWindowMode
} from "../qwen4VizHelpers.ts"
import { isSurgeryPopoutWindowMode } from "../surgeryStudioHelpers.ts"
import {
  renderQwen4VizPane
} from "./qwen4VizPaneView.ts"
import { renderSurgeryStudioPane } from "./surgeryStudioPaneView.ts"
import {
  renderActiveSurgicalLoraBanner,
  renderComposerProviderSetupBanner,
  renderLocalAgentQReadinessBanner
} from "./composerProviderBannersView.ts"

const renderInlineVoiceBar = (h: Html.H<AppMsg>, model: AppModel) => {
  const voice = model.voice
  if (voice.status === "idle") return null
  const isConnecting = voice.status === "connecting"
  const isConnected = voice.status === "connected"
  const isError = voice.status === "error"
  const isSpeaking = isConnected && voice.activity === "speaking"
  const isThinking = isConnected && voice.activity === "thinking"
  const level = Math.min(1, Math.max(0, Math.max(voice.inputLevel, voice.outputLevel)))
  const barHeights = [0.45, 0.9, 0.65, 1.0].map((w) => {
    const activeAmp = !voice.muted && isConnected ? Math.max(0.25, level) : 0.2
    return `${Math.round(3 + activeAmp * w * 10)}px`
  })
  const latestTranscript =
    voice.transcripts.length > 0 ? voice.transcripts[voice.transcripts.length - 1]!.text.trim() : ""
  const statusText = isError
    ? (voice.error ?? "Voice error")
    : isConnecting
      ? "Connecting voice…"
      : voice.muted
        ? "Muted"
        : isSpeaking
          ? "Speaking"
          : isThinking
            ? "Thinking"
            : "Listening"

  return h.div
    .key("app-voice-inline-bar")
    .class("oa-voice-inline-bar")
    .attrs({
      role: "status",
      "aria-live": "polite",
      "data-testid": "app-voice-inline-bar",
      "data-voice-status": voice.status,
      "data-voice-activity": voice.activity
    })
    .children(
      h.div.class("oa-voice-inline-main").children(
        isError
          ? RingGlyph(h, { state: "semantic", tone: "alert", size: 10, decorative: true })
          : isConnecting || isThinking
            ? RingGlyph(h, { state: "working", size: 10, decorative: true })
            : voice.muted
              ? RingGlyph(h, { state: "idle", size: 10, decorative: true })
              : h.span
                  .class("oa-composer-voice-meter")
                  .attrs({ "aria-hidden": "true", "data-testid": "app-voice-inline-meter" })
                  .children(
                    ...barHeights.map((height) =>
                      h.span.class("oa-composer-voice-meter-bar").style({ height })
                    )
                  ),
        h.span
          .class("oa-voice-inline-status")
          .attrs({ "data-testid": "app-voice-inline-status" })
          .children(statusText),
        latestTranscript.length > 0
          ? h.span
              .class("oa-voice-inline-transcript")
              .attrs({ "data-testid": "app-voice-inline-transcript" })
              .children(latestTranscript)
          : null
      ),
      h.div.class("oa-voice-inline-actions").children(
        isConnected
          ? Button(h, {
              variant: "ghost",
              color: "secondary",
              size: "2xs",
              className: "oa-voice-inline-btn",
              attrs: {
                "aria-label": voice.muted ? "Unmute microphone" : "Mute microphone",
                "aria-pressed": voice.muted ? "true" : "false",
                "data-active": voice.muted ? "true" : undefined,
                "data-testid": "app-voice-mute-btn"
              },
              onClick: AppMsg.VoiceToggledMute(),
              children: [
                Icon(h, { name: voice.muted ? "mic-off" : "mic", size: 14 }),
                h.span(voice.muted ? "Unmute" : "Mute")
              ]
            })
          : null,
        isSpeaking
          ? Button(h, {
              variant: "ghost",
              color: "secondary",
              size: "2xs",
              className: "oa-voice-inline-btn",
              attrs: {
                "aria-label": "Interrupt voice",
                "data-testid": "app-voice-interrupt-btn"
              },
              onClick: AppMsg.VoiceInterrupted(),
              children: [Icon(h, { name: "volume-x", size: 14 }), h.span("Interrupt")]
            })
          : null,
        isError && !voice.configured
          ? Button(h, {
              variant: "ghost",
              color: "secondary",
              size: "2xs",
              className: "oa-voice-inline-btn",
              attrs: {
                "data-testid": "app-voice-settings-btn"
              },
              onClick: AppMsg.RequestedOpenSettings(),
              children: "Settings"
            })
          : null,
        Button(h, {
          variant: "ghost",
          color: "secondary",
          size: "2xs",
          className: "oa-voice-inline-btn",
          attrs: {
            "aria-label": "End voice",
            "data-testid": "app-voice-disconnect-btn"
          },
          onClick: AppMsg.VoiceDisconnectRequested(),
          children: [Icon(h, { name: "x", size: 14 }), h.span("End")]
        })
      )
    )
}

export const renderAppAppView = (h: Html.H<AppMsg>, model: AppModel) => {
    setLatestAppVoiceModel(model)
    if (isSurgeryPopoutWindowMode()) {
      return h.main
        .class("oa-surgery-popout-shell")
        .attrs({ "data-testid": "app-surgery-studio-popout-shell" })
        .children(renderSurgeryStudioPane(h, model, false))
    }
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
    const localActiveInstalled =
      activeModelIsAgentQ && model.localModel?.qwen4 !== undefined
        ? Boolean(model.localModel.qwen4.installed)
        : Boolean(localActiveVariant?.installed)
    const hasActiveLocalDownload =
      model.localModel !== null &&
      (model.localModel.download.phase === "downloading" ||
        model.localModel.download.phase === "verifying" ||
        model.localModel.download.phase === "paused")
    const showLocalOnlyHomeWidget =
      isElectronLocalModelHost() &&
      isLocalOnly &&
      (activeModelIsLocal || activeModelIsAgentQ) &&
      (model.localSetupRequested || activeModelIsLocal || hasActiveLocalDownload) &&
      !hasMessages &&
      !isLoadingConv &&
      !localActiveInstalled
    const showUnauthenticatedHomeStage =
      isElectronLocalModelHost() &&
      isLocalOnly &&
      !showLocalOnlyHomeWidget &&
      !hasMessages &&
      !isLoadingConv &&
      !localActiveInstalled
    const isBusy = model.submitting || model.streaming
    const activePendingQuestions = selectActivePendingQuestions(model)
    const localCloudBlocked = isLocalOnly && !activeModelBypassesCloudCredits

    const showQwen4HudPill = isAppQwen4InferenceVizEligible(model)

    const activeProjectId = model.tp.activeProjectId?.trim() ?? ""
    const activeSubstrateScope: "account" | "team" | "project" =
      activeProjectId.length > 0 ? "project" : "account"
    const activeSubstrateScopeId =
      activeProjectId.length > 0
        ? activeProjectId
        : model.authAccountId.trim() || "acct_local_dev"
    const showApprovalsPane = !model.focusMode && model.rightPaneMode === "approvals"
    const showSurgeryStudioPane =
      !model.focusMode && !showApprovalsPane && model.rightPaneMode === "surgery_studio"
    const showQwen4DebugPane =
      !model.focusMode &&
      !showApprovalsPane &&
      !showSurgeryStudioPane &&
      showQwen4HudPill &&
      model.rightPaneMode === "qwen4_inference"
    const showChatInfoSidebar =
      !model.focusMode &&
      !showApprovalsPane &&
      !showSurgeryStudioPane &&
      !showQwen4DebugPane &&
      model.chatInfoOpen
    const rightPaneMode = showApprovalsPane
      ? ("approvals" as const)
      : showSurgeryStudioPane
        ? ("surgery_studio" as const)
        : showQwen4DebugPane
          ? ("qwen4_inference" as const)
          : showChatInfoSidebar
            ? ("chat_info" as const)
            : ("closed" as const)

    const centerNode =
      model.activeView === "swarm" || model.activeView === "mesh"
        ? model.activeView === "swarm" && isElectronLocalModelHost()
          ? h.main
              .key("app-swarm-shell")
              .class("oa-app-shell")
              .attrs({ "data-active-view": "swarm", "data-testid": "app-swarm-shell" })
              .children(renderSwarmClientPane(h, model))
          : h.main
              .key("app-mesh-shell")
              .class("oa-app-shell")
              .attrs({
                "data-active-view": model.activeView,
                "data-testid": "app-mesh-shell"
              })
              .children(
                model.activeView === "swarm"
                  ? PlatformConsoleShell(h, {
                      testId: "mesh-workspace",
                      className: "oa-mc-console-shell",
                      orgLabel: "Model Mesh",
                      orgHref: "/",
                      title: "Swarm",
                      leftOpen: !isMobileHost(),
                      mobileNavMode: "inline",
                      navSections: [
                        {
                          key: "consume",
                          label: "Consume",
                          items: [
                            { key: "playground", label: "Playground", icon: "terminal", href: "/playground" },
                            { key: "forge", label: "Forge", icon: "sliders", href: "/mesh/forge" },
                            { key: "api", label: "API Keys", icon: "key", href: "/mesh/api" },
                            { key: "credits", label: "Credits", icon: "credit-card", href: "/mesh/credits" }
                          ]
                        },
                        {
                          key: "supply",
                          label: "Supply",
                          items: [
                            { key: "network", label: "Swarm", icon: "rings", active: true, href: "/mesh/network" },
                            { key: "earn", label: "Earn", icon: "activity", href: "/mesh/earn" }
                          ]
                        }
                      ],
                      bottomLinks: [
                        { key: "chat", label: "Chat", icon: "message-square", href: "/chat" },
                        { key: "models", label: "Models", icon: "layers", href: "/models" },
                        { key: "docs", label: "Docs", icon: "file-text", href: "/docs", native: true }
                      ],
                      main: renderSwarmReadOnlyPane(h, model)
                    })
                  : EmbeddedMeshPage(h, {
                      key: "app-mesh-page",
                      props: {
                        routeTab: "earn",
                        authenticated: model.authState === "signed_in",
                        authChecked: true,
                        isDesktop: isElectronLocalModelHost(),
                        embedded: true
                      }
                    })
              )
        : h.main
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
                                        ...(workingDetail ? { detail: workingDetail } : {}),
                                        ...(q4LiveStarting ? { rawLabel: true, showDetail: true } : {})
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
                                                hasReply &&
                                                !model.streaming &&
                                                model.conversationId.trim().length > 0
                                                  ? Button(h, {
                                                      key: `fork-${msg.id}`,
                                                      variant: "ghost",
                                                      size: "xs",
                                                      type: "button",
                                                      attrs: {
                                                        "data-testid": `message-fork-${msg.id}`,
                                                        title: "Fork from this reply"
                                                      },
                                                      onClick: () =>
                                                        AppMsg.RequestedForkFromTurn({
                                                          sessionId: model.conversationId,
                                                          replySeq: msgIndex + 1,
                                                          turnId: msg.id
                                                        }),
                                                      children: [
                                                        Icon(h, { name: "git-fork", size: 14 }),
                                                        h.span("Fork from here")
                                                      ]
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
                                                        title: "Run full Agent Q"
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
                    : showUnauthenticatedHomeStage
                      ? renderUnauthenticatedHomeStage(h)
                      : null,
              h.div.key("app-composer").class("oa-app-composer-wrap").children(
                h.div.class("oa-app-composer-col").children(
                  renderPendingQuestionsStrip(h, model, activePendingQuestions),
                  model.conversationId.trim().length > 0
                    ? ChatWaitingQueueBar(h, {
                        key: "app-chat-waiting-queue",
                        props: {
                          sessionId: model.conversationId,
                          scope: activeSubstrateScope,
                          scopeId: activeSubstrateScopeId,
                          streaming: model.streaming
                        }
                      })
                    : null,
                  (() => {
                    const RichComposer = OAComposer
                    const placeholderText = "Ask anything"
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
                      const voiceLive =
                        model.voice.status === "connected" || model.voice.status === "connecting"
                      const oaVoiceState = localDictating
                        ? ("dictating" as const)
                        : model.dictation.status === "error"
                          ? ("error" as const)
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
                        renderInlineVoiceBar(h, model),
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
                                        ? AppMsg.RequestedOpenSettings()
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
                            showModeSwitcher: isElectronLocalModelHost(),
                            openagentsMode:
                              model.authState === "local_only" ? ("local" as const) : ("cloud" as const),
                            allowFolderAttach: isElectronLocalModelHost(),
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
                            voiceDuplexActive: voiceLive,
                            voiceLevel: localDictating
                              ? model.dictation.level
                              : Math.max(model.voice.inputLevel, model.voice.outputLevel),
                            voicePartial: composerVoicePartial,
                            voiceError: model.dictation.error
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
                            ChangedOpenAgentsMode: ({ mode }) =>
                              mode === "local"
                                ? AppMsg.LoginClickedUseLocally()
                                : model.authState === "local_only"
                                  ? AppMsg.RequestedSignInFromLocalOnly()
                                  : undefined,
                            ChangedDispatchMode: ({ mode }) =>
                              AppMsg.ChangedComposerDispatchMode({ mode }),
                            RequestedSendQueuedNow: ({ id }) =>
                              AppMsg.RequestedSendQueuedNow({ id }),
                            RequestedRemoveQueued: ({ id }) =>
                              AppMsg.RequestedRemoveQueued({ id }),
                            SavedQueuedEdit: ({ id, prompt }) =>
                              AppMsg.SavedQueuedEdit({ id, text: prompt }),
                            ExecutedSlashCommand: ({ command, args }) => {
                              if (command === "model") {
                                return isElectronLocalModelHost()
                                  ? AppMsg.RequestedOpenLocalModelsSettings()
                                  : AppMsg.RequestedOpenSettings()
                              }
                              if (command === "clear") return AppMsg.StartedNewConversation()
                              if (command === "settings") {
                                return AppMsg.SubmittedRichComposer({
                                  prompt: args.trim().length > 0 ? `/settings ${args.trim()}` : "/settings",
                                  attachments: []
                                })
                              }
                              if (command === "rsi") {
                                return AppMsg.SubmittedRichComposer({
                                  prompt: args.trim().length > 0 ? `/rsi ${args.trim()}` : "/rsi",
                                  attachments: []
                                })
                              }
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
                                return AppMsg.SubmittedRichComposer({
                                  prompt:
                                    args.trim().length > 0 ? `/docs ${args.trim()}` : "/docs",
                                  attachments: []
                                })
                              }
                              return undefined
                            },
                            UpdatedStashEntries: () => undefined,
                            RequestedOpenEnvironments: () =>
                              isElectronLocalModelHost()
                                ? AppMsg.RequestedPickCwd()
                                : AppMsg.EnvOpenedEnvironments(),
                            RequestedIngestUrl: () => undefined,
                            ToggledDictation: () =>
                              localDictating
                                ? AppMsg.LocalDictationStopped()
                                : AppMsg.ToggledVoiceView(),
                            ToggledLiveVoice: () => AppMsg.ToggledVoiceView(),
                            StoppedVoice: () =>
                              localDictating
                                ? AppMsg.LocalDictationStopped()
                                : AppMsg.VoiceDisconnectRequested()
                          }
                        }),
                        h.div
                          .class("oa-app-context-strip")
                          .attrs({ "data-testid": "app-context-strip" })
                          .children(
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
                                showManageButton: false,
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
                                RequestedManage: () => AppMsg.RequestedOpenSettings(),
                                RequestedDownloadLocal: ({ modelId }) =>
                                  AppMsg.ModelPickerRequestedDownloadLocal(
                                    modelId ? { modelId } : {}
                                  )
                              }
                            }),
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
                            })
                          ),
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
                          return renderLocalAgentQReadinessBanner(h, model, {
                            isLocalOnly,
                            activeModelIsAgentQ,
                            activeModelIsQwen4,
                            activeModelIsLocal,
                            showLocalOnlyHomeWidget,
                            suppressUnpromptedLocalSetup: showUnauthenticatedHomeStage
                          })
                        })(),
                        renderActiveSurgicalLoraBanner(h, model, {
                          activeModelIsAgentQ,
                          activeModelIsQwen4
                        })
                      )
                    }
                  })()
                )
              )
            )
    const rightPanelNode = showApprovalsPane
      ? h.div
          .key("app-approvals-right-pane")
          .class("oa-app-right-pane")
          .attrs({
            "data-testid": "app-approvals-right-pane",
            style: `width:${model.rightPaneWidthPx}px;min-width:340px;max-width:460px;`
          })
          .children(
            GovernanceApprovalsDrawer(h, {
              key: "app-governance-approvals",
              props: {
                scope: activeSubstrateScope,
                scopeId: activeSubstrateScopeId
              },
              onEmit: {
                Closed: () => AppMsg.ToggledApprovalsDrawer()
              }
            })
          )
      : showSurgeryStudioPane
        ? renderSurgeryStudioRightPane(h, model)
        : showQwen4DebugPane
          ? renderQwen4DebugRightPane(h, model)
          : showChatInfoSidebar
            ? renderAppChatInfoSidebar(h, model, isBusy)
            : null

    return renderChatAppShellFrame(h, {
      platform: isMobileHost() ? "mobile" : "desktop",
      sidebarOpen: model.sidebarOpen,
      focusMode: model.focusMode,
      rightPaneMode,
      qwen4VizOpen: showQwen4DebugPane,
      header: renderAppHeader(h, model, isBusy),
      sidebar: renderAppSidebar(h, model, {
        isLocalOnly,
        activeModelIsLocal:
          activeModelIsLocal || activeModelIsQwen4 || activeModelIsErgoLocal || activeModelIsAgentQ,
        isBusy,
        accountLabel,
        accountEmail,
        accountInitials
      }),
      onCloseSidebar: AppMsg.ClosedSidebar(),
      sidebarBackdropTestId: "app-sidebar-backdrop",
      center: centerNode,
      rightPanel: rightPanelNode,
      recoveryModal: {
        key: "app-account-recovery-modal",
        open: model.recoveryModalOpen,
        accountId: model.authAccountId.trim() || null,
        signedIn: model.authState === "signed_in",
        isDesktop: isElectronLocalModelHost(),
        onClose: AppMsg.ClosedRecoveryModal()
      },
      overlays: [
        ...(model.commandPaletteOpen ? [renderAppCommandPalette(h, model)] : []),
        ...(model.settingsOpen ? [renderAppSettingsDialog(h, model)] : []),
        ...(model.toastNotice !== null
          ? [
              h.div
                .key(`app-toast-${model.toastGen}`)
                .class("oa-toast-viewport")
                .attrs({ "data-testid": "app-toast-viewport" })
                .children(
                  h.div
                    .class("oa-toast-root")
                    .attrs({ role: "status", "aria-live": "polite", "data-testid": "app-toast" })
                    .children(
                      h.div.class("oa-toast-content").children(
                        h.div.class("flex min-w-0 items-center gap-2.5").children(
                          RingGlyph(h, { decorative: true }),
                          h.div.class("oa-toast-copy").children(
                            h.div.class("oa-toast-title truncate").children(model.toastNotice)
                          )
                        ),
                        Button(h, {
                          variant: "ghost",
                          color: "secondary",
                          size: "2xs",
                          className: "oa-toast-close",
                          attrs: {
                            "aria-label": "Dismiss notification",
                            "data-testid": "app-toast-close"
                          },
                          onClick: AppMsg.DismissedToast({}),
                          children: Icon(h, { name: "x", size: 14 })
                        })
                      )
                    )
                )
            ]
          : [])
      ]
    })
}
