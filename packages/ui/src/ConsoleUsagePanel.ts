import type { Html } from "effect/ui/html"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import {
  USAGE_TIME_ZONE_OPTIONS,
  type UsageModelBreakdown
} from "@openagentsinc/shared/usage.ts"
import { Button } from "./Button.ts"
import { Icon } from "./Icon.ts"
import { Select } from "./Select.ts"
import {
  selectUsageSeriesForPeriod,
  type UsageChartMetric,
  type UsageChartPeriod,
  type UsageTimeBucketPoint
} from "./UsageTimeChart.ts"

/**
 * Reusable Darklit v2 Console Usage Analytics Panel (`@openagentsinc/ui`).
 *
 * Stacked Spend, Tokens, and Requests time-series charts on the left,
 * paired with a selectable per-model Breakdown sidebar on the right, plus
 * Traffic / Range / Granularity / Timezone filters and CSV export.
 */

export type ConsoleUsageTrafficFilter = "all" | "chat" | "api"
export type ConsoleUsageGranularity = "daily" | "hourly"
export type ConsoleUsageBreakdownMetric =
  | "inputTokens"
  | "outputTokens"
  | "cachedTokens"
  | "usdMicros"
  | "requests"

export interface ConsoleUsagePanelOptions<Msg> {
  readonly hourlySeries: ReadonlyArray<UsageTimeBucketPoint>
  readonly dailySeries: ReadonlyArray<UsageTimeBucketPoint>
  readonly byModel: ReadonlyArray<UsageModelBreakdown>
  readonly period: UsageChartPeriod
  readonly granularity: ConsoleUsageGranularity
  readonly trafficFilter: ConsoleUsageTrafficFilter
  readonly breakdownMetric: ConsoleUsageBreakdownMetric
  readonly timeZonePref: string
  readonly activeTimeZone: string
  readonly selectedBucketMs?: number | null | undefined

  readonly lifetimeTokens: number
  readonly lifetimeInputTokens: number
  readonly lifetimeOutputTokens: number
  readonly lifetimeReasoningTokens: number
  readonly lifetimeCachedTokens: number
  readonly lifetimeRequests: number
  readonly lifetimeUsdMicros: number
  readonly savedUsdMicros?: number | undefined
  readonly testId?: string | undefined

  readonly onChangeTraffic?: ((traffic: ConsoleUsageTrafficFilter) => Msg) | undefined
  readonly onChangePeriod?: ((period: UsageChartPeriod) => Msg) | undefined
  readonly onChangeGranularity?: ((granularity: ConsoleUsageGranularity) => Msg) | undefined
  readonly onChangeTimeZone?: ((timeZone: string) => Msg) | undefined
  readonly onChangeBreakdownMetric?: ((metric: ConsoleUsageBreakdownMetric) => Msg) | undefined
  readonly onSelectBucket?: ((bucketStartMs: number | null) => Msg) | undefined
  readonly onRefresh?: Msg | undefined
  readonly onExportCsv?: Msg | undefined
}

const formatCompact = (count: number): string => {
  const safe = Number.isFinite(count) && count > 0 ? Math.round(count) : 0
  if (safe >= 1_000_000_000) return `${(safe / 1_000_000_000).toFixed(2)}B`
  if (safe >= 1_000_000) return `${(safe / 1_000_000).toFixed(2)}M`
  if (safe >= 10_000) return `${(safe / 1_000).toFixed(1)}K`
  return safe.toLocaleString()
}

const formatTick = (ms: number, hourly: boolean, timeZone: string): string => {
  try {
    const d = new Date(ms)
    if (hourly) {
      return new Intl.DateTimeFormat("en-US", {
        timeZone,
        hour: "numeric",
        hour12: true
      }).format(d)
    }
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      month: "short",
      day: "numeric"
    }).format(d)
  } catch {
    return ""
  }
}

const metricValueOfBucket = (b: UsageTimeBucketPoint, metric: UsageChartMetric): number => {
  if (metric === "spend") return b.usdMicros
  if (metric === "requests") return b.requests
  return b.totalTokens
}

