import { Html } from "effect/ui/html"
import zealotGateCard from "../content/zealotGateCard.json" with { type: "json" }

export { zealotGateCard }

const READOUT_HEADS = [
  { key: "gate", label: "Gate (7)", y: 24 },
  { key: "policy", label: "13 Policy (<|cand|>)", y: 54 },
  { key: "watchdog", label: "Watchdog (4)", y: 84 },
  { key: "redact", label: "Redact (7-BIO)", y: 114 }
] as const

export const renderZealotArchitectureDiagram = <Msg>(h: Html.H<Msg>) => {
  const { diagram } = zealotGateCard
  const layers = Array.from({ length: 16 }, (_, index) => {
    const globalQsa = index % 4 === 3
    const x = 16 + index * 22
    const y = globalQsa ? 18 : 62
    const height = globalQsa ? 128 : 84
    const code = `L${String(index).padStart(2, "0")}`
    return { index, globalQsa, x, y, height, code }
  })

  return h.div.class("oa-blog-diagram").children(
    h.svg
      .attrs({
        viewBox: "0 0 572 170",
        role: "img",
        "aria-label": diagram.ariaLabel
      })
      .children(
        h.line.attrs({
          x1: "12",
          y1: "146",
          x2: "372",
          y2: "146",
          stroke: "var(--oa-hairline)",
          "stroke-width": "1"
        }),
        ...layers.flatMap((layer) => [
          h.rect.key(`bar-${layer.index}`).attrs({
            x: String(layer.x),
            y: String(layer.y),
            width: "14",
            height: String(layer.height),
            rx: "2",
            fill: layer.globalQsa ? "var(--oa-ink-primary)" : "var(--oa-ink-body)"
          }),
          layer.globalQsa
            ? h.svgText
                .key(`lbl-${layer.index}`)
                .attrs({
                  x: String(layer.x + 7),
                  y: "162",
                  "text-anchor": "middle",
                  fill: "var(--oa-ink-primary)",
                  "font-family": "var(--font-sans)",
                  "font-size": "12",
                  "font-weight": "500",
                  style: "font-variant-numeric: tabular-nums"
                })
                .children(layer.code)
            : null
        ]),
        h.line.attrs({
          x1: "372",
          y1: "82",
          x2: "400",
          y2: "82",
          stroke: "var(--oa-hairline-strong)",
          "stroke-width": "1"
        }),
        ...READOUT_HEADS.flatMap((head) => [
          h.rect.key(`head-box-${head.key}`).attrs({
            x: "400",
            y: String(head.y),
            width: "160",
            height: "24",
            rx: "4",
            fill: "var(--oa-surface-1)",
            stroke: "var(--oa-hairline)",
            "stroke-width": "1"
          }),
          h.circle.key(`head-ring-${head.key}`).attrs({
            cx: "412",
            cy: String(head.y + 12),
            r: "3.5",
            fill: "none",
            stroke: "var(--oa-sem-ok)",
            "stroke-width": "1.5"
          }),
          h.svgText
            .key(`head-txt-${head.key}`)
            .attrs({
              x: "422",
              y: String(head.y + 16),
              fill: "var(--oa-ink-primary)",
              "font-family": "var(--font-sans)",
              "font-size": "12",
              "font-weight": "500"
            })
            .children(head.label)
        ])
      ),
    h.div
      .class("oa-blog-diagram-legend")
      .children(
        h.span(diagram.left),
        h.span.class("oa-blog-diagram-legend-active").children(diagram.center),
        h.span(diagram.right)
      )
  )
}

const SERIES_RING_STROKES = ["var(--oa-sem-ok)", "var(--oa-ink-muted)"] as const
const SERIES_BAR_FILLS = ["var(--oa-ink-primary)", "var(--oa-surface-3)"] as const
const SERIES_TEXT_FILLS = ["var(--oa-ink-primary)", "var(--oa-ink-muted)"] as const
const LEGEND_X = [33, 276] as const

