import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import {
  GlobalSearchHit,
  GlobalSearchResponse,
  matchesParsedSearchQuery,
  parseSearchQuery,
  type ActivityLogDisplayMode
} from "@openagentsinc/shared/thread-hygiene.ts"
import {
  Badge,
  Button,
  Dialog,
  EmptyMessage,
  Icon,
  Input,
  Kbd,
  LoadingIndicator,
  type IconName
} from "@openagentsinc/ui"

export const PaletteActionId = Schema.Literals([
  "new-chat",
  "manage-teams",
  "manage-projects",
  "open-pull-requests",
  "open-issues",
  "manage-environments",
  "pick-local-folder",
  "open-settings",
  "open-keybindings",
  "open-credits",
  "toggle-sidebar",
  "toggle-inspector",
  "toggle-terminal-drawer",
  "tab-diffs",
  "tab-files",
  "tab-preview",
  "tab-terminal",
  "tab-pull-request",
  "tab-side-chat",
  "tab-activity",
  "reopen-closed-tab",
  "open-btw",
  "open-side-chat",
  "toggle-split-compare",
  "find-in-thread",
  "toggle-minimap",
  "cycle-activity-mode",
  "toggle-zen-mode",
  "compact-session",
  "export-transcript",
  "export-diagnostics",
  "fork-thread",
  "settle-thread",
  "snooze-thread-1h",
  "archive-thread",
  "undo-thread-action",
  "focus-next-landmark",
  "focus-prev-landmark",
  "mode-ask",
  "mode-plan",
  "mode-auto",
  "model-neon",
  "model-carbon",
  "model-hydrogen",
  "model-argon",
  "model-flash",
  "toggle-dictation",
  "toggle-live-voice",
  "toggle-theme"
])
export type PaletteActionId = typeof PaletteActionId.Type

