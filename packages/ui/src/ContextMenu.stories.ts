import { ContextMenu } from "./ContextMenu.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Primitives",
  title: "ContextMenu",
  spec: "COMPONENT-LIBRARY.md#412-menu-select-popover",
  status: "stable",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card", "--oa-sem-alert"],
  args: {
    open: control.boolean(false),
    disabledDelete: control.boolean(false)
  },
  render: (h, args, ctx) =>
    ContextMenu(h, {
      key: ctx.key,
      open: args.open,
      onOpen: ctx.set("open", true),
      onClose: ctx.set("open", false),
      onPick: (value) => ctx.action("Pick", value),
      testId: "story-context-menu",
      items: [
        { value: "copy", label: "Copy", icon: "copy" },
        { value: "rename", label: "Rename", icon: "pencil" },
        {
          value: "delete",
          label: "Delete",
          icon: "trash",
          danger: true,
          disabled: args.disabledDelete,
          separatorBefore: true
        }
      ],
      children: h.div
        .attrs({
          style:
            "border: 1px dashed var(--oa-hairline); border-radius: var(--oa-radius-card); padding: 20px 28px; color: var(--oa-ink-muted)"
        })
        .children("Right-click here")
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("story-context-menu-trigger")).toExist()
    },
    Open: { args: { open: true } }
  },
  budget: { words: 8 }
})
