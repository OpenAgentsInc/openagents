import type { UsageSummary } from "@openagentsinc/shared/usage.ts"
import { control, defineStories } from "../library/story.ts"
import { UsageStrip } from "./UsageStrip.ts"

const makeSummary = (idle: boolean, contextPct: number): UsageSummary => ({
  updatedAtMs: 1_766_220_000_000,
  source: "cloud",
  todayTokens: idle ? 0 : 48_200,
  todayInputTokens: idle ? 0 : 36_000,
  todayOutputTokens: idle ? 0 : 12_200,
  todayCachedTokens: 0,
  todayUsdMicros: idle ? 0 : 420_000,
  monthUsdMicros: 4_800_000,
  usdCreditsMicros: 25_000_000,
  activeRuns: idle ? 0 : 1,
  activeSessionContextPct: contextPct,
  providers: []
})

export default defineStories({
  group: "Patterns",
  title: "UsageStrip",
  tokens: ["--oa-surface-1", "--oa-hairline"],
  args: {
    contextPct: control.number(34, { min: 0, max: 100, step: 1 }),
    idle: control.boolean(false),
    signedIn: control.boolean(true)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ style: "width: 100%; max-width: 280px" }).children(
      UsageStrip(h, {
        summary: makeSummary(args.idle, args.contextPct),
        contextPct: args.contextPct,
        signedIn: args.signedIn,
        onOpenDetails: ctx.action("OpenDetails"),
        onRefresh: ctx.action("Refresh")
      })
    ),
  stories: {
    Default: {},
    Idle: { args: { idle: true, contextPct: 12 } },
    HighContext: { args: { contextPct: 88 } }
  },
  budget: { words: 20 }
})
