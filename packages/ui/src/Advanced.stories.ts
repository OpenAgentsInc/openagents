import { Effect } from "effect"
import { Advanced } from "./Advanced.ts"
import { control, defineStories } from "./library/story.ts"
import { Row, RowList } from "./Row.ts"

export default defineStories({
  group: "Primitives",
  title: "Advanced",
  spec: "DESIGN-SYSTEM.md#55-settings--configuration-anti-bloat-contract",
  status: "stable",
  tokens: ["--oa-ink-muted", "--oa-ink-body", "--oa-ink-primary", "--oa-hairline-strong", "--oa-dur-base"],
  args: {
    open: control.boolean(false),
    disabled: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.style({ width: "360px" }).children(
      Advanced(h, {
        key: `${ctx.key}-advanced`,
        open: args.open,
        disabled: args.disabled,
        onOpenChange: (open) => ctx.set("open", open),
        testId: "advanced",
        children: RowList(h, {
          label: "Advanced",
          children: [
            Row(h, { pair: { primary: "Endpoint", muted: "otel.example.com" }, size: "settings" }),
            Row(h, { pair: { primary: "Upload limit", muted: "50 MB" }, size: "settings" })
          ]
        })
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) =>
        play.expect(Locator.className("oa-advanced-trigger")).toHaveAttribute("aria-expanded", "false")
    },
    Open: {
      args: { open: true },
      budget: { words: 8 },
      play: ({ play, Locator }) =>
        play.expect(Locator.className("oa-advanced-trigger")).toHaveAttribute("aria-expanded", "true")
    },
    Toggles: {
      budget: { words: 8 },
      play: ({ play, Locator }) =>
        Effect.gen(function*() {
          yield* play.click(Locator.className("oa-advanced-trigger"))
          yield* play.expect(Locator.className("oa-advanced-trigger")).toHaveAttribute("aria-expanded", "true")
        })
    },
    Disabled: { args: { disabled: true } },
    Matrix: { matrix: { open: "*", disabled: "*" }, budget: { words: 8 } }
  },
  budget: { words: 1 }
})