export const renderZealotBenchmarkChart = <Msg>(h: Html.H<Msg>) => {
  const { benchmarkChart: chart } = zealotGateCard
  const trackX = 236
  const trackWidth = 276
  const valueRightX = 610
  const rowStep = 58
  const groupZero = chart.groups[0]
  const groupOne = chart.groups[1]
  if (!groupZero || !groupOne) {
    return null
  }
  const groupZeroStartY = 122
  const groupOneDividerY = groupZeroStartY + groupZero.metrics.length * rowStep + 8
  const groupOneHeaderY = groupOneDividerY + 26
  const groupOneStartY = groupOneHeaderY + 18
  const svgHeight = groupOneStartY + groupOne.metrics.length * rowStep + 14

  const renderGroupMetrics = (
    metrics: ReadonlyArray<{
      readonly label: string
      readonly detail: string
      readonly max: number
      readonly values: ReadonlyArray<number>
      readonly formatted: ReadonlyArray<string>
    }>,
    startY: number,
    groupKey: string
  ) =>
    metrics.flatMap((metric, mIdx) => {
      const metricY = startY + mIdx * rowStep
      const isLast = mIdx === metrics.length - 1
      return [
        h.svgText
          .key(`${groupKey}-label-${mIdx}`)
          .attrs({
            x: "28",
            y: String(metricY + 15),
            fill: "var(--oa-ink-primary)",
            "font-family": "var(--font-sans)",
            "font-size": "13",
            "font-weight": "500"
          })
          .children(metric.label),
        h.svgText
          .key(`${groupKey}-detail-${mIdx}`)
          .attrs({
            x: "28",
            y: String(metricY + 32),
            fill: "var(--oa-ink-muted)",
            "font-family": "var(--font-sans)",
            "font-size": "12",
            style: "font-variant-numeric: tabular-nums"
          })
          .children(metric.detail),
        ...metric.values.flatMap((val, sIdx) => {
          const barY = metricY + 5 + sIdx * 16
          const rawWidth = (val / metric.max) * trackWidth
          const barWidth = Math.max(3, Math.min(trackWidth, rawWidth))
          return [
            h.rect.key(`${groupKey}-track-${mIdx}-${sIdx}`).attrs({
              x: String(trackX),
              y: String(barY),
              width: String(trackWidth),
              height: "10",
              rx: "2",
              fill: "var(--oa-surface-1)"
            }),
            h.rect.key(`${groupKey}-bar-${mIdx}-${sIdx}`).attrs({
              x: String(trackX),
              y: String(barY),
              width: barWidth.toFixed(1),
              height: "10",
              rx: "2",
              fill: SERIES_BAR_FILLS[sIdx] ?? "var(--oa-surface-3)",
              stroke: sIdx === 1 ? "var(--oa-hairline-strong)" : undefined,
              "stroke-width": sIdx === 1 ? "0.75" : undefined
            }),
            h.svgText
              .key(`${groupKey}-val-${mIdx}-${sIdx}`)
              .attrs({
                x: String(valueRightX),
                y: String(barY + 9),
                "text-anchor": "end",
                fill: SERIES_TEXT_FILLS[sIdx] ?? "var(--oa-ink-muted)",
                "font-family": "var(--font-sans)",
                "font-size": "12",
                "font-weight": sIdx === 0 ? "500" : "400",
                style: "font-variant-numeric: tabular-nums"
              })
              .children(metric.formatted[sIdx] ?? "")
          ]
        }),
        !isLast
          ? h.line.key(`${groupKey}-sep-${mIdx}`).attrs({
              x1: "28",
              y1: String(metricY + 46),
              x2: "610",
              y2: String(metricY + 46),
              stroke: "var(--oa-hairline-subtle)",
              "stroke-width": "1"
            })
          : null
      ]
    })

  return h.svg
    .attrs({
      viewBox: `0 0 638 ${svgHeight}`,
      role: "img",
      "aria-label": chart.ariaLabel
    })
    .children(
      h.rect.attrs({
        x: "0",
        y: "0",
        width: "638",
        height: String(svgHeight),
        fill: "var(--oa-void)"
      }),
      h.svgText
        .attrs({
          x: "28",
          y: "34",
          fill: "var(--oa-ink-primary)",
          "font-family": "var(--font-sans)",
          "font-size": "14",
          "font-weight": "500"
        })
        .children(chart.title),
      ...chart.series.flatMap((item, idx) => {
        const cx = LEGEND_X[idx] ?? 33
        return [
          h.circle.key(`legend-ring-${idx}`).attrs({
            cx: String(cx),
            cy: "56",
            r: "4.5",
            fill: "none",
            stroke: SERIES_RING_STROKES[idx] ?? "var(--oa-ink-muted)",
            "stroke-width": "1.5"
          }),
          h.svgText
            .key(`legend-label-${idx}`)
            .attrs({
              x: String(cx + 10),
              y: "60",
              fill: SERIES_TEXT_FILLS[idx] ?? "var(--oa-ink-muted)",
              "font-family": "var(--font-sans)",
              "font-size": "12",
              "font-weight": idx === 0 ? "500" : "400"
            })
            .children(item.label)
        ]
      }),
      h.line.attrs({
        x1: "28",
        y1: "78",
        x2: "610",
        y2: "78",
        stroke: "var(--oa-hairline)",
        "stroke-width": "1"
      }),
      h.svgText
        .attrs({
          x: "28",
          y: "104",
          fill: "var(--oa-ink-muted)",
          "font-family": "var(--font-sans)",
          "font-size": "12",
          "font-weight": "500"
        })
        .children(groupZero.heading),
      h.svgText
        .attrs({
          x: String(valueRightX),
          y: "104",
          "text-anchor": "end",
          fill: "var(--oa-ink-muted)",
          "font-family": "var(--font-sans)",
          "font-size": "12",
          style: "font-variant-numeric: tabular-nums"
        })
        .children(groupZero.hint),
      ...renderGroupMetrics(groupZero.metrics, groupZeroStartY, "zg0"),
      h.line.attrs({
        x1: "28",
        y1: String(groupOneDividerY),
        x2: "610",
        y2: String(groupOneDividerY),
        stroke: "var(--oa-hairline)",
        "stroke-width": "1"
      }),
      h.svgText
        .attrs({
          x: "28",
          y: String(groupOneHeaderY),
          fill: "var(--oa-ink-muted)",
          "font-family": "var(--font-sans)",
          "font-size": "12",
          "font-weight": "500"
        })
        .children(groupOne.heading),
      h.svgText
        .attrs({
          x: String(valueRightX),
          y: String(groupOneHeaderY),
          "text-anchor": "end",
          fill: "var(--oa-ink-muted)",
          "font-family": "var(--font-sans)",
          "font-size": "12"
        })
        .children(groupOne.hint),
      ...renderGroupMetrics(groupOne.metrics, groupOneStartY, "zg1")
    )
}

