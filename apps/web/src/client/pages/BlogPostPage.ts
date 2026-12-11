import { Html } from "effect/ui/html"
import { Schema } from "effect"
import { Alert, CodeBlock, Row, RowList } from "@openagentsinc/ui"
import { BlogFigure, BlogPage, BlogTable } from "@openagentsinc/ui/docs"
import { SiteFooter, SiteHeader } from "../components/SiteChrome.ts"
import psionicQwen4Post from "../content/blog/introducing-psionic-qwen-4-abliterated.json" with { type: "json" }

export const BlogPostPageProps = Schema.Struct({
  slug: Schema.String
})
export type BlogPostPageProps = typeof BlogPostPageProps.Type

const PSIONIC_QWEN4_SLUG = "introducing-psionic-qwen-4-abliterated"

const renderLayerSurgeryDiagram = <Msg>(h: Html.H<Msg>) => {
  const { diagram } = psionicQwen4Post
  const layers = Array.from({ length: 40 }, (_, index) => {
    const active = index >= 11 && index <= 24
    const qsa = index === 11 || index === 15 || index === 19 || index === 23
    const x = 16 + index * 17
    const y = qsa ? 14 : active ? 28 : 48
    const height = qsa ? 96 : active ? 82 : 62
    return { index, active, qsa, x, y, height }
  })

  return h.div.class("flex flex-col gap-3 p-5").children(
    h.div.class("flex flex-wrap items-center justify-between gap-2 text-xs").children(
      h.span.class("text-tertiary").children(diagram.left),
      h.span.class("font-medium text-primary").children(diagram.center),
      h.span.class("text-tertiary").children(diagram.right)
    ),
    h.svg
      .attrs({
        viewBox: "0 0 704 124",
        role: "img",
        "aria-label": diagram.ariaLabel
      })
      .children(
        h.line.attrs({
          x1: "16",
          y1: "116",
          x2: "688",
          y2: "116",
          stroke: "var(--oa-hairline)",
          "stroke-width": "1"
        }),
        ...layers.map((layer) =>
          h.rect.key(String(layer.index)).attrs({
            x: String(layer.x),
            y: String(layer.y),
            width: "11",
            height: String(layer.height),
            rx: "2",
            fill: layer.qsa
              ? "var(--oa-ink-primary)"
              : layer.active
                ? "var(--oa-ink-body)"
                : "var(--oa-surface-3)",
            stroke: layer.active ? "var(--oa-hairline-strong)" : "var(--oa-hairline)",
            "stroke-width": "1"
          })
        )
      ),
    h.div.class("flex flex-wrap items-center justify-between gap-2 text-xs text-tertiary").children(
      h.span(diagram.footLeft),
      h.span(diagram.footRight)
    )
  )
}

export const BlogPostPage = Html.component({
  name: "BlogPostPage",
  props: BlogPostPageProps,
  model: Schema.Struct({}),
  message: Schema.Never
}).make({
  init: () => ({}),
  update: {},
  view: (h) => {
    const slug = h.props.slug
    const path = slug.length > 0 ? `/blog/${slug}` : "/blog"
    const post = psionicQwen4Post
    const { ui } = post

    if (slug.length > 0 && slug !== PSIONIC_QWEN4_SLUG) {
      return BlogPage(h, {
        title: ui.notFoundTitle,
        lead: ui.notFoundLead,
        category: ui.notFoundCategory,
        backHref: `/blog/${PSIONIC_QWEN4_SLUG}`,
        backLabel: ui.notFoundBack,
        header: SiteHeader(h, path),
        footer: SiteFooter(h, path),
        testId: "blog-not-found",
        children: [
          h.div.class("oa-blog-actions").children(
            h.a
              .class("oa-blog-link-btn")
              .attrs({
                href: `/blog/${PSIONIC_QWEN4_SLUG}`,
                "data-primary": "true"
              })
              .children(ui.notFoundCta)
          )
        ]
      })
    }

    return BlogPage(h, {
      title: post.title,
      lead: post.lead,
      category: post.category,
      ring: { state: "semantic", tone: "ok", label: ui.liveLabel },
      date: post.date,
      author: post.author,
      readingTime: post.readingTime,
      backHref: "/",
      backLabel: ui.backLabel,
      header: SiteHeader(h, path),
      footer: SiteFooter(h, path),
      testId: "blog-psionic-qwen4",
      hero: BlogFigure(h, {
        caption: post.heroCaption,
        testId: "blog-layer-diagram",
        children: renderLayerSurgeryDiagram(h)
      }),
      children: [
        ...post.introParagraphs.map((para, idx) => h.p.key(`intro-${idx}`).children(para)),

        RowList(h, {
          label: ui.specsLabel,
          testId: "blog-model-specs",
          children: post.specs.map((spec) =>
            Row(h, {
              key: spec.key,
              ...(spec.tone === "ok"
                ? { ring: { state: "semantic", tone: "ok", label: ui.liveLabel } }
                : {}),
              pair: { primary: spec.label, muted: spec.value },
              size: "settings"
            })
          )
        }),

        h.h2(post.surgeryHeading),
        ...post.surgeryParagraphs.map((para, idx) => h.p.key(`surgery-${idx}`).children(para)),

        h.h2(post.benchmarksHeading),
        h.p(post.benchmarksIntro),
        BlogTable(h, {
          caption: ui.benchmarksCaption,
          testId: "blog-benchmarks-table",
          columns: post.benchmarkColumns.map((col) => ({
            label: col.label,
            align: col.align === "right" ? "right" : "left",
            highlight: col.highlight === true
          })),
          rows: post.benchmarkRows
        }),
        h.p.class("oa-blog-figure-caption").children(post.benchmarksNote),

        h.h2(post.infraHeading),
        ...post.infraParagraphs.map((para, idx) => h.p.key(`infra-${idx}`).children(para)),
        RowList(h, {
          label: ui.throughputLabel,
          testId: "blog-throughput-rows",
          children: post.throughputRows.map((row) =>
            Row(h, {
              key: row.key,
              pair: { primary: row.label, muted: row.value },
              size: "settings"
            })
          )
        }),
        Alert(h, {
          color: "info",
          title: post.teeAlert,
          attrs: { "data-testid": "blog-tee-alert" }
        }),

        h.h2(post.quickstartHeading),
        h.p(post.quickstartParagraph),
        CodeBlock(h, {
          code: post.curlSnippet,
          language: "bash",
          keyPrefix: "blog-psionic-qwen4-curl",
          testId: "blog-curl-snippet"
        }),

        h.div.class("oa-blog-actions").children(
          h.a
            .class("oa-blog-link-btn")
            .attrs({
              href: "/chat",
              "data-primary": "true",
              "data-testid": "blog-cta-chat"
            })
            .children(ui.ctaPrimary),
          h.a
            .class("oa-blog-link-btn")
            .attrs({
              href: "/library/screens/api-platform",
              "data-testid": "blog-cta-api"
            })
            .children(ui.ctaSecondary)
        )
      ]
    })
  }
})
