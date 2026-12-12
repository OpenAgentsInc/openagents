import type { Html } from "effect/ui/html"
import { CommandDialog, type CommandGroup, type CommandItem } from "@openagentsinc/ui"
import { formatAppConversationTitle } from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import type { AppModel } from "../schemas.ts"

const ROOT_GROUPS: ReadonlyArray<CommandGroup> = [
  { id: "actions", heading: "Actions", separatorAfter: true },
  { id: "threads", heading: "Threads" }
]

const MODEL_GROUPS: ReadonlyArray<CommandGroup> = [
  { id: "models", heading: "Models" }
]

/**
 * Live ⌘K Command Palette for OpenAgents Desktop & Mobile (`OpenAgentsApp`).
 * Supports fuzzy search across actions and threads plus a nested Models page.
 */
export const renderAppCommandPalette = (
  h: Html.H<AppMsg>,
  model: AppModel
) => {
  const inModelsPage = model.commandPalettePage === "models"

  const items: ReadonlyArray<CommandItem> = inModelsPage
    ? model.availableModels.map((m) => ({
        value: `model:${m.id}`,
        label: m.name || m.id,
        group: "models",
        current: m.id === model.selectedModel,
        keywords: [m.id, ...(m.local ? ["local", "offline"] : ["cloud"])]
      }))
    : [
        {
          value: "action:new-chat",
          label: "New chat",
          group: "actions",
          icon: "plus",
          shortcut: "⌘N",
          keywords: ["create", "conversation", "thread"]
        },
        {
          value: "action:models",
          label: "Choose model",
          group: "actions",
          icon: "sparkles",
          shortcut: "⌘'",
          keywords: ["llm", "switch", "ai", "model"]
        },
        {
          value: "action:toggle-sidebar",
          label: model.sidebarOpen ? "Hide sidebar" : "Show sidebar",
          group: "actions",
          icon: "panel-left",
          shortcut: "⌘B",
          keywords: ["sidebar", "navigation", "threads"]
        },
        {
          value: "action:sidebar-search",
          label: "Search threads",
          group: "actions",
          icon: "search",
          keywords: ["filter", "sidebar", "find"]
        },
        {
          value: "action:focus-mode",
          label: model.focusMode ? "Exit focus mode" : "Focus mode",
          group: "actions",
          icon: "maximize-2",
          shortcut: "⌘.",
          keywords: ["zen", "focus", "distraction"]
        },
        {
          value: "action:settings",
          label: "Settings",
          group: "actions",
          icon: "settings",
          shortcut: "⌘,",
          keywords: ["preferences", "account", "credits"]
        },
        ...model.conversations.map((conv) => ({
          value: `thread:${conv.id}`,
          label: formatAppConversationTitle(conv),
          group: "threads",
          current: conv.id === model.conversationId && model.activeView === "chat",
          keywords: [conv.id, ...(conv.workspace ? [conv.workspace] : [])]
        }))
      ]

  return CommandDialog(h, {
    key: "app-command-palette-dialog",
    open: model.commandPaletteOpen,
    onClose: AppMsg.ClosedCommandPalette(),
    items,
    groups: inModelsPage ? MODEL_GROUPS : ROOT_GROUPS,
    pages: inModelsPage ? [{ id: "models", title: "Models" }] : [],
    query: model.commandPaletteQuery,
    value: model.commandPaletteActiveValue,
    label: "Command menu",
    placeholder: inModelsPage ? "Filter models" : "Search commands or threads",
    shortcutHint: "⌘K",
    testId: "app-command-palette",
    onQueryChange: (query) => AppMsg.UpdatedCommandPaletteQuery({ query }),
    onValueChange: (value) => AppMsg.ChangedCommandPaletteActive({ value }),
    onPopPage: () => AppMsg.PoppedCommandPalettePage(),
    onSelect: (item) => {
      if (item.value === "action:models") {
        return AppMsg.OpenedCommandPalettePage({ page: "models" })
      }
      if (item.value === "action:new-chat") {
        return AppMsg.StartedNewConversation()
      }
      if (item.value === "action:toggle-sidebar") {
        return AppMsg.ToggledSidebar()
      }
      if (item.value === "action:sidebar-search") {
        return AppMsg.FocusedSidebarSearch()
      }
      if (item.value === "action:focus-mode") {
        return AppMsg.ToggledFocusMode()
      }
      if (item.value === "action:settings") {
        return AppMsg.RequestedOpenSettings()
      }
      if (item.value.startsWith("thread:")) {
        return AppMsg.SelectedConversation({
          id: item.value.slice("thread:".length)
        })
      }
      if (item.value.startsWith("model:")) {
        return AppMsg.SettingsSelectedModel({
          model: item.value.slice("model:".length)
        })
      }
      return AppMsg.ClosedCommandPalette()
    }
  })
}