export const renderZealotRungTable = <Msg>(
  h: Html.H<Msg>,
  testId: string = "zealot-rungs-table"
) => {
  const { rungsCaption, rungsColumns, rungsRows } = zealotGateCard
  return h.div
    .class("oa-blog-table-wrap")
    .attrs({ "data-testid": testId })
    .children(
      h.table
        .class("oa-blog-table")
        .attrs({ style: "font-size: 12.5px; line-height: 18px" })
        .children(
          h.caption.class("sr-only").children(rungsCaption),
          h.thead.children(
            h.tr.children(
              ...rungsColumns.map((col, idx) =>
                h.th
                  .key(String(idx))
                  .attrs({
                    scope: "col",
                    "data-align": "align" in col && col.align === "right" ? "right" : "left",
                    style:
                      idx > 0
                        ? "padding-left: 8px; font-size: 12px; line-height: 16px; white-space: nowrap; vertical-align: bottom"
                        : "font-size: 12px; line-height: 16px; white-space: nowrap; vertical-align: bottom"
                  })
                  .children(col.label)
              )
            )
          ),
          h.tbody.children(
            ...rungsRows.map((row, rowIdx) =>
              h.tr.key(String(rowIdx)).children(
                h.td
                  .attrs({
                    "data-align": "left",
                    "data-highlight": row.highlight ? "true" : undefined,
                    style: "white-space: nowrap"
                  })
                  .children(row.rung),
                h.td
                  .attrs({
                    "data-align": "left",
                    "data-highlight": row.highlight ? "true" : undefined,
                    style: "padding-left: 8px; white-space: nowrap"
                  })
                  .children(
                    h.div(row.suite),
                    h.div
                      .attrs({
                        style:
                          "color: var(--oa-ink-muted); font-size: 12px; font-weight: 400; line-height: 16px"
                      })
                      .children(row.suiteMeta)
                  ),
                ...row.cells.map((cell, cellIdx) => {
                  const sub = "sub" in cell && typeof cell.sub === "string" ? cell.sub : undefined
                  return h.td
                    .key(String(cellIdx))
                    .attrs({
                      "data-align": "right",
                      "data-highlight": row.highlight ? "true" : undefined,
                      style: "padding-left: 8px; white-space: nowrap"
                    })
                    .children(
                      h.div(cell.primary),
                      sub !== undefined
                        ? h.div
                            .attrs({
                              style:
                                "color: var(--oa-ink-muted); font-size: 12px; font-weight: 400; line-height: 16px"
                            })
                            .children(sub)
                        : null
                    )
                })
              )
            )
          )
        )
    )
}

