import type { Html } from "effect/ui/html"
import { Button } from "./Button.ts"

/**
 * Reusable Darklit v2 Usage Time Chart (`Tokens` / `Spend` / `Requests` across `24h` / `7d` / `30d` / `90d`).
 *
 * Pure luminance hierarchy on `#000000` / `--oa-surface-0` with `Inter Variable`
 * tabular numerals, focus-dimming on bucket selection, and an accessible
 * screen-reader list fallback.
 */

export type UsageChartPeriod = "24h" | "7d" | "30d" | "90d"
export type UsageChartMetric = "tokens" | "spend" | "requests"

export interface UsageTimeBucketPoint {
  readonly bucketStartMs: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedTokens: number
  readonly reasoningTokens: number
  readonly totalTokens: number
  readonly requests: number
  readonly usdMicros: number
}

export interface UsageTimeChartOptions<Msg> {
  readonly hourlySeries: ReadonlyArray<UsageTimeBucketPoint>
  readonly dailySeries: ReadonlyArray<UsageTimeBucketPoint>
  readonly period: UsageChartPeriod
  readonly metric: UsageChartMetric
  readonly timeZone?: string | undefined
  readonly selectedBucketMs?: number | null | undefined
  readonly onSelectPeriod?: ((period: UsageChartPeriod) => Msg) | undefined
  readonly onSelectMetric?: ((metric: UsageChartMetric) => Msg) | undefined
  readonly onSelectBucket?: ((bucketStartMs: number | null) => Msg) | undefined
  readonly testId?: string | undefined
}

const PERIOD_OPTIONS: ReadonlyArray<{
  readonly id: UsageChartPeriod
  readonly label: string
  readonly rangeLabel: string
  readonly unitLabel: string
}> = [
  { id: "24h", label: "24h", rangeLabel: "Last 24 hours", unitLabel: "hr" },
  { id: "7d", label: "7d", rangeLabel: "Last 7 days", unitLabel: "day" },
  { id: "30d", label: "30d", rangeLabel: "Last 30 days", unitLabel: "day" },
  { id: "90d", label: "90d", rangeLabel: "Last 90 days", unitLabel: "day" }
]

const METRIC_OPTIONS: ReadonlyArray<{
  readonly id: UsageChartMetric
  readonly label: string
}> = [
  { id: "tokens", label: "Tokens" },
  { id: "spend", label: "Spend" },
  { id: "requests", label: "Requests" }
]

const MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec"
] as const

const formatCompactCount = (count: number): string => {
  const safe = Number.isFinite(count) && count > 0 ? Math.round(count) : 0
  if (safe >= 1_000_000_000) return `${(safe / 1_000_000_000).toFixed(1)}B`
  if (safe >= 1_000_000) return `${(safe / 1_000_000).toFixed(1)}M`
  if (safe >= 10_000) return `${Math.round(safe / 1_000)}k`
  if (safe >= 1_000) return `${(safe / 1_000).toFixed(1)}k`
  return String(safe)
}

const formatCompactUsd = (micros: number): string => {
  const safe = Number.isFinite(micros) && micros > 0 ? micros : 0
  const dollars = safe / 1_000_000
  if (dollars > 0 && dollars < 0.01) return `$${dollars.toFixed(4)}`
  return `$${dollars.toFixed(2)}`
}

const resolveChartTimeZone = (raw: string | undefined): string => {
  const candidate = (raw ?? "").trim()
  if (candidate.length > 0 && candidate.toLowerCase() !== "auto") {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: candidate }).format(0)
      return candidate
    } catch {
      // fall through
    }
  }
  try {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone
    if (typeof local === "string" && local.trim().length > 0) return local
  } catch {
    // fall through
  }
  return "America/Chicago"
}

