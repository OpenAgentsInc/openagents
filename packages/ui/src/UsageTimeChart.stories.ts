import { control, defineStories } from "./library/story.ts"
import {
  UsageTimeChart,
  type UsageChartMetric,
  type UsageChartPeriod,
  type UsageTimeBucketPoint
} from "./UsageTimeChart.ts"

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000
const ANCHOR_DAY_MS = Date.UTC(2026, 11, 13)
const ANCHOR_HOUR_MS = Date.UTC(2026, 11, 13, 22)

const SAMPLE_DAILY: ReadonlyArray<UsageTimeBucketPoint> = Array.from({ length: 90 }, (_, idx) => {
  const daysAgo = 89 - idx
  const wave = Math.sin(idx * 0.55) * 0.5 + 0.5
  const spike = daysAgo === 1 ? 2.1 : daysAgo === 4 ? 1.6 : daysAgo === 0 ? 1.3 : 1
  const inputTokens = daysAgo % 6 === 2 ? 0 : Math.round((14_000 + wave * 42_000) * spike)
  const reasoningTokens = Math.round(inputTokens * 0.04)
  const outputTokens = Math.round(inputTokens * 0.14) + reasoningTokens
  const totalTokens = inputTokens + outputTokens
  const requests = totalTokens > 0 ? Math.max(1, Math.round(totalTokens / 5_200)) : 0
  const usdMicros = Math.round((inputTokens * 0.5 + outputTokens * 2.0))
  return {
    bucketStartMs: ANCHOR_DAY_MS - daysAgo * DAY_MS,
    inputTokens,
    outputTokens,
    cachedTokens: Math.round(inputTokens * 0.35),
    reasoningTokens,
    totalTokens,
    requests,
    usdMicros
  }
})

const SAMPLE_HOURLY: ReadonlyArray<UsageTimeBucketPoint> = Array.from({ length: 24 }, (_, idx) => {
  const hoursAgo = 23 - idx
  const active = hoursAgo <= 4 || (hoursAgo >= 10 && hoursAgo <= 14)
  const inputTokens = active ? 2_400 + ((idx * 1_900) % 11_000) : 0
  const reasoningTokens = Math.round(inputTokens * 0.05)
  const outputTokens = Math.round(inputTokens * 0.16) + reasoningTokens
  const totalTokens = inputTokens + outputTokens
  const requests = totalTokens > 0 ? Math.max(1, Math.round(totalTokens / 2_800)) : 0
  const usdMicros = Math.round(inputTokens * 0.5 + outputTokens * 2.0)
  return {
    bucketStartMs: ANCHOR_HOUR_MS - hoursAgo * HOUR_MS,
    inputTokens,
    outputTokens,
    cachedTokens: 0,
    reasoningTokens,
    totalTokens,
    requests,
    usdMicros
  }
})

export default defineStories({
  group: "Patterns",
  title: "UsageTimeChart",
  covers: ["UsageTimeChart"],
  status: "draft",
  tokens: [
    "--oa-surface-0",
    "--oa-surface-2",
    "--oa-hairline",
    "--oa-hairline-subtle",
    "--oa-ink-primary",
    "--oa-ink-muted"
  ],
  args: {
    period: control.select(["24h", "7d", "30d", "90d"], "7d"),
    metric: control.select(["tokens", "spend", "requests"], "tokens"),
    selectedBucketMs: control.select(
      ["none", String(ANCHOR_DAY_MS)],
      "none"
    )
  },
  render: (h, args, ctx) => {
    const selectedMs =
      args.selectedBucketMs === "none" ? null : Number(args.selectedBucketMs)
    return h.div.attrs({ "data-words": "skip", style: "max-width:640px;width:100%" }).children(
      UsageTimeChart(h, {
        hourlySeries: SAMPLE_HOURLY,
        dailySeries: SAMPLE_DAILY,
        period: args.period as UsageChartPeriod,
        metric: args.metric as UsageChartMetric,
        selectedBucketMs: Number.isFinite(selectedMs) ? selectedMs : null,
        onSelectPeriod: (p) => ctx.set("period", p),
        onSelectMetric: (m) => ctx.set("metric", m),
        onSelectBucket: (ms) => ctx.set("selectedBucketMs", ms === null ? "none" : String(ms))
      })
    )
  },
  stories: {
    WeekTokens: {
      args: { period: "7d", metric: "tokens", selectedBucketMs: "none" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("usage-chart-period-7d")).toHaveAttribute("aria-pressed", "true")
    },
    DayHourly: {
      args: { period: "24h", metric: "tokens", selectedBucketMs: "none" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("usage-chart-period-24h")).toHaveAttribute("aria-pressed", "true")
    },
    MonthSpend: {
      args: { period: "30d", metric: "spend", selectedBucketMs: "none" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("usage-chart-metric-spend")).toHaveAttribute("aria-pressed", "true")
    },
    QuarterRequests: {
      args: { period: "90d", metric: "requests", selectedBucketMs: "none" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("usage-chart-period-90d")).toHaveAttribute("aria-pressed", "true")
    }
  },
  budget: { words: 0 }
})
