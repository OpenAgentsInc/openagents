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
  Icon,
  type IconName
} from "@openagentsinc/ui/icons"
import {
  Button,
  Dialog,
  EmptyMessage,
  Input,
  Kbd
} from "@openagentsinc/ui/primitives"
import { ConnectorTree, type ConnectorTreeNode, RingGlyph } from "@openagentsinc/ui"

export const PaletteActionId = Schema.Literals([
  "new-chat",
  "manage-teams",
  "manage-projects",
  "manage-environments",
  "pick-local-folder",
  "open-settings",
  "open-keybindings",
  "open-credits",
  "toggle-sidebar",
  "toggle-terminal-drawer",
  "open-btw",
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
  "toggle-dictation",
  "toggle-live-voice"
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
  /** Longer names and old words that still find the command. */
  readonly keywords?: string | undefined
  readonly shortcut?: string | undefined
  /** The mode or toggle is on. */
  readonly active?: boolean | undefined
}

type UnifiedPaletteEntry =
  | PaletteActionItem
  | { readonly kind: "hit"; readonly hit: GlobalSearchHit }

/**
 * The palette is the destination list of the navigation tree (Threads,
 * Projects, Agents, Settings) with a search row, then every command. Labels
 * are 3 words at most. `keywords` keeps the longer names findable.
 */
const buildItems = (props: CommandPaletteProps): ReadonlyArray<PaletteActionItem> => {
  const mode: ActivityLogDisplayMode = props.activityLogMode ?? "show_all"
  return [
    // Destinations, in the order of the tree.
    { kind: "action", id: "new-chat", label: "New chat", keywords: "new conversation thread session", group: "Threads", icon: "plus", shortcut: "⌘N" },
    { kind: "action", id: "manage-projects", label: "Projects", keywords: "projects repos instructions", group: "Projects", icon: "layers" },
    { kind: "action", id: "manage-teams", label: "Teams", keywords: "teams members invitations", group: "Agents", icon: "users" },
    { kind: "action", id: "manage-environments", label: "Environments", keywords: "sandbox environments pre-cloned repos", group: "Agents", icon: "git-branch" },
    { kind: "action", id: "open-settings", label: "Settings", keywords: "account settings", group: "Settings", icon: "sliders", shortcut: "⌘," },
    { kind: "action", id: "open-credits", label: "Credits", keywords: "credits billing", group: "Settings", icon: "gauge" },
    // Commands.
    ...((props.canPickLocalFolder ?? props.isDesktop)
      ? [
          {
            kind: "action" as const,
            id: "pick-local-folder" as const,
            label: "Choose folder",
            keywords: "choose working folder desktop",
            group: "Threads",
            icon: "folder" as const
          }
        ]
      : []),
    { kind: "action", id: "open-btw", label: "Side question", keywords: "quick side question /btw", group: "Threads", icon: "message-square", shortcut: "⌘⇧K" },
    { kind: "action", id: "toggle-split-compare", label: "Compare threads", keywords: "toggle split-thread compare", group: "Threads", icon: "columns", shortcut: "⌘⌥\\" },
    { kind: "action", id: "compact-session", label: "Compact thread", keywords: "compact session context", group: "Threads", icon: "layers" },
    { kind: "action", id: "export-transcript", label: "Copy transcript", keywords: "copy transcript markdown export", group: "Threads", icon: "copy" },
    { kind: "action", id: "fork-thread", label: "Fork thread", keywords: "fork current thread", group: "Threads", icon: "git-fork", shortcut: "⌘⇧F" },
    { kind: "action", id: "settle-thread", label: "Settle thread", keywords: "settle current thread", group: "Threads", icon: "check-circle", shortcut: "⌘⇧S" },
    { kind: "action", id: "snooze-thread-1h", label: "Snooze 1 hour", keywords: "snooze current thread", group: "Threads", icon: "clock", shortcut: "⌘⇧H" },
    { kind: "action", id: "archive-thread", label: "Archive thread", keywords: "archive current thread", group: "Threads", icon: "archive", shortcut: "⌘⇧A" },
    { kind: "action", id: "undo-thread-action", label: "Undo", keywords: "undo last thread action", group: "Threads", icon: "undo-2", shortcut: "⌘Z" },
    { kind: "action", id: "find-in-thread", label: "Find", keywords: "find in thread timeline", group: "Threads", icon: "search", shortcut: "⌘F" },
    {
      kind: "action",
      id: "toggle-zen-mode",
      label: mode === "zen" ? "Exit focus" : "Focus mode",
      keywords: "enter exit zen mode focus timeline",
      group: "View",
      icon: mode === "zen" ? "minimize-2" : "maximize-2",
      shortcut: "⌘⇧Z",
      ...(mode === "zen" ? { active: true } : {})
    },
    {
      kind: "action",
      id: "cycle-activity-mode",
      label: "Activity detail",
      keywords: `cycle activity log mode ${mode} timeline`,
      group: "View",
      icon: "sliders",
      shortcut: "⌘⇧L"
    },
    {
      kind: "action",
      id: "toggle-minimap",
      label: props.minimapEnabled === false ? "Show minimap" : "Hide minimap",
      keywords: "timeline minimap",
      group: "View",
      icon: "layers",
      shortcut: "⌘⇧M"
    },
    {
      kind: "action",
      id: "toggle-sidebar",
      label: props.sidebarOpen ? "Hide sidebar" : "Show sidebar",
      keywords: "conversations sidebar workspace",
      group: "View",
      icon: "panel-left",
      shortcut: "⌘B"
    },
    {
      kind: "action",
      id: "toggle-terminal-drawer",
      label: "Terminal",
      keywords: "toggle interactive terminal drawer workspace",
      group: "View",
      icon: "terminal",
      shortcut: "⌃`"
    },
    { kind: "action", id: "focus-next-landmark", label: "Next area", keywords: "focus next workspace area", group: "View", icon: "arrow-right", shortcut: "F6" },
    { kind: "action", id: "focus-prev-landmark", label: "Previous area", keywords: "focus previous workspace area", group: "View", icon: "arrow-left", shortcut: "⇧F6" },
    { kind: "action", id: "open-keybindings", label: "Keyboard shortcuts", keywords: "keybindings settings", group: "Settings", icon: "keyboard", shortcut: "⌘⇧?" },
    { kind: "action", id: "export-diagnostics", label: "Download diagnostics", keywords: "diagnostics bundle settings", group: "Settings", icon: "download" },
    { kind: "action", id: "model-neon", label: "Gemini 4 Neon", keywords: "use model models", group: "Agents", icon: "sparkles" },
    { kind: "action", id: "model-carbon", label: "Gemini 4 Carbon", keywords: "use model models", group: "Agents", icon: "sparkles" },
    { kind: "action", id: "model-hydrogen", label: "Gemini 4 Hydrogen", keywords: "use model models", group: "Agents", icon: "sparkles" },
    {
      kind: "action",
      id: "mode-ask",
      label: "Ask first",
      keywords: "execution mode ask approval gated agent mode",
      group: "Agents",
      icon: "shield",
      ...(props.executionMode === "ask" ? { active: true } : {})
    },
    {
      kind: "action",
      id: "mode-plan",
      label: "Plan only",
      keywords: "execution mode plan agent mode",
      group: "Agents",
      icon: "file-text",
      ...(props.executionMode === "plan" ? { active: true } : {})
    },
    {
      kind: "action",
      id: "mode-auto",
      label: "Full auto",
      keywords: "execution mode auto agent mode",
      group: "Agents",
      icon: "sparkles",
      ...(props.executionMode === "auto" ? { active: true } : {})
    },
    { kind: "action", id: "toggle-dictation", label: "Dictation", keywords: "toggle voice dictation", group: "Agents", icon: "mic", shortcut: "⌥Space" },
    { kind: "action", id: "toggle-live-voice", label: "Live voice", keywords: "toggle live voice duplex conversation", group: "Agents", icon: "radio", shortcut: "⌥⇧Space" }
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
          matchesParsedSearchQuery(`${item.label} ${item.keywords ?? ""} ${item.group} ${item.id}`, parsed)
        )
  ).map((a) => a)

  const serverHits: Array<UnifiedPaletteEntry> =
    !parsed.isEmpty && model.searchResponse !== null && model.searchResponse.hits.length > 0
      ? model.searchResponse.hits.map((hit) => ({ kind: "hit" as const, hit }))
      : []

  return [...serverHits, ...matchingActions]
}