const formatBucketTick = (
  bucketStartMs: number,
  period: UsageChartPeriod,
  isLast: boolean,
  timeZone: string
): string => {
  const d = new Date(bucketStartMs)
  if (period === "24h") {
    if (isLast) return "Now"
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "numeric",
      hour12: true
    }).formatToParts(d)
    const hr = parts.find((p) => p.type === "hour")?.value ?? "0"
    const dp = (parts.find((p) => p.type === "dayPeriod")?.value ?? "").toLowerCase()
    return `${hr}${dp}`
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "short",
    day: "numeric"
  }).formatToParts(d)
  const mon = parts.find((p) => p.type === "month")?.value ?? MONTHS_SHORT[d.getUTCMonth()] ?? ""
  const day = parts.find((p) => p.type === "day")?.value ?? String(d.getUTCDate())
  return `${mon} ${day}`
}

const formatBucketLong = (
  bucketStartMs: number,
  period: UsageChartPeriod,
  timeZone: string
): string => {
  const d = new Date(bucketStartMs)
  if (period === "24h") {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short"
    }).format(d)
  }
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "short",
    day: "numeric",
    year: "numeric"
  }).format(d)
}

const bucketMetricValue = (b: UsageTimeBucketPoint, metric: UsageChartMetric): number => {
  if (metric === "spend") return b.usdMicros
  if (metric === "requests") return b.requests
  return b.totalTokens
}

const formatMetricValue = (value: number, metric: UsageChartMetric): string => {
  if (metric === "spend") return formatCompactUsd(value)
  if (metric === "requests") return formatCompactCount(value)
  return formatCompactCount(value)
}

const formatMetricWithUnit = (value: number, metric: UsageChartMetric): string => {
  if (metric === "spend") return formatCompactUsd(value)
  if (metric === "requests") {
    const safe = Math.max(0, Math.round(value))
    return `${safe.toLocaleString()} ${safe === 1 ? "request" : "requests"}`
  }
  return `${formatCompactCount(value)} tokens`
}

export const selectUsageSeriesForPeriod = (
  hourlySeries: ReadonlyArray<UsageTimeBucketPoint>,
  dailySeries: ReadonlyArray<UsageTimeBucketPoint>,
  period: UsageChartPeriod
): ReadonlyArray<UsageTimeBucketPoint> => {
  if (period === "24h") return hourlySeries.slice(-24)
  if (period === "7d") return dailySeries.slice(-7)
  if (period === "30d") return dailySeries.slice(-30)
  return dailySeries.slice(-90)
}