const SearchServerCmd = Command.make(
  "palette/SearchServer",
  {
    args: { query: Schema.String },
    mode: "switch"
  },
  ({ query }) =>
    Effect.promise(async () => {
      const trimmed = query.trim()
      if (trimmed.length === 0) {
        return CommandPaletteMessage.LoadedSearchResults({
          query: trimmed,
          response: null
        })
      }
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}&limit=30`, {
          headers: { accept: "application/json" },
          credentials: "same-origin"
        })
        if (!res.ok) {
          return CommandPaletteMessage.LoadedSearchResults({ query: trimmed, response: null })
        }
        const data = (await res.json()) as GlobalSearchResponse
        return CommandPaletteMessage.LoadedSearchResults({ query: trimmed, response: data })
      } catch {
        return CommandPaletteMessage.LoadedSearchResults({ query: trimmed, response: null })
      }
    })
)

export const CommandPaletteProps = Schema.Struct({
  open: Schema.Boolean,
  theme: Schema.Literals(["dark", "light"]),
  sidebarOpen: Schema.Boolean,
  inspectorOpen: Schema.Boolean,
  executionMode: Schema.Literals(["ask", "plan", "auto"]),
  activityLogMode: Schema.optional(Schema.Literals(["show_all", "hide_successful", "hide_all", "zen"])),
  minimapEnabled: Schema.optional(Schema.Boolean),
  isDesktop: Schema.optional(Schema.Boolean),
  canPickLocalFolder: Schema.optional(Schema.Boolean)
})
export type CommandPaletteProps = typeof CommandPaletteProps.Type

export const CommandPaletteModel = Schema.Struct({
  query: Schema.String,
  selectedIndex: Schema.Number,
  searching: Schema.Boolean,
  searchQuery: Schema.String,
  searchResponse: Schema.NullOr(GlobalSearchResponse)
})
export type CommandPaletteModel = typeof CommandPaletteModel.Type

export const CommandPaletteMessage = UiSchema.TaggedEnum({
  UpdatedQuery: { value: Schema.String },
  LoadedSearchResults: {
    query: Schema.String,
    response: Schema.NullOr(GlobalSearchResponse)
  },
  MovedSelection: { delta: Schema.Number },
  Submitted: {},
  ClickedAction: { action: PaletteActionId },
  ClickedSearchHit: { hit: GlobalSearchHit },
  Closed: {}
})
export type CommandPaletteMessage = typeof CommandPaletteMessage.Type

export const CommandPaletteEmit = UiSchema.TaggedEnum({
  SelectedAction: { action: PaletteActionId },
  SelectedConversationHit: {
    conversationId: Schema.String,
    archived: Schema.optional(Schema.Boolean)
  },
  SelectedProjectHit: { projectId: Schema.String },
  SelectedSettingHit: { section: Schema.String },
  RequestedClose: {}
})
export type CommandPaletteEmit = typeof CommandPaletteEmit.Type

interface PaletteActionItem {
  readonly kind: "action"
  readonly id: PaletteActionId
  readonly label: string
  readonly group: string
  readonly icon: IconName
  readonly shortcut?: string | undefined
  readonly badge?: string | undefined
}

type UnifiedPaletteEntry =
  | PaletteActionItem
  | { readonly kind: "hit"; readonly hit: GlobalSearchHit }

const buildItems = (props: CommandPaletteProps): ReadonlyArray<PaletteActionItem> => {
  const mode: ActivityLogDisplayMode = props.activityLogMode ?? "show_all"
  return [
    { kind: "action", id: "new-chat", label: "New Conversation", group: "Workspace", icon: "plus", shortcut: "⌘N" },
    ...((props.canPickLocalFolder ?? props.isDesktop)
      ? [
          {
            kind: "action" as const,
            id: "pick-local-folder" as const,
            label: "Choose Working Folder…",
            group: "Desktop",
            icon: "folder" as const
          }
        ]
      : []),
    { kind: "action", id: "open-btw", label: "Quick Side Question (/btw)", group: "Threads", icon: "message-square", shortcut: "⌘⇧K" },
    { kind: "action", id: "open-side-chat", label: "Open Side Chat (/side)", group: "Threads", icon: "message-square", shortcut: "⌘⇧." },
    { kind: "action", id: "toggle-split-compare", label: "Toggle Split-Thread Compare", group: "Threads", icon: "columns", shortcut: "⌘⌥\\" },
    { kind: "action", id: "compact-session", label: "Compact Session Context", group: "Threads", icon: "layers" },
    { kind: "action", id: "export-transcript", label: "Copy Transcript Markdown", group: "Threads", icon: "copy" },
    { kind: "action", id: "fork-thread", label: "Fork Current Thread", group: "Threads", icon: "git-fork", shortcut: "⌘⇧F" },
    { kind: "action", id: "settle-thread", label: "Settle Current Thread", group: "Threads", icon: "check-circle", shortcut: "⌘⇧S" },
    { kind: "action", id: "snooze-thread-1h", label: "Snooze Current Thread (1 hour)", group: "Threads", icon: "clock", shortcut: "⌘⇧H" },
    { kind: "action", id: "archive-thread", label: "Archive Current Thread", group: "Threads", icon: "archive", shortcut: "⌘⇧A" },
    { kind: "action", id: "undo-thread-action", label: "Undo Last Thread Action", group: "Threads", icon: "undo-2", shortcut: "⌘Z" },
    { kind: "action", id: "find-in-thread", label: "Find in Thread", group: "Timeline", icon: "search", shortcut: "⌘F" },
    {
      kind: "action",
      id: "toggle-zen-mode",
      label: mode === "zen" ? "Exit Zen Mode" : "Enter Zen Mode",
      group: "Timeline",
      icon: mode === "zen" ? "minimize-2" : "maximize-2",
      shortcut: "⌘⇧Z",
      ...(mode === "zen" ? { badge: "active" } : {})
    },
    {
      kind: "action",
      id: "cycle-activity-mode",
      label: `Cycle Activity Log Mode (${mode})`,
      group: "Timeline",
      icon: "sliders",
      shortcut: "⌘⇧L"
    },
    {
      kind: "action",
      id: "toggle-minimap",
      label: props.minimapEnabled === false ? "Show Timeline Minimap" : "Hide Timeline Minimap",
      group: "Timeline",
      icon: "layers",
      shortcut: "⌘⇧M"
    },
    { kind: "action", id: "reopen-closed-tab", label: "Reopen Closed Right Panel Tab", group: "Right Panel", icon: "undo-2", shortcut: "⌘⇧T" },
    {
      kind: "action",
      id: "toggle-sidebar",
      label: props.sidebarOpen ? "Hide Conversations Sidebar" : "Show Conversations Sidebar",
      group: "Workspace",
      icon: "panel-left",
      shortcut: "⌘B"
    },
    {
      kind: "action",
      id: "toggle-inspector",
      label: props.inspectorOpen ? "Hide Right Panel" : "Show Right Panel",
      group: "Workspace",
      icon: "panel-right",
      shortcut: "⌘\\"
    },
    {
      kind: "action",
      id: "toggle-terminal-drawer",
      label: "Toggle Interactive Terminal Drawer",
      group: "Workspace",
      icon: "terminal",
      shortcut: "⌃`"
    },
    { kind: "action", id: "tab-diffs", label: "Open Right Panel → Diffs", group: "Right Panel", icon: "git-diff" },
    { kind: "action", id: "tab-files", label: "Open Right Panel → Files", group: "Right Panel", icon: "folder" },
    { kind: "action", id: "tab-terminal", label: "Open Right Panel → Terminal", group: "Right Panel", icon: "terminal" },
    { kind: "action", id: "tab-preview", label: "Open Right Panel → Live Preview", group: "Right Panel", icon: "monitor" },
    { kind: "action", id: "tab-pull-request", label: "Open Right Panel → Pull Request", group: "Right Panel", icon: "git-pull-request" },
    { kind: "action", id: "tab-side-chat", label: "Open Right Panel → Side Chat", group: "Right Panel", icon: "message-square" },
    { kind: "action", id: "tab-activity", label: "Open Right Panel → Activity & Checkpoints", group: "Right Panel", icon: "activity" },
    { kind: "action", id: "focus-next-landmark", label: "Focus Next Workspace Area", group: "Focus", icon: "arrow-right", shortcut: "F6" },
    { kind: "action", id: "focus-prev-landmark", label: "Focus Previous Workspace Area", group: "Focus", icon: "arrow-left", shortcut: "⇧F6" },
    { kind: "action", id: "open-keybindings", label: "Keyboard Shortcuts & Keybindings", group: "Settings", icon: "keyboard", shortcut: "⌘⇧?" },
    { kind: "action", id: "open-settings", label: "Account & Settings", group: "Settings", icon: "settings", shortcut: "⌘," },
    { kind: "action", id: "export-diagnostics", label: "Download Diagnostics Bundle…", group: "Settings", icon: "download" },
    { kind: "action", id: "model-neon", label: "Use Model: Gemini 4 Neon", group: "Models", icon: "sparkles" },
    { kind: "action", id: "model-carbon", label: "Use Model: Gemini 4 Carbon", group: "Models", icon: "sparkles" },
    { kind: "action", id: "model-hydrogen", label: "Use Model: Gemini 4 Hydrogen", group: "Models", icon: "sparkles" },
    { kind: "action", id: "model-argon", label: "Use Model: Gemini 4 Argon", group: "Models", icon: "sparkles" },
    { kind: "action", id: "model-flash", label: "Use Model: Gemini 3.8 Flash", group: "Models", icon: "sparkles" },
    { kind: "action", id: "open-credits", label: "Credits & Billing", group: "Account", icon: "credit-card" },
    { kind: "action", id: "manage-teams", label: "Teams, Members & Invitations", group: "Workspace", icon: "users" },
    { kind: "action", id: "manage-projects", label: "Projects, Repos & Instructions", group: "Workspace", icon: "briefcase" },
    { kind: "action", id: "open-pull-requests", label: "Pull Requests Inbox", group: "Workspace", icon: "git-pull-request" },
    { kind: "action", id: "open-issues", label: "Issues Inbox", group: "Workspace", icon: "inbox" },
    { kind: "action", id: "manage-environments", label: "Sandbox Environments & Pre-cloned Repos", group: "Workspace", icon: "git-branch" },
    {
      kind: "action",
      id: "mode-ask",
      label: "Execution Mode: Ask (Approval Gated)",
      group: "Agent Mode",
      icon: "shield",
      ...(props.executionMode === "ask" ? { badge: "active" } : {})
    },
    {
      kind: "action",
      id: "mode-plan",
      label: "Execution Mode: Plan Only",
      group: "Agent Mode",
      icon: "file-text",
      ...(props.executionMode === "plan" ? { badge: "active" } : {})
    },
    {
      kind: "action",
      id: "mode-auto",
      label: "Execution Mode: Full Auto",
      group: "Agent Mode",
      icon: "sparkles",
      ...(props.executionMode === "auto" ? { badge: "active" } : {})
    },
    { kind: "action", id: "toggle-dictation", label: "Toggle Voice Dictation", group: "Voice", icon: "mic", shortcut: "⌥Space" },
    { kind: "action", id: "toggle-live-voice", label: "Toggle Live Voice Duplex Conversation", group: "Voice", icon: "radio", shortcut: "⌥⇧Space" },
    {
      kind: "action",
      id: "toggle-theme",
      label: props.theme === "dark" ? "Switch to Light Theme" : "Switch to Dark Theme",
      group: "Appearance",
      icon: props.theme === "dark" ? "sun" : "moon"
    }
  ]
}

