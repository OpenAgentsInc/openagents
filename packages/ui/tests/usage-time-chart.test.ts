import { describe, expect, it } from "vitest"
import { resolveStory, storyFiles } from "../src/library/registry.ts"
import {
  UsageTimeChart,
  selectUsageSeriesForPeriod,
  type UsageTimeBucketPoint
} from "../src/UsageTimeChart.ts"
import { renderView } from "./darklit-helpers.ts"

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000
const NOW_DAY = Date.UTC(2026, 11, 13)
const NOW_HOUR = Date.UTC(2026, 11, 13, 22)

const makeDaily = (n: number): Array<UsageTimeBucketPoint> =>
  Array.from({ length: n }, (_, i) => ({
    bucketStartMs: NOW_DAY - (n - 1 - i) * DAY_MS,
    inputTokens: (i + 1) * 1_000,
    outputTokens: (i + 1) * 200,
    cachedTokens: 0,
    reasoningTokens: (i + 1) * 50,
    totalTokens: (i + 1) * 1_200,
    requests: i + 1,
    usdMicros: (i + 1) * 900
  }))

const makeHourly = (n: number): Array<UsageTimeBucketPoint> =>
  Array.from({ length: n }, (_, i) => ({
    bucketStartMs: NOW_HOUR - (n - 1 - i) * HOUR_MS,
    inputTokens: i === n - 1 ? 1_381 : 0,
    outputTokens: i === n - 1 ? 66 : 0,
    cachedTokens: 0,
    reasoningTokens: i === n - 1 ? 20 : 0,
    totalTokens: i === n - 1 ? 1_447 : 0,
    requests: i === n - 1 ? 1 : 0,
    usdMicros: i === n - 1 ? 822 : 0
  }))

describe("UsageTimeChart", () => {
  it("registers UsageTimeChart in /library with period and metric stories", () => {
    const resolved = resolveStory("patterns", "usage-time-chart")
    expect(resolved?.file.title).toBe("UsageTimeChart")
    expect(resolved?.file.stories.map((s) => s.slug)).toEqual(
      expect.arrayContaining(["week-tokens", "day-hourly", "month-spend", "quarter-requests"])
    )
    expect(storyFiles.some((f) => f.id === "patterns/usage-time-chart")).toBe(true)
  })

  it("slices hourly and daily series cleanly for 24h, 7d, 30d, and 90d", () => {
    const hourly = makeHourly(24)
    const daily = makeDaily(90)
    expect(selectUsageSeriesForPeriod(hourly, daily, "24h")).toHaveLength(24)
    expect(selectUsageSeriesForPeriod(hourly, daily, "7d")).toHaveLength(7)
    expect(selectUsageSeriesForPeriod(hourly, daily, "30d")).toHaveLength(30)
    expect(selectUsageSeriesForPeriod(hourly, daily, "90d")).toHaveLength(90)
  })

  it("renders 7-day token bars, period controls, metric controls, and accessible list on SSR", async () => {
    const daily = makeDaily(90)
    const html = await renderView((h) =>
      UsageTimeChart(h, {
        hourlySeries: makeHourly(24),
        dailySeries: daily,
        period: "7d",
        metric: "tokens"
      })
    )
    expect(html).toContain("usage-time-chart")
    expect(html).toContain("usage-chart-period-24h")
    expect(html).toContain("usage-chart-period-7d")
    expect(html).toContain("usage-chart-period-30d")
    expect(html).toContain("usage-chart-period-90d")
    expect(html).toContain("usage-chart-metric-tokens")
    expect(html).toContain("usage-chart-metric-spend")
    expect(html).toContain("usage-chart-metric-requests")
    expect(html).toContain("usage-chart-bar-0")
    expect(html).toContain("usage-chart-bar-6")
    expect(html).not.toContain("usage-chart-bar-7")
    expect(html).toContain("Last 7 days")
  })

  it("focuses a selected bucket and displays its exact date and token totals", async () => {
    const daily = makeDaily(7)
    const target = daily[6]!
    const html = await renderView((h) =>
      UsageTimeChart(h, {
        hourlySeries: makeHourly(24),
        dailySeries: daily,
        period: "7d",
        metric: "tokens",
        timeZone: "UTC",
        selectedBucketMs: target.bucketStartMs
      })
    )
    expect(html).toContain("Dec 13, 2026")
    expect(html).toContain("8.4k tokens")
    expect(html).toContain('data-selected="true"')
  })
})