const renderStackedMetricChart = <Msg>(
  h: Html.H<Msg>,
  opts: {
    readonly key: string
    readonly title: string
    readonly metric: UsageChartMetric
    readonly buckets: ReadonlyArray<UsageTimeBucketPoint>
    readonly hourly: boolean
    readonly timeZone: string
    readonly selectedBucketMs: number | null
    readonly onSelectBucket?: ((bucketStartMs: number | null) => Msg) | undefined
  }
) => {
  const values = opts.buckets.map((b) => metricValueOfBucket(b, opts.metric))
  const total = values.reduce((acc, v) => acc + v, 0)
  const maxVal = values.reduce((acc, v) => (v > acc ? v : acc), 0)
  const hasData = maxVal > 0
  const selected =
    opts.selectedBucketMs !== null
      ? (opts.buckets.find((b) => b.bucketStartMs === opts.selectedBucketMs) ?? null)
      : null
  const displayVal = selected !== null ? metricValueOfBucket(selected, opts.metric) : total
  const formattedTotal =
    opts.metric === "spend" ? formatUsdCredits(displayVal) : formatCompact(displayVal)

  const tickIndices: Array<number> = []
  const count = opts.buckets.length
  if (count > 0) {
    const step = Math.max(1, Math.ceil(count / 6))
    for (let i = 0; i < count; i += step) {
      tickIndices.push(i)
    }
    if (tickIndices[tickIndices.length - 1] !== count - 1 && count > 1) {
      tickIndices.push(count - 1)
    }
  }

  return h.section
    .key(opts.key)
    .class("oa-console-usage-chart")
    .attrs({ "data-testid": `usage-chart-${opts.metric}` })
    .children(
      h.div.class("oa-console-usage-chart-head").children(
        h.h2.class("oa-console-card-title").children(opts.title),
        h.span
          .class("oa-console-usage-total")
          .attrs({ "data-testid": `usage-total-${opts.metric}` })
          .children(formattedTotal)
      ),
      h.div.class("oa-console-usage-plot").children(
        !hasData
          ? h.div.class("oa-console-usage-nodata").children("No data")
          : null,
        h.div.class("oa-console-usage-bars").children(
          ...opts.buckets.map((bucket, idx) => {
            const val = values[idx] ?? 0
            const pct = hasData ? Math.max(val > 0 ? 4 : 0, Math.round((val / maxVal) * 100)) : 0
            const isSelected = opts.selectedBucketMs === bucket.bucketStartMs
            const dimmed = opts.selectedBucketMs !== null && !isSelected
            const bar = h.button
              .key(`bar-${bucket.bucketStartMs}`)
              .class("oa-console-usage-bar-col")
              .attrs({
                type: "button",
                "aria-label": `${opts.title} ${formatTick(bucket.bucketStartMs, opts.hourly, opts.timeZone)}: ${opts.metric === "spend" ? formatUsdCredits(val) : formatCompact(val)}`,
                "data-selected": isSelected ? "true" : undefined,
                "data-dimmed": dimmed ? "true" : undefined
              })
              .children(
                h.span
                  .class("oa-console-usage-bar-fill")
                  .style({ height: `${pct}%` })
              )
            return opts.onSelectBucket !== undefined
              ? bar.on("click", () =>
                  opts.onSelectBucket!(isSelected ? null : bucket.bucketStartMs)
                )
              : bar
          })
        ),
        h.div.class("oa-console-usage-axis").children(
          ...tickIndices.map((idx) => {
            const b = opts.buckets[idx]
            return b !== undefined
              ? h.span
                  .key(`tick-${b.bucketStartMs}`)
                  .class("oa-console-usage-tick")
                  .children(formatTick(b.bucketStartMs, opts.hourly, opts.timeZone))
              : null
          })
        )
      )
    )
}

const breakdownValueOf = (
  row: UsageModelBreakdown,
  metric: ConsoleUsageBreakdownMetric
): number => {
  switch (metric) {
    case "inputTokens":
      return row.inputTokens
    case "outputTokens":
      return row.outputTokens
    case "cachedTokens":
      return row.cachedTokens
    case "usdMicros":
      return row.usdMicros
    case "requests":
      return row.requests
  }
}

