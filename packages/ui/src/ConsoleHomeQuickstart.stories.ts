import { ConsoleHomeQuickstart } from "./ConsoleHomeQuickstart.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Patterns",
  title: "ConsoleHomeQuickstart",
  covers: ["ConsoleHomeQuickstart"],
  status: "stable",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-hairline",
    "--oa-ink-primary",
    "--oa-ink-muted",
    "--oa-sem-ok"
  ],
  layout: "fill",
  args: {
    hasUsage: control.boolean(false),
    creditsMicros: control.select([0, 5_000_000, 25_000_000], 5_000_000)
  },
  render: (h, args) =>
    h.div.attrs({ "data-words": "skip" }).children(
      ConsoleHomeQuickstart(h, {
        planLabel: "Pro",
        creditsMicros: args.creditsMicros,
        todayTokens: args.hasUsage ? 482_100 : 0,
        todayUsdMicros: args.hasUsage ? 1_450_000 : 0,
        activeKeyCount: 3
      })
    ),
  stories: {
    FreshAccount: {
      args: { hasUsage: false, creditsMicros: 5_000_000 },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("qs-balance")).toHaveText("$5.00")
    },
    ActiveUsage: {
      args: { hasUsage: true, creditsMicros: 25_000_000 },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("qs-copy-curl")).toExist()
    }
  },
  budget: { words: 0 }
})
