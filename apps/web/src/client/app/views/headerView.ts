import { Html } from "effect/ui/html"
import { type MenuActionItem } from "@openagentsinc/ui/primitives"
import { renderChatAppShellHeader } from "../../shell/ChatAppShell.ts"
import { formatAppConversationTitle } from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import { type AppModel } from "../schemas.ts"

/** The place named in the header. A thread shows its own title. */
export const appHeaderTitle = (model: AppModel): string => {
  if (model.activeView === "swarm") return "Swarm"
  if (model.activeView === "mesh") return "Mesh"
  const conv = model.conversations.find((item) => item.id === model.conversationId)
  return conv !== undefined ? formatAppConversationTitle(conv) : "New chat"
}

/** Every header action except the leading control lives in this one menu. */
export const buildAppHeaderMenu = (model: AppModel): ReadonlyArray<MenuActionItem> => {
  const voiceLive = model.voice.status === "connected" || model.voice.status === "connecting"
  return [
    {
      value: "voice",
      label: voiceLive ? "End voice" : "Voice",
      icon: "audio-lines",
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
    {
      value: "approvals",
      label: "Approvals",
      icon: "shield" as const,
      ...(model.rightPaneMode === "approvals" ? { checked: true } : {}),
      testId: "app-header-approvals-btn"
    },
    {
      value: "surgery",
      label: "Surgery",
      icon: "layers" as const,
      detail: "⌘⇧U",
      ...(model.rightPaneMode === "surgery_studio" ? { checked: true } : {}),
      testId: "app-header-surgery-btn"
    },
    { value: "focus", label: "Focus", icon: "maximize-2", detail: "⌘.", separatorBefore: true, testId: "app-header-focus-btn" }
  ]
}

const appHeaderMenuTarget = (value: string): AppMsg | undefined => {
  switch (value) {
    case "voice":
      return AppMsg.ToggledVoiceView()
    case "voice-mute":
      return AppMsg.VoiceToggledMute()
    case "voice-end":
      return AppMsg.VoiceDisconnectRequested()
    case "approvals":
      return AppMsg.ToggledApprovalsDrawer()
    case "surgery":
      return AppMsg.ToggledSurgeryStudio()
    case "focus":
      return AppMsg.ToggledFocusMode()
    default:
      return undefined
  }
}

/**
 * The one header of the desktop and phone shell (docs/design/DESIGN-SYSTEM.md
 * §5.3): `>` while the sidebar is hidden, the mark on phone and in focus mode,
 * the title, `[ⓘ]` ChatInfoSidebar toggle, and one `···`.
 */
export const renderAppHeader = (h: Html.H<AppMsg>, model: AppModel, isBusy: boolean) => {
  const voiceLive = model.voice.status === "connected" || model.voice.status === "connecting"
  return renderChatAppShellHeader(h, {
    className: "oa-app-header",
    testId: "app-header",
    attrs: {
      "data-slot": "app-header",
      "data-sidebar-open": model.sidebarOpen ? "true" : "false"
    },
    sidebarOpen: model.sidebarOpen,
    onToggleSidebar: AppMsg.ToggledSidebar(),
    sidebarToggleTestId: "app-sidebar-toggle",
    title: appHeaderTitle(model),
    titleTestId: "app-header-title",
    ...(voiceLive
      ? { ring: { state: "active" as const, label: "Voice live", testId: "app-voice-mini-pill" } }
      : isBusy
        ? { ring: { state: "working" as const, label: "Working" } }
        : {}),
    focus: model.focusMode,
    onExitFocus: AppMsg.ToggledFocusMode(),
    exitFocusTestId: "app-exit-focus-btn",
    rightPanelOpen: model.chatInfoOpen,
    onToggleRightPanel: AppMsg.ToggledChatInfoSidebar(),
    rightPanelToggleTestId: "app-chat-info-toggle",
    menuKey: "app-header-menu",
    menuTestId: "app-header-menu",
    menuItems: buildAppHeaderMenu(model),
    onPickMenu: (value) => appHeaderMenuTarget(value)
  })
}
