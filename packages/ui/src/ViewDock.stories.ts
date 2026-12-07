import { Effect } from "effect"
import { control, defineStories } from "./library/story.ts"
import { ViewDock } from "./ViewDock.ts"

export default defineStories({
  group: "Patterns",
  title: "ViewDock",
  spec: "COMPONENT-LIBRARY.md#425-viewdock-and-panelheader",
  status: "stable",
  tokens: ["--oa-tile", "--oa-dock-tile", "--oa-hairline", "--oa-ink-primary", "--oa-ink-inverse", "--oa-ink-body"],
  args: {
    value: control.select(["thread", "structure", "canvas", "changes", "files", "terminal"], "thread"),
    size: control.select(["tile", "dock"], "tile")
  },
  render: (h, args, ctx) =>
    ViewDock(h, {
      key: `${ctx.key}-dock`,
      label: "Views",
      // `message-square`, `list-checks` and `layers` stand in until the icons
      // agent lands the Ring tile, `rail` and `grid-dots` glyphs.
      items: [
        { value: "thread", icon: "message-square", label: "Thread" },
        { value: "structure", icon: "list-checks", label: "Structure" },
        { value: "canvas", icon: "layers", label: "Canvas" },
        { value: "changes", icon: "git-diff", label: "Changes" },
        { value: "files", icon: "folder", label: "Files" },
        { value: "terminal", icon: "terminal", label: "Terminal" }
      ],
      value: args.value,
      size: args.size,
      onSelect: (value) => ctx.set("value", value),
      testId: "dock"
    }),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("dock-thread")).toHaveAttribute("aria-selected", "true")
    },
    Switches: {
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.click(Locator.testId("dock-files"))
          yield* play.expect(Locator.testId("dock-files")).toHaveAttribute("aria-selected", "true")
          yield* play.expect(Locator.attr("aria-selected", "true")).toHaveCount(1)
        })
    },
    Changes: { args: { value: "changes" } },
    Dense: { args: { size: "dock" } },
    Matrix: { matrix: { value: "*", size: "*" } }
  },
  budget: { words: 0 }
})
