import { Schema } from "effect"
import { Html } from "effect/ui/html"
import { BlogFigure, BlogPage } from "@openagentsinc/ui/docs"
import { LandingFooter, LandingHeader } from "@openagentsinc/ui/showcase"
import landerContent from "../content/lander.json" with { type: "json" }
import psionicQwen4Post from "../content/blog/introducing-psionic-qwen-4-abliterated.json" with { type: "json" }

export const BlogPostPageProps = Schema.Struct({
  slug: Schema.String
})
export type BlogPostPageProps = typeof BlogPostPageProps.Type

const BlogPostPageModel = Schema.Struct({
  shared: Schema.Boolean
})

const BlogPostPageMsg = Schema.TaggedUnion({
  ShareClicked: {}
})

const PSIONIC_QWEN4_SLUG = "introducing-psionic-qwen-4-abliterated"

const renderLayerSurgeryDiagram = <Msg>(h: Html.H<Msg>) => {
  const { diagram } = psionicQwen4Post
  const layers = Array.from({ length: 40 }, (_, index) => {
    const active = index >= 11 && index <= 24
    const qsa = index === 11 || index === 15 || index === 19 || index === 23
    const x = 10 + index * 14
    const y = qsa ? 12 : active ? 36 : 92
    const height = qsa ? 136 : active ? 112 : 56
    return { index, active, qsa, x, y, height }
  })

  return h.div.class("oa-blog-diagram").children(
    h.svg
      .attrs({
        viewBox: "0 0 572 156",
        role: "img",
        "aria-label": diagram.ariaLabel
      })
      .children(
        h.line.attrs({
          x1: "10",
          y1: "152",
          x2: "562",
          y2: "152",
          stroke: "var(--oa-hairline)",
          "stroke-width": "1"
        }),
        ...layers.map((layer) =>
          h.rect.key(String(layer.index)).attrs({
            x: String(layer.x),
            y: String(layer.y),
            width: "8",
            height: String(layer.height),
            rx: "2",
            fill: layer.qsa
              ? "var(--oa-ink-primary)"
              : layer.active
                ? "var(--oa-ink-body)"
                : "var(--oa-surface-3)"
          })
        )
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

const SERIES_RING_STROKES = [
  "var(--oa-sem-ok)",
  "var(--oa-ink-muted)",
  "var(--oa-ink-faint)"
] as const
const SERIES_BAR_FILLS = [
  "var(--oa-ink-primary)",
  "var(--oa-ink-muted)",
  "var(--oa-surface-3)"
] as const
const SERIES_TEXT_FILLS = [
  "var(--oa-ink-primary)",
  "var(--oa-ink-body)",
  "var(--oa-ink-muted)"
] as const
const LEGEND_X = [33, 286, 444] as const

const renderBenchmarkChart = <Msg>(h: Html.H<Msg>) => {
  const { benchmarkChart: chart } = psionicQwen4Post
  const trackX = 236
  const trackWidth = 280
  const valueRightX = 610
  const rowStep = 70
  const groupZero = chart.groups[0]
  const groupOne = chart.groups[1]
  if (!groupZero || !groupOne) {
    return null
  }
  const groupZeroStartY = 122
  const groupOneDividerY = groupZeroStartY + groupZero.metrics.length * rowStep + 10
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
            y: String(metricY + 16),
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
            y: String(metricY + 34),
            fill: "var(--oa-ink-muted)",
            "font-family": "var(--font-sans)",
            "font-size": "12",
            style: "font-variant-numeric: tabular-nums"
          })
          .children(metric.detail),
        ...metric.values.flatMap((val, sIdx) => {
          const barY = metricY + 4 + sIdx * 15
          const rawWidth = (val / metric.max) * trackWidth
          const barWidth = Math.max(2.5, Math.min(trackWidth, rawWidth))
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
              fill: SERIES_BAR_FILLS[sIdx] ?? "var(--oa-ink-muted)",
              stroke: sIdx === 2 ? "var(--oa-hairline-strong)" : undefined,
              "stroke-width": sIdx === 2 ? "0.75" : undefined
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
              y1: String(metricY + 57),
              x2: "610",
              y2: String(metricY + 57),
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
      ...renderGroupMetrics(groupZero.metrics, groupZeroStartY, "g0"),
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
      ...renderGroupMetrics(groupOne.metrics, groupOneStartY, "g1")
    )
}

const renderLeaderboardTable = <Msg>(h: Html.H<Msg>) => {
  const { leaderboardColumns, leaderboardRows, ui } = psionicQwen4Post
  return h.div
    .class("oa-blog-table-wrap")
    .attrs({ "data-testid": "blog-benchmarks-table" })
    .children(
      h.table
        .class("oa-blog-table")
        .attrs({ style: "font-size: 12.5px; line-height: 18px" })
        .children(
          h.caption.class("sr-only").children(ui.benchmarksCaption),
          h.thead.children(
            h.tr.children(
              ...leaderboardColumns.map((col, idx) =>
                h.th
                  .key(String(idx))
                  .attrs({
                    scope: "col",
                    "data-align": col.align === "right" ? "right" : "left",
                    style:
                      idx > 0
                        ? "padding-left: 7px; font-size: 12px; line-height: 16px; white-space: nowrap; vertical-align: bottom"
                        : "font-size: 12px; line-height: 16px; white-space: nowrap; vertical-align: bottom"
                  })
                  .children(col.label)
              )
            )
          ),
          h.tbody.children(
            ...leaderboardRows.map((row, rowIdx) =>
              h.tr.key(String(rowIdx)).children(
                h.td
                  .attrs({
                    "data-align": "left",
                    "data-highlight": row.highlight ? "true" : undefined,
                    style: "white-space: nowrap"
                  })
                  .children(row.rank),
                h.td
                  .attrs({
                    "data-align": "left",
                    "data-highlight": row.highlight ? "true" : undefined,
                    style: "padding-left: 7px; white-space: nowrap"
                  })
                  .children(
                    h.div(row.release),
                    h.div
                      .attrs({
                        style:
                          "color: var(--oa-ink-muted); font-size: 12px; font-weight: 400; line-height: 16px"
                      })
                      .children(row.releaseMeta)
                  ),
                ...row.cells.map((cell, cellIdx) => {
                  const sub = "sub" in cell && typeof cell.sub === "string" ? cell.sub : undefined
                  return h.td
                    .key(String(cellIdx))
                    .attrs({
                      "data-align": "right",
                      "data-highlight": row.highlight ? "true" : undefined,
                      style: "padding-left: 7px; white-space: nowrap"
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

export const BlogPostPage = Html.component({
  name: "BlogPostPage",
  props: BlogPostPageProps,
  model: BlogPostPageModel,
  message: BlogPostPageMsg
}).make({
  init: () => ({ shared: false }),
  update: {
    ShareClicked: ($) => {
      if (
        typeof window !== "undefined" &&
        typeof navigator !== "undefined" &&
        navigator.clipboard
      ) {
        void navigator.clipboard.writeText(window.location.href).catch(() => undefined)
      }
      return $.evolve({ shared: true })
    }
  },
  view: (h, model) => {
    const slug = h.props.slug
    const path = slug.length > 0 ? `/blog/${slug}` : "/blog"
    const post = psionicQwen4Post
    const { ui } = post

    const header = LandingHeader(h, {
      brandName: landerContent.brandName,
      navLinks: landerContent.navLinks,
      loginLabel: landerContent.loginLabel,
      loginHref: landerContent.loginHref,
      navAriaLabel: landerContent.navAriaLabel,
      currentPath: path
    })
    const footer = LandingFooter(h, {
      brandName: landerContent.brandName,
      footerMission: landerContent.footerMission,
      footerBottomNote: landerContent.footerBottomNote,
      footerColumns: landerContent.footerColumns,
      footerCopy: landerContent.footerCopy,
      footerLinks: landerContent.footerLinks,
      footerAriaLabel: landerContent.footerAriaLabel,
      currentPath: path
    })

    if (slug.length > 0 && slug !== PSIONIC_QWEN4_SLUG) {
      return BlogPage(h, {
        title: ui.notFoundTitle,
        backHref: "/",
        backLabel: ui.notFoundBack,
        header,
        footer,
        testId: "blog-not-found",
        children: [
          h.p.children(
            ui.notFoundBody,
            " ",
            h.a.attrs({ href: `/blog/${PSIONIC_QWEN4_SLUG}` }).children(ui.notFoundCta)
          )
        ]
      })
    }

    return BlogPage(h, {
      title: post.title,
      date: post.date,
      backHref: "/",
      backLabel: ui.backLabel,
      onShare: { _tag: "ShareClicked" as const },
      shareLabel: model.shared ? ui.copiedLabel : ui.shareLabel,
      shared: model.shared,
      header,
      footer,
      testId: "blog-psionic-qwen4",
      hero: BlogFigure(h, {
        testId: "blog-layer-diagram",
        children: renderLayerSurgeryDiagram(h)
      }),
      children: [
        h.p.children(
          post.leadIn.before,
          h.a.attrs({ href: post.leadIn.linkHref }).children(post.leadIn.linkText),
          post.leadIn.after
        ),
        h.p(post.secondParagraph),
        h.ul.children(
          ...post.bullets.map((item, idx) =>
            h.li.key(String(idx)).children(h.strong(`${item.lead} `), item.body)
          )
        ),
        h.h2(post.benchmarksHeading),
        h.p(post.benchmarksIntro),
        BlogFigure(h, {
          caption: post.benchmarkChart.caption,
          testId: "blog-benchmarks-chart",
          children: renderBenchmarkChart(h)
        }),
        h.h2(post.leaderboardHeading),
        h.p(post.leaderboardIntro),
        renderLeaderboardTable(h),
        h.p.children(
          post.methodology.before,
          h.a
            .attrs({
              href: post.methodology.reportLinkHref,
              target: "_blank",
              rel: "noopener noreferrer",
              "data-testid": "blog-link-benchmark-report"
            })
            .children(post.methodology.reportLinkText),
          post.methodology.middle,
          h.a
            .attrs({
              href: post.methodology.repoLinkHref,
              target: "_blank",
              rel: "noopener noreferrer",
              "data-testid": "blog-link-psionic-repo"
            })
            .children(post.methodology.repoLinkText),
          post.methodology.after
        ),
        h.p.children(
          post.closing.before,
          h.a
            .attrs({ href: post.closing.firstLinkHref, "data-testid": "blog-cta-chat" })
            .children(post.closing.firstLinkText),
          post.closing.middle,
          h.a
            .attrs({ href: post.closing.secondLinkHref, "data-testid": "blog-cta-api" })
            .children(post.closing.secondLinkText),
          post.closing.after
        )
      ]
    })
  }
})
