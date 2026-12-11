import { control, defineStories } from "../library/story.ts"
import { ContextChip, ContextChipStrip, UserMessageContextChips } from "./ContextChip.ts"

const sampleChips = [
  {
    id: "c1",
    path: "src/Guard.ts",
    startLine: 12,
    endLine: 18,
    side: "new" as const,
    comment: "Refresh before redirect"
  },
  {
    id: "c2",
    path: "src/App.ts",
    startLine: 44,
    endLine: 44,
    side: "new" as const,
    comment: "Keep route state"
  }
]

export default defineStories({
  group: "Patterns",
  title: "ContextChip",
  covers: ["ContextChipStrip", "UserMessageContextChips"],
  spec: "COMPONENT-LIBRARY.md#423-composer",
  status: "stable",
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-ink-body"],
  args: {
    count: control.select(["one", "many"], "many"),
    compact: control.boolean(false)
  },
  render: (h, args, ctx) => {
    const chips = args.count === "one" ? [sampleChips[0]!] : sampleChips
    return h.div.attrs({ style: "display: flex; flex-direction: column; gap: 10px" }).children(
      args.compact
        ? UserMessageContextChips(h, {
            chips: chips.map((chip) => ({
              id: chip.id,
              kind: "file" as const,
              label: chip.path,
              refId: chip.path
            }))
          })
        : args.count === "one"
          ? ContextChip(h, {
              chip: chips[0]!,
              onRemove: (id) => ctx.action("Remove", id)
            })
          : ContextChipStrip(h, {
              chips,
              onRemove: (id) => ctx.action("Remove", id),
              onClearAll: () => ctx.action("Clear")
            })
    )
  },
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("composer-context-chips")).toExist()
    },
    Single: { args: { count: "one" } },
    Compact: { args: { compact: true } }
  },
  budget: { words: 16 }
})