const shortCartridgeSha = (sha: string): string =>
  sha.length > 20 ? `${sha.slice(0, 12)}...${sha.slice(-6)}` : sha

export const renderZealotCartridgesTable = <Msg>(
  h: Html.H<Msg>,
  testId: string = "zealot-cartridges-table"
) => {
  const { cartridgesCaption, cartridgesColumns, cartridgesRows } = zealotGateCard
  return h.div
    .class("oa-blog-table-wrap")
    .attrs({ "data-testid": testId })
    .children(
      h.table
        .class("oa-blog-table")
        .attrs({ style: "font-size: 12.5px; line-height: 18px" })
        .children(
          h.caption.class("sr-only").children(cartridgesCaption),
          h.thead.children(
            h.tr.children(
              ...cartridgesColumns.map((col, idx) =>
                h.th
                  .key(String(idx))
                  .attrs({
                    scope: "col",
                    "data-align": "align" in col && col.align === "right" ? "right" : "left",
                    style:
                      idx > 0
                        ? "padding-left: 10px; font-size: 12px; line-height: 16px; white-space: nowrap; vertical-align: bottom"
                        : "font-size: 12px; line-height: 16px; white-space: nowrap; vertical-align: bottom"
                  })
                  .children(col.label)
              )
            )
          ),
          h.tbody.children(
            ...cartridgesRows.map((row, rowIdx) =>
              h.tr.key(row.id).attrs({ "data-cartridge-row": String(rowIdx) }).children(
                h.td
                  .attrs({
                    "data-align": "left",
                    style: "white-space: nowrap; vertical-align: top"
                  })
                  .children(
                    h.div.children(h.code.class("oa-models-code-pill").children(row.id)),
                    h.div
                      .attrs({
                        title: `sha256: ${row.sha256}`,
                        "data-sha256": row.sha256,
                        style:
                          "color: var(--oa-ink-muted); font-size: 12px; font-weight: 400; line-height: 16px; margin-top: 2px"
                      })
                      .children(`sha256: ${shortCartridgeSha(row.sha256)}`)
                  ),
                h.td
                  .attrs({
                    "data-align": "left",
                    style: "padding-left: 10px; vertical-align: top"
                  })
                  .children(
                    h.div(row.role),
                    h.div
                      .attrs({
                        style:
                          "color: var(--oa-ink-muted); font-size: 12px; font-weight: 400; line-height: 16px"
                      })
                      .children(row.roleMeta)
                  ),
                h.td
                  .attrs({
                    "data-align": "left",
                    style: "padding-left: 10px; vertical-align: top"
                  })
                  .children(
                    h.div(row.result),
                    h.div
                      .attrs({
                        style:
                          "color: var(--oa-ink-muted); font-size: 12px; font-weight: 400; line-height: 16px"
                      })
                      .children(row.resultMeta)
                  ),
                h.td
                  .attrs({
                    "data-align": "right",
                    "data-highlight": rowIdx < 4 ? "true" : undefined,
                    style: "padding-left: 10px; white-space: nowrap; vertical-align: top"
                  })
                  .children(
                    h.div(row.stacked),
                    h.div
                      .attrs({
                        style:
                          "color: var(--oa-ink-muted); font-size: 12px; font-weight: 400; line-height: 16px"
                      })
                      .children(row.stackedMeta)
                  ),
                h.td
                  .attrs({
                    "data-align": "right",
                    style: "padding-left: 10px; white-space: nowrap; vertical-align: top"
                  })
                  .children(
                    h.div(row.nullResidual),
                    h.div
                      .attrs({
                        style:
                          "color: var(--oa-ink-muted); font-size: 12px; font-weight: 400; line-height: 16px"
                      })
                      .children("~1.9 MB")
                  )
              )
            )
          )
        )
    )
}