const buildUnifiedEntries = (
  props: CommandPaletteProps,
  model: CommandPaletteModel
): ReadonlyArray<UnifiedPaletteEntry> => {
  const parsed = parseSearchQuery(model.query)
  const actions = buildItems(props)
  const matchingActions: Array<UnifiedPaletteEntry> = (
    parsed.isEmpty
      ? actions
      : actions.filter((item) =>
          matchesParsedSearchQuery(`${item.label} ${item.group} ${item.id}`, parsed)
        )
  ).map((a) => a)

  const serverHits: Array<UnifiedPaletteEntry> =
    !parsed.isEmpty && model.searchResponse !== null && model.searchResponse.hits.length > 0
      ? model.searchResponse.hits.map((hit) => ({ kind: "hit" as const, hit }))
      : []

  return [...serverHits, ...matchingActions]
}

const iconForSearchHit = (kind: GlobalSearchHit["kind"]): IconName => {
  switch (kind) {
    case "conversation":
      return "message-square"
    case "project":
      return "briefcase"
    case "pull_request":
      return "git-pull-request"
    case "setting":
      return "settings"
  }
}

const labelForHitGroup = (kind: GlobalSearchHit["kind"]): string => {
  switch (kind) {
    case "conversation":
      return "Conversations"
    case "project":
      return "Projects"
    case "pull_request":
      return "Pull Requests"
    case "setting":
      return "Settings"
  }
}