export const UsageTimeChart = <Msg>(h: Html.H<Msg>, options: UsageTimeChartOptions<Msg>) => {
  const { period, metric } = options
  const timeZone = resolveChartTimeZone(options.timeZone)
  const periodMeta = PERIOD_OPTIONS.find((p) => p.id === period) ?? PERIOD_OPTIONS[1]!
  const buckets = selectUsageSeriesForPeriod(options.hourlySeries, options.dailySeries, period)

  const values = buckets.map((b) => bucketMetricValue(b, metric))
  const totalValue = values.reduce((acc, v) => acc + v, 0)
  const totalInput = buckets.reduce((acc, b) => acc + b.inputTokens, 0)
  const totalOutput = buckets.reduce((acc, b) => acc + b.outputTokens, 0)
  const totalReasoning = buckets.reduce((acc, b) => acc + b.reasoningTokens, 0)
  const totalRequests = buckets.reduce((acc, b) => acc + b.requests, 0)
  const totalSpend = buckets.reduce((acc, b) => acc + b.usdMicros, 0)
  const maxValue = values.reduce((acc, v) => (v > acc ? v : acc), 0)
  const scaleMax = maxValue > 0 ? maxValue : 1

  const selectedBucket =
    options.selectedBucketMs !== null && options.selectedBucketMs !== undefined
      ? (buckets.find((b) => b.bucketStartMs === options.selectedBucketMs) ?? null)
      : null

  const activeHeadline =
    selectedBucket !== null
      ? formatMetricWithUnit(bucketMetricValue(selectedBucket, metric), metric)
      : formatMetricWithUnit(totalValue, metric)
  const activeSubLabel =
    selectedBucket !== null
      ? formatBucketLong(selectedBucket.bucketStartMs, period, timeZone)
      : periodMeta.rangeLabel

  const activeInput = selectedBucket !== null ? selectedBucket.inputTokens : totalInput
  const activeOutput = selectedBucket !== null ? selectedBucket.outputTokens : totalOutput
  const activeReasoning =
    selectedBucket !== null ? selectedBucket.reasoningTokens : totalReasoning
  const activeVisibleOutput = Math.max(0, activeOutput - activeReasoning)
  const activeRequests = selectedBucket !== null ? selectedBucket.requests : totalRequests
  const activeSpend = selectedBucket !== null ? selectedBucket.usdMicros : totalSpend

  // SVG layout (576 x 168)
  const svgW = 576
  const svgH = 168
  const padLeft = 6
  const padRight = 54
  const padTop = 14
  const padBottom = 26
  const plotW = svgW - padLeft - padRight
  const plotH = svgH - padTop - padBottom
  const baselineY = padTop + plotH
  const count = buckets.length
  const slotW = count > 0 ? plotW / count : plotW
  const barGap = count <= 7 ? 10 : count <= 24 ? 4 : count <= 30 ? 3 : 1.5
  const barW = Math.max(2, Math.min(36, slotW - barGap))

  // Compute evenly spaced x-axis tick indices so labels never collide.
  const tickIndices = new Set<number>()
  if (count > 0) {
    if (count <= 7) {
      for (let i = 0; i < count; i++) tickIndices.add(i)
    } else {
      const targetTicks = 5
      for (let t = 0; t < targetTicks; t++) {
        tickIndices.add(Math.round((t * (count - 1)) / (targetTicks - 1)))
      }
    }
  }

  const ariaSummary =
    maxValue > 0
      ? `${periodMeta.rangeLabel} ${metric} chart totaling ${activeHeadline} with peak ${formatMetricValue(maxValue, metric)} per ${periodMeta.unitLabel}`
      : `${periodMeta.rangeLabel} ${metric} chart with no recorded activity`

  return h.section
    .class("oa-usage-chart-card")
    .attrs({
      "aria-label": "Usage over time",
      "data-testid": options.testId ?? "usage-time-chart"
    })
    .children(
      h.div.class("oa-usage-chart-head").children(
        h.div
          .class("oa-usage-chart-segment")
          .attrs({ role: "group", "aria-label": "Chart metric" })
          .children(
            ...METRIC_OPTIONS.map((m) =>
              Button(h, {
                key: m.id,
                variant: "ghost",
                color: "secondary",
                size: "xs",
                className:
                  metric === m.id
                    ? "oa-usage-chart-seg-btn oa-usage-chart-seg-btn-active"
                    : "oa-usage-chart-seg-btn",
                attrs: {
                  "aria-pressed": metric === m.id ? "true" : "false",
                  "data-testid": `usage-chart-metric-${m.id}`
                },
                ...(options.onSelectMetric !== undefined
                  ? { onClick: options.onSelectMetric(m.id) }
                  : {}),
                children: m.label
              })
            )
          ),
        h.div
          .class("oa-usage-chart-segment")
          .attrs({ role: "group", "aria-label": "Time period" })
          .children(
            ...PERIOD_OPTIONS.map((p) =>
              Button(h, {
                key: p.id,
                variant: "ghost",
                color: "secondary",
                size: "xs",
                className:
                  period === p.id
                    ? "oa-usage-chart-seg-btn oa-usage-chart-seg-btn-active"
                    : "oa-usage-chart-seg-btn",
                attrs: {
                  "aria-pressed": period === p.id ? "true" : "false",
                  "data-testid": `usage-chart-period-${p.id}`
                },
                ...(options.onSelectPeriod !== undefined
                  ? { onClick: options.onSelectPeriod(p.id) }
                  : {}),
                children: p.label
              })
            )
          )
      ),

      h.div.class("oa-usage-chart-summary").children(
        h.div.class("oa-usage-chart-headline-group").children(
          h.span
            .class("oa-usage-chart-headline")
            .attrs({ "data-testid": "usage-chart-headline" })
            .children(activeHeadline),
          h.span
            .class("oa-usage-chart-range")
            .attrs({ "data-testid": "usage-chart-range" })
            .children(activeSubLabel)
        ),
        h.div.class("oa-usage-chart-meta").children(
          ...(metric === "tokens"
            ? [
                h.span.class("oa-usage-chart-meta-item").children(`${formatCompactCount(activeInput)} in`),
                h.span.class("oa-usage-chart-meta-item").children(`${formatCompactCount(activeVisibleOutput)} out`),
                activeReasoning > 0
                  ? h.span
                      .class("oa-usage-chart-meta-item")
                      .children(`${formatCompactCount(activeReasoning)} thinking`)
                  : null
              ]
            : metric === "spend"
              ? [
                  h.span.class("oa-usage-chart-meta-item").children(`${formatCompactCount(activeInput + activeOutput)} tokens`),
                  h.span.class("oa-usage-chart-meta-item").children(`${activeRequests.toLocaleString()} req`)
                ]
              : [
                  h.span.class("oa-usage-chart-meta-item").children(`${formatCompactCount(activeInput + activeOutput)} tokens`),
                  h.span.class("oa-usage-chart-meta-item").children(formatCompactUsd(activeSpend))
                ])
        )
      ),

      h.svg
        .class("oa-usage-chart-svg")
        .attrs({
          viewBox: `0 0 ${svgW} ${svgH}`,
          role: "img",
          "aria-label": ariaSummary,
          "data-testid": "usage-chart-svg"
        })
        .children(
          // Horizontal hairline gridlines (100%, 50%, 0%)
          h.line.attrs({
            x1: String(padLeft),
            y1: String(padTop),
            x2: String(padLeft + plotW),
            y2: String(padTop),
            stroke: "var(--oa-hairline-subtle)",
            "stroke-width": "1"
          }),
          h.line.attrs({
            x1: String(padLeft),
            y1: String(padTop + plotH / 2),
            x2: String(padLeft + plotW),
            y2: String(padTop + plotH / 2),
            stroke: "var(--oa-hairline-subtle)",
            "stroke-width": "1"
          }),
          h.line.attrs({
            x1: String(padLeft),
            y1: String(baselineY),
            x2: String(padLeft + plotW),
            y2: String(baselineY),
            stroke: "var(--oa-hairline)",
            "stroke-width": "1"
          }),

          // Right-aligned Y-axis labels
          h.svgText
            .class("oa-usage-chart-axis-text")
            .attrs({
              x: String(svgW - 4),
              y: String(padTop + 4),
              "text-anchor": "end"
            })
            .children(maxValue > 0 ? formatMetricValue(maxValue, metric) : "0"),
          h.svgText
            .class("oa-usage-chart-axis-text")
            .attrs({
              x: String(svgW - 4),
              y: String(padTop + plotH / 2 + 4),
              "text-anchor": "end"
            })
            .children(maxValue > 0 ? formatMetricValue(Math.round(maxValue / 2), metric) : ""),
          h.svgText
            .class("oa-usage-chart-axis-text")
            .attrs({
              x: String(svgW - 4),
              y: String(baselineY + 4),
              "text-anchor": "end"
            })
            .children("0"),

          // Data bars
          ...buckets.map((bucket, idx) => {
            const val = bucketMetricValue(bucket, metric)
            const slotX = padLeft + idx * slotW
            const barX = slotX + (slotW - barW) / 2
            const totalBarH = val > 0 ? Math.max(2, (val / scaleMax) * plotH) : 0
            const barY = baselineY - totalBarH
            const isSelected = selectedBucket?.bucketStartMs === bucket.bucketStartMs
            const isDimmed = selectedBucket !== null && !isSelected
            const barOpacity = isDimmed ? "0.3" : "1"
            const nextSelection = isSelected ? null : bucket.bucketStartMs

            const outH =
              metric === "tokens" && val > 0 && bucket.outputTokens > 0
                ? Math.min(totalBarH, Math.max(1.5, (bucket.outputTokens / val) * totalBarH))
                : 0
            const inH = metric === "tokens" ? Math.max(0, totalBarH - outH) : 0

            const barGroup = h.g
              .key(String(bucket.bucketStartMs))
              .class(
                options.onSelectBucket !== undefined
                  ? "oa-usage-chart-bar-group oa-usage-chart-bar-clickable"
                  : "oa-usage-chart-bar-group"
              )
              .attrs({
                "data-testid": `usage-chart-bar-${idx}`,
                "data-selected": isSelected ? "true" : undefined
              })

            const boundGroup =
              options.onSelectBucket !== undefined
                ? barGroup.on("click", options.onSelectBucket(nextSelection))
                : barGroup

            return boundGroup.children(
              // Full-column invisible hit target
              h.rect.attrs({
                x: slotX.toFixed(1),
                y: String(padTop),
                width: slotW.toFixed(1),
                height: String(plotH),
                fill: "transparent"
              }),
              // Selected column hairline highlight
              isSelected
                ? h.rect.attrs({
                    x: (barX - 2).toFixed(1),
                    y: String(padTop),
                    width: (barW + 4).toFixed(1),
                    height: String(plotH),
                    rx: "2",
                    fill: "var(--oa-surface-2)",
                    opacity: "0.6"
                  })
                : null,
              // Subtle empty-bucket baseline tick so gaps are readable
              totalBarH === 0
                ? h.rect.attrs({
                    x: barX.toFixed(1),
                    y: (baselineY - 1).toFixed(1),
                    width: barW.toFixed(1),
                    height: "1",
                    fill: "var(--oa-ink-faint)",
                    opacity: isDimmed ? "0.2" : "0.5"
                  })
                : null,
              totalBarH > 0 && metric === "tokens" && inH > 0
                ? h.rect.attrs({
                    x: barX.toFixed(1),
                    y: (baselineY - inH).toFixed(1),
                    width: barW.toFixed(1),
                    height: inH.toFixed(1),
                    rx: outH > 0 ? "0" : "2",
                    fill: isSelected ? "var(--oa-ink-body)" : "var(--oa-ink-muted)",
                    opacity: barOpacity
                  })
                : null,
              totalBarH > 0 && metric === "tokens" && outH > 0
                ? h.rect.attrs({
                    x: barX.toFixed(1),
                    y: barY.toFixed(1),
                    width: barW.toFixed(1),
                    height: outH.toFixed(1),
                    rx: "2",
                    fill: "var(--oa-ink-primary)",
                    opacity: barOpacity
                  })
                : null,
              totalBarH > 0 && metric !== "tokens"
                ? h.rect.attrs({
                    x: barX.toFixed(1),
                    y: barY.toFixed(1),
                    width: barW.toFixed(1),
                    height: totalBarH.toFixed(1),
                    rx: "2",
                    fill: "var(--oa-ink-primary)",
                    opacity: barOpacity
                  })
                : null,
              // X-axis tick label
              tickIndices.has(idx)
                ? h.svgText
                    .class("oa-usage-chart-axis-text")
                    .attrs({
                      x: (
                        count <= 7
                          ? slotX + slotW / 2
                          : idx === 0
                            ? padLeft
                            : idx === count - 1
                              ? padLeft + plotW
                              : slotX + slotW / 2
                      ).toFixed(1),
                      y: String(svgH - 6),
                      "text-anchor":
                        count <= 7
                          ? "middle"
                          : idx === 0
                            ? "start"
                            : idx === count - 1
                              ? "end"
                              : "middle"
                    })
                    .children(
                      formatBucketTick(bucket.bucketStartMs, period, idx === count - 1, timeZone)
                    )
                : null
            )
          })
        ),

      // Accessible screen-reader data table fallback
      h.ul.class("sr-only").attrs({ "aria-label": "Usage chart data points" }).children(
        ...buckets
          .filter((b) => bucketMetricValue(b, metric) > 0)
          .map((b) =>
            h.li
              .key(String(b.bucketStartMs))
              .children(
                `${formatBucketLong(b.bucketStartMs, period, timeZone)}: ${formatMetricWithUnit(bucketMetricValue(b, metric), metric)}`
              )
          )
      )
    )
}
