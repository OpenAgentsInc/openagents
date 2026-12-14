import type { UsageModelBreakdown } from "@openagentsinc/shared/usage.ts"
import {
  ConsoleUsagePanel,
  type ConsoleUsageBreakdownMetric,
  type ConsoleUsageGranularity,
  type ConsoleUsageTrafficFilter
} from "./ConsoleUsagePanel.ts"
import type { UsageTimeBucketPoint } from "./UsageTimeChart.ts"
import { control, defineStories } from "./library/story.ts"

const BASE_DAY = Date.UTC(2026, 10, 15, 0, 0, 0)
const DAY_MS = 86_400_000

const SAMPLE_DAILY: ReadonlyArray<UsageTimeBucketPoint> = Array.from({ length: 30 }, (_, i) => {
  const wave = ((i * 7 + 3) % 11) + 1
  const requests = i % 4 === 0 ? 0 : wave * 6
  const inputTokens = requests * 2400
  const outputTokens = requests * 620
  const cachedTokens = Math.round(inputTokens * 0.42)
  const usdMicros = Math.round(requests * 42_000)
  return {
    bucketStartMs: BASE_DAY + i * DAY_MS,
    requests,
    inputTokens,
    outputTokens,
    reasoningTokens: Math.round(outputTokens * 0.15),
    cachedTokens,
    totalTokens: inputTokens + outputTokens,
    usdMicros
  }
})

const EMPTY_DAILY: ReadonlyArray<UsageTimeBucketPoint> = Array.from({ length: 30 }, (_, i) => ({
  bucketStartMs: BASE_DAY + i * DAY_MS,
  requests: 0,
  inputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  cachedTokens: 0,
  totalTokens: 0,
  usdMicros: 0
}))

const SAMPLE_MODELS: ReadonlyArray<UsageModelBreakdown> = [
  {
    model: "openagents/pq4a-confidential",
    requests: 420,
    inputTokens: 1_240_000,
    outputTokens: 310_000,
    reasoningTokens: 46_500,
    cachedTokens: 540_000,
    totalTokens: 1_550_000,
    usdMicros: 12_450_000
  },
  {
    model: "confidential/gpt-oss-120b",
    requests: 195,
    inputTokens: 640_000,
    outputTokens: 180_000,
    reasoningTokens: 27_000,
    cachedTokens: 220_000,
    totalTokens: 820_000,
    usdMicros: 5_210_000
  }
]

export default defineStories({
  group: "Patterns",
  title: "ConsoleUsagePanel",
  covers: ["ConsoleUsagePanel"],
  status: "stable",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-2",
    "--oa-hairline",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted",
    "--oa-ink-faint"
  ],
  layout: "fill",
  args: {
    hasData: control.boolean(true),
    period: control.select(["24h", "7d", "30d", "90d"], "30d"),
    granularity: control.select(["daily", "hourly"], "daily"),
    trafficFilter: control.select(["all", "chat", "api"], "all"),
    breakdownMetric: control.select(
      ["inputTokens", "outputTokens", "cachedTokens", "usdMicros", "requests"],
      "inputTokens"
    )
  },
  render: (h, args, ctx) =>
    h.div.attrs({ "data-words": "skip" }).children(
      ConsoleUsagePanel(h, {
        hourlySeries: [],
        dailySeries: args.hasData ? SAMPLE_DAILY : EMPTY_DAILY,
        byModel: args.hasData ? SAMPLE_MODELS : [],
        period: args.period as "24h" | "7d" | "30d" | "90d",
        granularity: args.granularity as ConsoleUsageGranularity,
        trafficFilter: args.trafficFilter as ConsoleUsageTrafficFilter,
        breakdownMetric: args.breakdownMetric as ConsoleUsageBreakdownMetric,
        timeZonePref: "UTC",
        activeTimeZone: "UTC",
        lifetimeTokens: args.hasData ? 2_370_000 : 0,
        lifetimeInputTokens: args.hasData ? 1_880_000 : 0,
        lifetimeOutputTokens: args.hasData ? 490_000 : 0,
        lifetimeReasoningTokens: args.hasData ? 73_500 : 0,
        lifetimeCachedTokens: args.hasData ? 760_000 : 0,
        lifetimeRequests: args.hasData ? 615 : 0,
        lifetimeUsdMicros: args.hasData ? 17_660_000 : 0,
        savedUsdMicros: args.hasData ? 4_120_000 : 0,
        onChangeTraffic: (t) => ctx.set("trafficFilter", t),
        onChangePeriod: (p) => ctx.set("period", p),
        onChangeGranularity: (g) => ctx.set("granularity", g),
        onChangeBreakdownMetric: (m) => ctx.set("breakdownMetric", m),
        onChangeTimeZone: (tz) => ctx.action("TimeZone", tz),
        onRefresh: ctx.action("Refresh", "usage"),
        onExportCsv: ctx.action("ExportCsv", "usage.csv")
      })
    ),
  stories: {
    Populated: {
      args: { hasData: true, period: "30d", breakdownMetric: "inputTokens" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("usage-chart-spend")).toExist()
    },
    Empty: {
      args: { hasData: false, period: "30d" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("usage-total-spend")).toHaveText("$0.00")
    }
  },
  budget: { words: 0 }
})