export const ConsoleUsagePanel = <Msg>(
  h: Html.H<Msg>,
  options: ConsoleUsagePanelOptions<Msg>
) => {
  const effectivePeriod: UsageChartPeriod =
    options.granularity === "hourly" ? "24h" : options.period === "24h" ? "7d" : options.period
  const buckets = selectUsageSeriesForPeriod(
    options.hourlySeries,
    options.dailySeries,
    effectivePeriod
  )
  const hourly = effectivePeriod === "24h"

  const sortedModels = [...options.byModel].sort(
    (a, b) =>
      breakdownValueOf(b, options.breakdownMetric) -
      breakdownValueOf(a, options.breakdownMetric)
  )
  const maxBreakdown = sortedModels.reduce(
    (acc, r) => Math.max(acc, breakdownValueOf(r, options.breakdownMetric)),
    0
  )

  const tzItems = USAGE_TIME_ZONE_OPTIONS.some((o) => o.value === options.timeZonePref)
    ? USAGE_TIME_ZONE_OPTIONS.map((o) => ({
        value: o.value,
        label: o.value === "auto" ? `Auto (${options.activeTimeZone})` : o.label
      }))
    : [
        ...USAGE_TIME_ZONE_OPTIONS.map((o) => ({
          value: o.value,
          label: o.value === "auto" ? `Auto (${options.activeTimeZone})` : o.label
        })),
        { value: options.timeZonePref, label: options.timeZonePref }
      ]

  const visibleOutput = Math.max(0, options.lifetimeOutputTokens - options.lifetimeReasoningTokens)
  const cacheHitPct =
    options.lifetimeInputTokens > 0
      ? Math.min(100, Math.round((options.lifetimeCachedTokens / options.lifetimeInputTokens) * 100))
      : null

  return h.div
    .class("oa-console-usage")
    .attrs({ "data-testid": options.testId ?? "console-usage-panel" })
    .children(
      // Top filter bar
      h.div.class("oa-console-usage-toolbar").attrs({ "data-testid": "usage-toolbar" }).children(
        h.div.class("oa-console-inline-actions").children(
          Select(h, {
            key: "usage-traffic-filter",
            props: {
              value: options.trafficFilter,
              size: "xs",
              ariaLabel: "Traffic filter",
              testId: "usage-traffic-select",
              items: [
                { value: "all", label: "All traffic" },
                { value: "chat", label: "Chat" },
                { value: "api", label: "API" }
              ]
            },
            onEmit: options.onChangeTraffic
              ? {
                  Picked: ({ value }) =>
                    options.onChangeTraffic!(value as ConsoleUsageTrafficFilter)
                }
              : undefined
          }),
          Select(h, {
            key: "usage-period-filter",
            props: {
              value: options.period,
              size: "xs",
              ariaLabel: "Date range",
              testId: "usage-period-select",
              items: [
                { value: "24h", label: "Last 24 hours" },
                { value: "7d", label: "Last 7 days" },
                { value: "30d", label: "Last 30 days" },
                { value: "90d", label: "Last 90 days" }
              ]
            },
            onEmit: options.onChangePeriod
              ? { Picked: ({ value }) => options.onChangePeriod!(value as UsageChartPeriod) }
              : undefined
          }),
          Select(h, {
            key: "usage-granularity-filter",
            props: {
              value: options.granularity,
              size: "xs",
              ariaLabel: "Granularity",
              testId: "usage-granularity-select",
              items: [
                { value: "daily", label: "Daily" },
                { value: "hourly", label: "Hourly" }
              ]
            },
            onEmit: options.onChangeGranularity
              ? {
                  Picked: ({ value }) =>
                    options.onChangeGranularity!(value as ConsoleUsageGranularity)
                }
              : undefined
          }),
          Select(h, {
            key: "usage-tz-filter",
            props: {
              value: options.timeZonePref,
              size: "xs",
              ariaLabel: "Timezone",
              testId: "settings-usage-timezone-select",
              items: tzItems
            },
            onEmit: options.onChangeTimeZone
              ? { Picked: ({ value }) => options.onChangeTimeZone!(value) }
              : undefined
          })
        ),
        h.div.class("oa-console-inline-actions").children(
          options.onRefresh !== undefined
            ? Button(h, {
                variant: "ghost",
                color: "secondary",
                size: "xs",
                attrs: { "aria-label": "Refresh usage", "data-testid": "usage-refresh-btn" },
                onClick: options.onRefresh,
                children: Icon(h, { name: "refresh", size: 14 })
              })
            : null,
          options.onExportCsv !== undefined
            ? Button(h, {
                variant: "ghost",
                color: "secondary",
                size: "xs",
                attrs: { "aria-label": "Export usage CSV", "data-testid": "usage-export-csv" },
                onClick: options.onExportCsv,
                children: Icon(h, { name: "download", size: 14 })
              })
            : null
        )
      ),

      // 2-column split: stacked charts left + model breakdown right
      h.div.class("oa-console-usage-split").children(
        h.div.class("oa-console-usage-charts").children(
          renderStackedMetricChart(h, {
            key: "spend",
            title: "Spend",
            metric: "spend",
            buckets,
            hourly,
            timeZone: options.activeTimeZone,
            selectedBucketMs: options.selectedBucketMs ?? null,
            onSelectBucket: options.onSelectBucket
          }),
          renderStackedMetricChart(h, {
            key: "tokens",
            title: "Tokens",
            metric: "tokens",
            buckets,
            hourly,
            timeZone: options.activeTimeZone,
            selectedBucketMs: options.selectedBucketMs ?? null,
            onSelectBucket: options.onSelectBucket
          }),
          renderStackedMetricChart(h, {
            key: "requests",
            title: "Requests",
            metric: "requests",
            buckets,
            hourly,
            timeZone: options.activeTimeZone,
            selectedBucketMs: options.selectedBucketMs ?? null,
            onSelectBucket: options.onSelectBucket
          })
        ),

        h.aside
          .class("oa-console-usage-breakdown")
          .attrs({ "aria-label": "Usage breakdown", "data-testid": "usage-breakdown-panel" })
          .children(
            h.div.class("oa-console-card-head").children(
              h.span.class("oa-console-field-label").children("Breakdown"),
              Select(h, {
                key: "usage-breakdown-metric",
                props: {
                  value: options.breakdownMetric,
                  size: "xs",
                  ariaLabel: "Breakdown metric",
                  testId: "usage-breakdown-metric",
                  items: [
                    { value: "inputTokens", label: "Input tokens" },
                    { value: "outputTokens", label: "Output tokens" },
                    { value: "cachedTokens", label: "Cached tokens" },
                    { value: "usdMicros", label: "Spend" },
                    { value: "requests", label: "Requests" }
                  ]
                },
                onEmit: options.onChangeBreakdownMetric
                  ? {
                      Picked: ({ value }) =>
                        options.onChangeBreakdownMetric!(value as ConsoleUsageBreakdownMetric)
                    }
                  : undefined
              })
            ),

            sortedModels.length === 0
              ? h.div.class("oa-console-breakdown-empty").children("No usage in this period")
              : h.div.class("oa-console-breakdown-list").children(
                  ...sortedModels.map((row) => {
                    const val = breakdownValueOf(row, options.breakdownMetric)
                    const pct = maxBreakdown > 0 ? Math.max(4, Math.round((val / maxBreakdown) * 100)) : 0
                    const formatted =
                      options.breakdownMetric === "usdMicros"
                        ? formatUsdCredits(val)
                        : formatCompact(val)
                    return h.div.key(row.model).class("oa-console-breakdown-item").children(
                      h.div.class("oa-console-breakdown-row").children(
                        h.span.class("oa-console-breakdown-name").children(row.model),
                        h.span.class("oa-console-breakdown-val").children(formatted)
                      ),
                      h.div.class("oa-console-breakdown-track").children(
                        h.span
                          .class("oa-console-breakdown-bar")
                          .style({ width: `${pct}%` })
                      )
                    )
                  })
                ),

            h.div.class("oa-console-card-divider"),

            h.div.class("oa-console-lifetime-list").children(
              h.span.class("oa-console-field-label").children("Lifetime"),
              h.div.class("oa-console-kv-row").children(
                h.span.class("oa-console-muted-meta").children("Total tokens"),
                h.span
                  .class("oa-console-label")
                  .attrs({ "data-testid": "usage-lifetime-tokens" })
                  .children(options.lifetimeTokens.toLocaleString())
              ),
              h.div.class("oa-console-kv-row").children(
                h.span.class("oa-console-muted-meta").children("Input"),
                h.span.class("oa-console-label").children(formatCompact(options.lifetimeInputTokens))
              ),
              h.div.class("oa-console-kv-row").children(
                h.span.class("oa-console-muted-meta").children("Output"),
                h.span.class("oa-console-label").children(formatCompact(visibleOutput))
              ),
              options.lifetimeReasoningTokens > 0
                ? h.div.class("oa-console-kv-row").children(
                    h.span.class("oa-console-muted-meta").children("Thinking"),
                    h.span
                      .class("oa-console-label")
                      .children(formatCompact(options.lifetimeReasoningTokens))
                  )
                : null,
              h.div.class("oa-console-kv-row").children(
                h.span.class("oa-console-muted-meta").children("Cached"),
                h.span.class("oa-console-label").children(
                  cacheHitPct !== null
                    ? `${formatCompact(options.lifetimeCachedTokens)} (${cacheHitPct}%)`
                    : formatCompact(options.lifetimeCachedTokens)
                )
              ),
              h.div.class("oa-console-kv-row").children(
                h.span.class("oa-console-muted-meta").children("Requests"),
                h.span.class("oa-console-label").children(options.lifetimeRequests.toLocaleString())
              ),
              h.div.class("oa-console-kv-row").children(
                h.span.class("oa-console-muted-meta").children("Spend"),
                h.span
                  .class("oa-console-label")
                  .children(formatUsdCredits(options.lifetimeUsdMicros))
              ),
              options.savedUsdMicros !== undefined && options.savedUsdMicros > 0
                ? h.div.class("oa-console-kv-row").children(
                    h.span.class("oa-console-muted-meta").children("Saved vs list"),
                    h.span
                      .class("oa-console-label")
                      .children(formatUsdCredits(options.savedUsdMicros))
                  )
                : null
            )
          )
      )
    )
}