const buildPaletteNavTree = (props: CommandPaletteProps): ReadonlyArray<ConnectorTreeNode> => [
  {
    id: "threads",
    label: "Threads",
    icon: "message-square",
    children: [
      { id: "new-chat", label: "New chat" },
      { id: "find-in-thread", label: "Find" },
      { id: "open-btw", label: "Side question" },
      { id: "fork-thread", label: "Fork thread" },
      { id: "toggle-sidebar", label: props.sidebarOpen ? "Hide sidebar" : "Show sidebar" }
    ]
  },
  { id: "manage-projects", label: "Projects", icon: "layers" },
  {
    id: "agents",
    label: "Agents",
    icon: "bot",
    children: [
      { id: "manage-teams", label: "Teams" },
      { id: "manage-environments", label: "Environments" },
      { id: "toggle-live-voice", label: "Live voice" },
      { id: "toggle-dictation", label: "Dictation" }
    ]
  },
  {
    id: "settings",
    label: "Settings",
    icon: "sliders",
    children: [
      { id: "open-settings", label: "General" },
      { id: "open-credits", label: "Credits" },
      { id: "open-keybindings", label: "Shortcuts" },
      {
        id: "toggle-zen-mode",
        label: props.activityLogMode === "zen" ? "Exit focus" : "Focus mode"
      }
    ]
  }
]

