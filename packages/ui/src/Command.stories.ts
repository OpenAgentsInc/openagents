import { Button } from "./Button.ts"
import { Command, CommandDialog, type CommandGroup, type CommandItem } from "./Command.ts"
import { control, defineStories } from "./library/story.ts"

const STORY_GROUPS: ReadonlyArray<CommandGroup> = [
  { id: "actions", heading: "Actions", separatorAfter: true },
  { id: "threads", heading: "Threads" }
]

const STORY_ITEMS: ReadonlyArray<CommandItem> = [
  { value: "new-chat", label: "New chat", group: "actions", icon: "plus", shortcut: "⌘N", keywords: ["create"] },
  { value: "model", label: "Choose model", group: "actions", icon: "sparkles", shortcut: "⌘'" },
  { value: "settings", label: "Settings", group: "actions", icon: "settings", shortcut: "⌘," },
  { value: "thread-1", label: "Login redirect", group: "threads", current: true },
  { value: "thread-2", label: "Release checklist", group: "threads" }
]

export default defineStories({
  group: "Primitives",
  title: "Command",
  covers: ["CommandDialog", "DesktopCommandPalette"],
  spec: "COMPONENT-LIBRARY.md#413-dialog-drawer-sheet",
  status: "draft",
  tokens: ["--oa-surface-1", "--oa-surface-2", "--oa-hairline", "--oa-radius-card", "--oa-dur-fast"],
  args: {
    query: control.text(""),
    value: control.text("new-chat"),
    loading: control.boolean(false),
    dialogOpen: control.boolean(false),
    nestedPage: control.boolean(false)
  },
  render: (h, args, ctx) =>
    args.dialogOpen
      ? h.div.children(
          Button(h, {
            color: "secondary",
            variant: "outline",
            size: "sm",
            onClick: ctx.set("dialogOpen", true),
            attrs: { "data-testid": "story-command-open" },
            children: "Commands"
          }),
          CommandDialog(h, {
            key: ctx.key,
            open: args.dialogOpen,
            onClose: ctx.set("dialogOpen", false),
            items: STORY_ITEMS,
            groups: STORY_GROUPS,
            pages: args.nestedPage ? [{ id: "models", title: "Models" }] : undefined,
            query: args.query,
            value: args.value,
            loading: args.loading,
            shortcutHint: "⌘K",
            testId: "story-command",
            onQueryChange: (q) => ctx.set("query", q),
            onValueChange: (v) => ctx.set("value", v),
            onSelect: (item) => ctx.action("select", item.value),
            onPopPage: () => ctx.set("nestedPage", false)
          })
        )
      : Command(h, {
          key: ctx.key,
          items: STORY_ITEMS,
          groups: STORY_GROUPS,
          pages: args.nestedPage ? [{ id: "models", title: "Models" }] : undefined,
          query: args.query,
          value: args.value,
          loading: args.loading,
          shortcutHint: "⌘K",
          testId: "story-command",
          onQueryChange: (q) => ctx.set("query", q),
          onValueChange: (v) => ctx.set("value", v),
          onSelect: (item) => ctx.action("select", item.value),
          onPopPage: () => ctx.set("nestedPage", false)
        }),
  stories: {
    Default: {},
    Filtered: { args: { query: "mod" } },
    Empty: { args: { query: "zzzz" } },
    Loading: { args: { loading: true } },
    NestedPage: { args: { nestedPage: true } },
    DialogOpen: { args: { dialogOpen: true } }
  },
  budget: { words: 24 }
})