export const CommandPalette = Html.component({
  name: "CommandPalette",
  props: CommandPaletteProps,
  model: CommandPaletteModel,
  message: CommandPaletteMessage,
  events: CommandPaletteEmit
}).make({
  init: () => ({
    query: "",
    selectedIndex: 0,
    searching: false,
    searchQuery: "",
    searchResponse: null
  }),
  update: {
    UpdatedQuery: ($, { value }) => {
      const trimmed = value.trim()
      if (trimmed.length === 0) {
        return $.evolve({
          query: value,
          selectedIndex: 0,
          searching: false,
          searchQuery: "",
          searchResponse: null
        })
      }
      return $.evolve({
        query: value,
        selectedIndex: 0,
        searching: true,
        searchQuery: trimmed
      }).run(SearchServerCmd.make({ query: trimmed }))
    },
    LoadedSearchResults: ($, { query, response }) => {
      if (query !== $.model.searchQuery) return $.model
      return $.evolve({ searching: false, searchResponse: response })
    },
    MovedSelection: ($, { delta }) => {
      const list = buildUnifiedEntries($.props, $.model)
      if (list.length === 0) return $.model
      const next = ($.model.selectedIndex + delta + list.length) % list.length
      return $.evolve({ selectedIndex: next })
    },
    Submitted: ($) => {
      const list = buildUnifiedEntries($.props, $.model)
      const picked = list[$.model.selectedIndex] ?? list[0]
      if (!picked) return $.model
      const reset = $.evolve({
        query: "",
        selectedIndex: 0,
        searching: false,
        searchQuery: "",
        searchResponse: null
      })
      if (picked.kind === "action") {
        return reset.emit(CommandPaletteEmit.SelectedAction({ action: picked.id }))
      }
      const hit = picked.hit
      if (hit.kind === "conversation" && hit.conversationId) {
        return reset.emit(
          CommandPaletteEmit.SelectedConversationHit({
            conversationId: hit.conversationId,
            ...(hit.archived !== undefined ? { archived: hit.archived } : {})
          })
        )
      }
      if (hit.kind === "project" && hit.projectId) {
        return reset.emit(CommandPaletteEmit.SelectedProjectHit({ projectId: hit.projectId }))
      }
      if (hit.kind === "pull_request") {
        if (hit.conversationId) {
          return reset.emit(
            CommandPaletteEmit.SelectedConversationHit({ conversationId: hit.conversationId })
          )
        }
        if (hit.projectId) {
          return reset.emit(CommandPaletteEmit.SelectedProjectHit({ projectId: hit.projectId }))
        }
      }
      if (hit.kind === "setting" && hit.settingSection) {
        return reset.emit(CommandPaletteEmit.SelectedSettingHit({ section: hit.settingSection }))
      }
      return reset.emit(CommandPaletteEmit.RequestedClose())
    },
    ClickedAction: ($, { action }) =>
      $.evolve({
        query: "",
        selectedIndex: 0,
        searching: false,
        searchQuery: "",
        searchResponse: null
      }).emit(CommandPaletteEmit.SelectedAction({ action })),
    ClickedSearchHit: ($, { hit }) => {
      const reset = $.evolve({
        query: "",
        selectedIndex: 0,
        searching: false,
        searchQuery: "",
        searchResponse: null
      })
      if (hit.kind === "conversation" && hit.conversationId) {
        return reset.emit(
          CommandPaletteEmit.SelectedConversationHit({
            conversationId: hit.conversationId,
            ...(hit.archived !== undefined ? { archived: hit.archived } : {})
          })
        )
      }
      if (hit.kind === "project" && hit.projectId) {
        return reset.emit(CommandPaletteEmit.SelectedProjectHit({ projectId: hit.projectId }))
      }
      if (hit.kind === "pull_request") {
        if (hit.conversationId) {
          return reset.emit(
            CommandPaletteEmit.SelectedConversationHit({ conversationId: hit.conversationId })
          )
        }
        if (hit.projectId) {
          return reset.emit(CommandPaletteEmit.SelectedProjectHit({ projectId: hit.projectId }))
        }
      }
      if (hit.kind === "setting" && hit.settingSection) {
        return reset.emit(CommandPaletteEmit.SelectedSettingHit({ section: hit.settingSection }))
      }
      return reset.emit(CommandPaletteEmit.RequestedClose())
    },
    Closed: ($) =>
      $.evolve({
        query: "",
        selectedIndex: 0,
        searching: false,
        searchQuery: "",
        searchResponse: null
      }).emit(CommandPaletteEmit.RequestedClose())
  },
  view: (h, model) => {
    const props = h.props
    const entries = buildUnifiedEntries(props, model)
    const parsed = parseSearchQuery(model.query)

    return Dialog(h, {
      key: "command-palette-dialog",
      open: props.open,
      onClose: CommandPaletteMessage.Closed(),
      title: "Command Palette",
      hideHeader: true,
      placement: "top",
      size: "md",
      testId: "command-palette",
      children: [
        h.div.class("border-b border-default p-3 flex flex-col gap-1.5").children(
          Input(h, {
            value: model.query,
            placeholder: 'Search commands, threads, messages ("exact phrase"), PRs, settings…',
            size: "md",
            variant: "soft",
            clearable: true,
            startAdornment: model.searching
              ? LoadingIndicator(h, { size: 14, label: "Searching" })
              : Icon(h, { name: "search", size: 15 }),
            endAdornment: Kbd(h, "Esc"),
            ariaLabel: "Command palette search",
            testId: "command-palette-input",
            onInput: (value) => CommandPaletteMessage.UpdatedQuery({ value }),
            onClear: CommandPaletteMessage.UpdatedQuery({ value: "" }),
            onKeyDown: ({ key }) => {
              if (key === "ArrowDown") return CommandPaletteMessage.MovedSelection({ delta: 1 })
              if (key === "ArrowUp") return CommandPaletteMessage.MovedSelection({ delta: -1 })
              if (key === "Enter") return CommandPaletteMessage.Submitted()
              if (key === "Escape") return CommandPaletteMessage.Closed()
              return undefined
            }
          }),
          !parsed.isEmpty && model.searchResponse !== null
            ? h.div
                .class("flex items-center gap-2 text-[11px] font-mono text-tertiary px-0.5")
                .attrs({ "data-testid": "command-palette-search-counts" })
                .children(
                  `${model.searchResponse.counts.conversations} threads · ${model.searchResponse.counts.projects} projects · ${model.searchResponse.counts.pullRequests} PRs · ${model.searchResponse.counts.settings} settings`,
                  parsed.phrases.length > 0
                    ? ` · exact: ${parsed.phrases.map((p) => `"${p}"`).join(", ")}`
                    : ""
                )
            : null
        ),
        h.div
          .class("flex flex-col gap-1 p-2 max-h-96 overflow-y-auto")
          .attrs({ "data-testid": "command-palette-results" })
          .children(
            entries.length === 0
              ? EmptyMessage(h, {
                  icon: "search",
                  title: "No matching results",
                  description:
                    'Try searching for commands, thread titles, "exact phrases" in messages, projects, PRs, or settings.'
                })
              : entries.map((entry, idx) => {
                  const selected = idx === model.selectedIndex
                  if (entry.kind === "hit") {
                    const hit = entry.hit
                    return Button(h, {
                      key: hit.id,
                      color: "secondary",
                      variant: selected ? "soft" : "ghost",
                      size: "sm",
                      block: true,
                      className: "justify-between text-left h-auto py-1.5",
                      attrs: {
                        "data-testid": `palette-hit-${hit.id}`,
                        "data-hit-kind": hit.kind
                      },
                      onClick: CommandPaletteMessage.ClickedSearchHit({ hit }),
                      children: [
                        h.div.class("flex items-start gap-2 min-w-0 flex-1").children(
                          Icon(h, { name: iconForSearchHit(hit.kind), size: 14, className: "mt-0.5 shrink-0" }),
                          h.div.class("min-w-0 flex-1").children(
                            h.div.class("text-xs font-medium text-primary truncate").children(hit.title),
                            hit.snippet
                              ? h.div.class("text-[11px] text-secondary truncate").children(hit.snippet)
                              : h.div.class("text-[11px] text-tertiary truncate").children(hit.subtitle)
                          )
                        ),
                        h.div.class("inline-flex items-center gap-1 shrink-0").children(
                          hit.archived
                            ? Badge(h, { color: "secondary", variant: "outline", size: "sm", children: "Archived" })
                            : hit.settled
                              ? Badge(h, { color: "secondary", variant: "outline", size: "sm", children: "Settled" })
                              : hit.snoozed
                                ? Badge(h, { color: "secondary", variant: "outline", size: "sm", children: "Snoozed" })
                                : null,
                          Badge(h, {
                            color: "secondary",
                            variant: "soft",
                            size: "sm",
                            children: labelForHitGroup(hit.kind)
                          })
                        )
                      ]
                    })
                  }
                  const item = entry
                  return Button(h, {
                    key: item.id,
                    color: "secondary",
                    variant: selected ? "soft" : "ghost",
                    size: "sm",
                    block: true,
                    className: "justify-between text-left",
                    attrs: { "data-testid": `palette-item-${item.id}` },
                    onClick: CommandPaletteMessage.ClickedAction({ action: item.id }),
                    children: [
                      h.span.class("inline-flex items-center gap-2 min-w-0 truncate").children(
                        Icon(h, { name: item.icon, size: 14 }),
                        h.span.class("truncate").children(item.label)
                      ),
                      h.span.class("inline-flex items-center gap-1.5 shrink-0").children(
                        item.badge
                          ? Badge(h, { color: "secondary", variant: "soft", size: "sm", children: item.badge })
                          : null,
                        item.shortcut ? Kbd(h, item.shortcut) : null
                      )
                    ]
                  })
                })
          ),
        h.div
          .class("flex flex-wrap items-center justify-between gap-2 border-t border-subtle bg-surface-secondary/50 px-3 py-2 text-[11px] text-tertiary")
          .attrs({ "data-testid": "command-palette-footer" })
          .children(
            h.div.class("flex flex-wrap items-center gap-x-3 gap-y-1").children(
              h.span.class("inline-flex items-center gap-1").children(
                Kbd(h, "↑"),
                Kbd(h, "↓"),
                h.span("Navigate")
              ),
              h.span.class("inline-flex items-center gap-1").children(
                Kbd(h, "Enter"),
                h.span("Select")
              ),
              h.span.class("inline-flex items-center gap-1").children(
                Kbd(h, "Esc"),
                h.span("Close")
              )
            )
          )
      ]
    })
  }
})