const isPaletteActionId = (value: string): value is PaletteActionId =>
  Schema.is(PaletteActionId)(value)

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
        h.div.class("border-b border-subtle px-2.5 py-2 flex flex-col gap-1.5").children(
          Input(h, {
            value: model.query,
            placeholder: "Search",
            size: "md",
            variant: "soft",
            clearable: true,
            startAdornment: model.searching
              ? RingGlyph(h, { state: "working", size: 14, label: "Searching" })
              : Icon(h, { name: "search", size: 16 }),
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
                .class("flex flex-wrap items-center gap-3 text-xs tabular-nums text-tertiary px-0.5")
                .attrs({ "data-testid": "command-palette-search-counts" })
                .children(
                  h.span(`${model.searchResponse.counts.conversations} threads`),
                  h.span(`${model.searchResponse.counts.projects} projects`),
                  h.span(`${model.searchResponse.counts.pullRequests} PRs`),
                  h.span(`${model.searchResponse.counts.settings} settings`),
                  parsed.phrases.length > 0
                    ? h.span(`exact: ${parsed.phrases.map((p) => `"${p}"`).join(", ")}`)
                    : null
                )
            : null
        ),
        parsed.isEmpty
          ? h.div
              .class("border-b border-subtle px-3 py-2")
              .attrs({ "data-testid": "command-palette-nav-tree" })
              .children(
                ConnectorTree(h, {
                  key: `command-palette-tree-${props.sidebarOpen}-${props.activityLogMode ?? "show_all"}`,
                  props: {
                    label: "Places",
                    nodes: buildPaletteNavTree(props) as ReadonlyArray<never>,
                    testId: "command-palette-tree"
                  },
                  onEmit: {
                    Selected: ({ id }) =>
                      isPaletteActionId(id) ? CommandPaletteMessage.ClickedAction({ action: id }) : undefined
                  }
                })
              )
          : null,
        h.div
          .class("flex flex-col gap-1 p-2 max-h-96 overflow-y-auto")
          .attrs({ "data-testid": "command-palette-results" })
          .children(
            entries.length === 0
              ? EmptyMessage(h, { icon: "search", title: "No results" })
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
                              ? h.div.class("text-xs text-secondary truncate").children(hit.snippet)
                              : h.div.class("text-xs text-tertiary truncate").children(hit.subtitle)
                          )
                        ),
                        h.span.class("shrink-0 text-xs text-tertiary").children(
                          [
                            hit.archived ? "Archived" : hit.settled ? "Settled" : hit.snoozed ? "Snoozed" : "",
                            labelForHitGroup(hit.kind)
                          ]
                            .filter((part) => part.length > 0)
                            .join(" · ")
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
                    attrs: {
                      "data-testid": `palette-item-${item.id}`,
                      "data-active": item.active ? "true" : undefined
                    },
                    onClick: CommandPaletteMessage.ClickedAction({ action: item.id }),
                    children: [
                      h.span.class("inline-flex items-center gap-2 min-w-0 truncate").children(
                        Icon(h, { name: item.icon, size: 14 }),
                        h.span.class("truncate").children(item.label)
                      ),
                      h.span.class("inline-flex items-center gap-1.5 shrink-0").children(
                        item.active ? Icon(h, { name: "check", size: 14 }) : null,
                        item.shortcut ? Kbd(h, item.shortcut) : null
                      )
                    ]
                  })
                })
          ),
        h.div
          .class("flex flex-wrap items-center justify-between gap-2 border-t border-subtle px-3 py-2 text-xs text-tertiary")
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
