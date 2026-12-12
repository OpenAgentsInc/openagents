import { Schema } from "effect"
import { Html } from "effect/ui/html"
import { BlogFigure, BlogPage, BlogTable } from "@openagentsinc/ui/docs"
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
    h.div.class("oa-blog-diagram-legend").children(
      h.span(diagram.left),
      h.span.class("oa-blog-diagram-legend-active").children(diagram.center),
      h.span(diagram.right)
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
      if (typeof window !== "undefined" && typeof navigator !== "undefined" && navigator.clipboard) {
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
        backHref: `/blog/${PSIONIC_QWEN4_SLUG}`,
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
            h.li
              .key(String(idx))
              .children(h.strong(`${item.lead} `), item.body)
          )
        ),
        h.h2(post.benchmarksHeading),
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
        h.p.children(
          post.closing.before,
          h.a.attrs({ href: post.closing.firstLinkHref, "data-testid": "blog-cta-chat" }).children(
            post.closing.firstLinkText
          ),
          post.closing.middle,
          h.a.attrs({ href: post.closing.secondLinkHref, "data-testid": "blog-cta-api" }).children(
            post.closing.secondLinkText
          ),
          post.closing.after
        )
      ]
    })
  }
})
