import { Schema } from "effect"
import { Html } from "effect/ui/html"
import { BlogFigure, BlogPage, RingGlyph, RowList } from "@openagentsinc/ui"
import { LandingFooter, LandingHeader } from "@openagentsinc/ui/showcase"
import landerContent from "../content/lander.json" with { type: "json" }
import {
  psionicQwen4Post,
  renderBenchmarkChart,
  renderLayerSurgeryDiagram,
  renderLeaderboardTable
} from "./psionicQwen4Visuals.ts"
import {
  renderTassadarCoalesceBody,
  renderUnifiedArchitectureDiagram,
  tassadarCoalescePost
} from "./tassadarCoalescePost.ts"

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
const TASSADAR_COALESCE_SLUG = "frozen-exact-core-tassadar-zeratul-coalesce-3d"

const BLOG_INDEX_ENTRIES = [
  {
    slug: tassadarCoalescePost.slug,
    title: tassadarCoalescePost.title,
    date: tassadarCoalescePost.date
  },
  {
    slug: psionicQwen4Post.slug,
    title: psionicQwen4Post.title,
    date: psionicQwen4Post.date
  }
] as const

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

    if (slug.length === 0) {
      return BlogPage(h, {
        title: "Blog",
        backHref: "/",
        backLabel: ui.backLabel,
        header,
        footer,
        testId: "blog-index",
        children: [
          RowList(h, {
            label: "Blog posts",
            children: BLOG_INDEX_ENTRIES.map((entry) =>
              h.a
                .key(entry.slug)
                .class("oa-row")
                .attrs({
                  href: `/blog/${entry.slug}`,
                  "data-testid": `blog-index-${entry.slug}`,
                  style: "text-decoration: none"
                })
                .children(
                  RingGlyph(h, { state: "semantic", tone: "info", size: 10, decorative: true }),
                  h.span.children(entry.title),
                  h.time
                    .attrs({ style: "margin-left: auto; color: var(--oa-ink-muted); font-size: 13px; white-space: nowrap" })
                    .children(entry.date)
                )
            )
          })
        ]
      })
    }

    if (slug === TASSADAR_COALESCE_SLUG) {
      return BlogPage(h, {
        title: tassadarCoalescePost.title,
        lead: tassadarCoalescePost.lead,
        date: tassadarCoalescePost.date,
        backHref: "/blog",
        backLabel: tassadarCoalescePost.ui.backLabel,
        onShare: { _tag: "ShareClicked" as const },
        shareLabel: model.shared
          ? tassadarCoalescePost.ui.copiedLabel
          : tassadarCoalescePost.ui.shareLabel,
        shared: model.shared,
        header,
        footer,
        testId: "blog-tassadar-coalesce",
        hero: BlogFigure(h, {
          caption: tassadarCoalescePost.diagram.caption,
          testId: "blog-tassadar-coalesce-diagram",
          children: renderUnifiedArchitectureDiagram(h)
        }),
        children: renderTassadarCoalesceBody(h)
      })
    }

    if (slug !== PSIONIC_QWEN4_SLUG) {
      return BlogPage(h, {
        title: ui.notFoundTitle,
        backHref: "/blog",
        backLabel: "Blog",
        header,
        footer,
        testId: "blog-not-found",
        children: [
          h.p.children(
            ui.notFoundBody,
            " ",
            h.a
              .attrs({ href: `/blog/${TASSADAR_COALESCE_SLUG}` })
              .children(tassadarCoalescePost.title)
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
        renderLeaderboardTable(h, "blog-benchmarks-table"),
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
