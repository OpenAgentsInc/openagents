import { control, defineStories } from "./library/story.ts"
import { Menu, MoreMenu } from "./Menu.ts"

export default defineStories({
  group: "Primitives",
  title: "Menu",
  covers: ["MoreMenu"],
  spec: "COMPONENT-LIBRARY.md#412-menu-select-popover",
  status: "draft",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card", "--oa-sem-alert"],
  args: {
    triggerLabel: control.text("Thread"),
    triggerVariant: control.select(["solid", "soft", "outline", "ghost"], "outline"),
    triggerSize: control.select(["xs", "sm", "md", "lg"], "sm"),
    disabled: control.boolean(false)
  },
  render: (h, args, ctx) =>
    Menu(h, {
      key: ctx.key,
      props: {
        triggerLabel: args.triggerLabel,
        triggerColor: "secondary",
        triggerVariant: args.triggerVariant,
        triggerSize: args.triggerSize,
        disabled: args.disabled,
        testId: "story-menu",
        items: [
          { value: "rename", label: "Rename" },
          { value: "pin", label: "Pin" },
          { value: "archive", label: "Archive" },
          { value: "delete", label: "Delete", separatorBefore: true }
        ]
      },
      onEmit: { Picked: ({ value }) => ctx.action("Picked", value) }
    }),
  stories: {
    Default: {},
    Disabled: { args: { disabled: true } },
    More: {
      render: (h, _args, ctx) =>
        MoreMenu(h, {
          key: ctx.key,
          label: "More",
          testId: "story-more-menu",
          items: [
            { value: "edit", label: "Edit" },
            { value: "archive", label: "Archive" },
            { value: "delete", label: "Delete", separatorBefore: true }
          ],
          onPick: (value) => ctx.action("Picked", value)
        }),
      play: ({ play, Locator }) => play.expect(Locator.testId("story-more-menu")).toExist()
    },
    Detailed: {
      budget: { words: 6 },
      render: (h, _args, ctx) =>
        MoreMenu(h, {
          key: ctx.key,
          label: "Thread actions",
          size: "md",
          align: "end",
          testId: "story-detailed-menu",
          items: [
            { value: "voice", label: "Voice", icon: "audio-lines" },
            { value: "jobs", label: "Jobs", icon: "terminal", detail: "2", testId: "story-detailed-jobs" },
            { value: "details", label: "Details", icon: "panel-right", checked: true },
            { value: "archive", label: "Archive", icon: "archive", danger: true, separatorBefore: true }
          ],
          onPick: (value) => ctx.action("Picked", value)
        }),
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("story-detailed-menu")).toHaveAttribute("aria-label", "Thread actions")
    },
    Matrix: { matrix: { triggerVariant: "*", triggerSize: "*" } }
  },
  // One trigger word and four one-word items.
  budget: { words: 5 }
})
