import { Html } from "effect/ui/html"
import { MoreMenu, type MenuActionItem } from "@openagentsinc/ui/primitives"
import { ShellHeader } from "@openagentsinc/ui/workbench"
import { formatAppConversationTitle, isNarrowViewport } from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import { type AppModel } from "../schemas.ts"
import { isAppQwen4InferenceVizEligible } from "../qwen4VizHelpers.ts"
import { isAppThreadViewDockAvailable, isAppThreadViewSplitWidth } from "../threadViews.ts"
import { renderAppThreadViewDock } from "./threadViewsView.ts"
import {
  appDocsHeaderMenuItems,
  appDocsHeaderMenuTarget,
  appDocsHeaderRing,
  appDocsHeaderTitle
} from "./docsView.ts"

/** The place named in the header. A thread shows its own title. */
export const appHeaderTitle = (model: AppModel): string => {
  switch (model.activeView) {
    case "chat": {
      const conv = model.conversations.find((item) => item.id === model.conversationId)
      return conv !== undefined ? formatAppConversationTitle(conv) : "New chat"
    }
    case "settings":
      return "Settings"
    case "environments":
      return "Environments"
    case "teams":
      return "Teams"
    case "docs":
      return appDocsHeaderTitle(model)
    case "projects":
      return "Projects"
    case "project":
      return (
        model.tp.projects.find((project) => project.id === model.tp.activeProjectId)?.name ??
        "Project"
      )
    case "voice":
      return "Voice"
    case "swarm":
      return "Swarm"
  }
}

/** Every header action except the leading control lives in this one menu. */
export const buildAppHeaderMenu = (model: AppModel): ReadonlyArray<MenuActionItem> => {
  const inChat = model.activeView === "chat"
  const voiceLive = model.voice.status === "connected" || model.voice.status === "connecting"
  const runningJobs = model.jobs.filter((job) => job.status === "running").length
  const jobsOpen = model.rightPaneMode === "jobs" && model.activeJobId !== null
  const runningSubagents = model.subagents.filter((agent) => agent.status === "running").length
  return [
    ...(model.activeView === "project"
      ? [{ value: "projects", label: "Projects", icon: "arrow-left" as const, testId: "app-project-back" }]
      : !inChat
        ? [{ value: "back", label: "Back", icon: "arrow-left" as const, testId: "app-settings-back" }]
        : []),
    ...appDocsHeaderMenuItems(model),
    {
      value: "voice",
      label: model.activeView === "voice" ? "Close voice" : "Voice",
      icon: "mic",
      ...(voiceLive ? { checked: true } : {}),
      testId: "app-header-voice-btn"
    },
    ...(model.voice.status === "connected"
      ? [
          {
            value: "voice-mute",
            label: model.voice.muted ? "Unmute" : "Mute",
            icon: model.voice.muted ? ("mic-off" as const) : ("mic" as const),
            testId: "app-voice-mini-mute"
          }
        ]
      : []),
    ...(voiceLive
      ? [{ value: "voice-end", label: "End voice", icon: "stop" as const, testId: "app-voice-mini-end" }]
      : []),
    ...(inChat && isAppQwen4InferenceVizEligible(model)
      ? [
          {
            value: "qwen4",
            label: "Inference view",
            icon: "box" as const,
            ...(model.rightPaneMode === "qwen4_inference" ? { checked: true } : {}),
            testId: "app-header-qwen4-3d-btn"
          }
        ]
      : []),
    ...(inChat && (runningJobs > 0 || jobsOpen)
      ? [
          {
            value: "jobs",
            label: "Jobs",
            icon: "terminal" as const,
            detail: String(runningJobs > 0 ? runningJobs : model.jobs.length),
            testId: "app-header-jobs-btn"
          }
        ]
      : []),
    ...(inChat && model.subagents.length > 0
      ? [
          {
            value: "subagents",
            label: "Subagents",
            icon: "bot" as const,
            detail: String(runningSubagents > 0 ? runningSubagents : model.subagents.length),
            testId: "app-header-subagents-btn"
          }
        ]
      : []),
    // A view sits beside the stream at 1440px and wider.
    ...(isAppThreadViewDockAvailable(model) && isAppThreadViewSplitWidth()
      ? [
          {
            value: "view-split",
            label: "Split",
            icon: "panel-right" as const,
            ...(model.threadViewSplit ? { checked: true } : {}),
            testId: "app-thread-view-split"
          }
        ]
      : []),
    { value: "focus", label: "Focus", icon: "maximize-2", detail: "⌘.", separatorBefore: true, testId: "app-header-focus-btn" }
  ]
}

const appHeaderMenuTarget = (model: AppModel, value: string): AppMsg | undefined => {
  switch (value) {
    case "projects":
      return AppMsg.TpOpenedProjects()
    case "back":
      return model.activeView === "settings" ? AppMsg.ClosedSettings() : AppMsg.TpBackToChat()
    case "voice":
      return AppMsg.ToggledVoiceView()
    case "voice-mute":
      return AppMsg.VoiceToggledMute()
    case "voice-end":
      return AppMsg.VoiceDisconnectRequested()
    case "qwen4":
      return AppMsg.ToggledQwen4InferenceViz()
    case "jobs":
      return AppMsg.ToggledJobPane()
    case "subagents":
      return AppMsg.ToggledSubagentPane()
    case "view-split":
      return AppMsg.ToggledThreadViewSplit()
    case "focus":
      return AppMsg.ToggledFocusMode()
    default:
      return appDocsHeaderMenuTarget(value)
  }
}

/**
 * The one header of the desktop and phone shell (docs/design/DESIGN-SYSTEM.md
 * §5.3): `>` while the sidebar is hidden, the mark on phone and in focus mode,
 * the title, and one `···`.
 */
export const renderAppHeader = (h: Html.H<AppMsg>, model: AppModel, isBusy: boolean) => {
  const useMark = model.focusMode || isNarrowViewport()
  const voiceLive = model.voice.status === "connected" || model.voice.status === "connecting"
  return ShellHeader(h, {
    className: "oa-app-header",
    testId: "app-header",
    attrs: {
      "data-slot": "app-header",
      "data-sidebar-open": model.sidebarOpen ? "true" : "false"
    },
    ...(useMark
      ? {
          leading: "mark" as const,
          onLeading: AppMsg.ToggledNavTree(),
          leadingLabel: "Open navigation",
          leadingTestId: "app-nav-mark"
        }
      : {
          leading: "none" as const,
          sidebarToggle: {
            open: model.sidebarOpen,
            onToggle: AppMsg.ToggledSidebar(),
            testId: "app-sidebar-toggle"
          }
        }),
    title: appHeaderTitle(model),
    titleTestId: "app-header-title",
    ...(voiceLive && model.activeView !== "voice"
      ? { ring: { state: "active" as const, label: "Voice live", testId: "app-voice-mini-pill" } }
      : model.activeView === "chat" && isBusy
        ? { ring: { state: "working" as const, label: "Working" } }
        : appDocsHeaderRing(model)),
    focus: model.focusMode,
    onExitFocus: AppMsg.ToggledFocusMode(),
    exitFocusTestId: "app-exit-focus-btn",
    // The view dock: the views of this one thread. On a phone it sits above the composer.
    ...(isNarrowViewport() ? {} : { dock: renderAppThreadViewDock(h, model) }),
    menu: MoreMenu(h, {
      key: "app-header-menu",
      label: "More",
      size: "md",
      align: "end",
      testId: "app-header-menu",
      items: buildAppHeaderMenu(model),
      onPick: (value) => appHeaderMenuTarget(model, value)
    })
  })
}
