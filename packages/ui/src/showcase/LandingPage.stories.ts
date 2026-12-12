import { Icon } from "../Icon.ts"
import { InlinePair } from "../InlinePair.ts"
import { OpenAgentsMark, strokeForPx } from "../icons/index.ts"
import { control, defineStories } from "../library/story.ts"

const NAV_LINKS = [
  { label: "Models", href: "/blog/introducing-psionic-qwen-4-abliterated" },
  { label: "Platform", href: "/library/screens/api-platform" },
  { label: "Docs", href: "/docs" },
  { label: "Pricing", href: "/pricing" },
  { label: "GitHub", href: "https://github.com/OpenAgentsInc/openagents" }
] as const

const STATEMENTS = [
  { primary: "Models", muted: "Psionic Qwen 4, surgical alignment, 1M context" },
  { primary: "Runtime", muted: "zero-Python CUDA, Metal 4, and Cloud TPU" },
  { primary: "Confidential Cloud", muted: "Intel TDX and NVIDIA H100 CC with VRAM zeroing" },
  { primary: "Every device", muted: "desktop, web, mobile, and OpenAI-compatible API" },
  { primary: "Open source", muted: "Apache-2.0 weights and runtimes on GitHub" }
] as const

const FOOTER_LINKS = [
  { label: "About", href: "/about" },
  { label: "Privacy", href: "/privacy" },
  { label: "Terms", href: "/terms" }
] as const

const SPLINE_ROW = 44
const SPLINE_WIDTH = 168

const statementSplinePath = (index: number, count: number): string => {
  const mid = (count * SPLINE_ROW) / 2
  const y = index * SPLINE_ROW + SPLINE_ROW / 2
  const bend = SPLINE_WIDTH / 2
  return `M0 ${mid}C${bend} ${mid} ${bend} ${y} ${SPLINE_WIDTH} ${y}`
}

export default defineStories({
  group: "Screens",
  title: "LandingPage",
  status: "draft",
  tokens: ["--oa-void", "--oa-surface-0", "--oa-surface-1", "--oa-ink-primary", "--oa-ink-body", "--oa-ink-muted"],
  layout: "fill",
  args: {
    headline: control.text("Open frontier intelligence"),
    subhead: control.text(
      "OpenAgents builds open-weight models, zero-Python inference runtimes, and autonomous coding systems you can run anywhere."
    ),
    showAnnouncement: control.boolean(true),
    showSpline: control.boolean(true)
  },
  render: (h, args, ctx) => {
    const splineHeight = STATEMENTS.length * SPLINE_ROW
    return h.div
      .class("oa-landing-page")
      .attrs({ "data-words": "skip", "data-testid": "landing-page-screen" })
      .children(
        args.showAnnouncement
          ? h.div.class("oa-landing-announcement").attrs({ "data-testid": "landing-announcement" }).children(
              h.div.class("oa-landing-container oa-landing-ann-inner").children(
                h.p.class("oa-landing-ann-copy").children(
                  h.strong.class("oa-landing-ann-lead").children("Introducing Psionic Qwen 4"),
                  h.span.class("oa-landing-ann-text").children("Surgical 14-layer refusal removal, 1M context, and Confidential Cloud.")
                ),
                h.a
                  .class("oa-landing-ann-link")
                  .attrs({ href: "/blog/introducing-psionic-qwen-4-abliterated" })
                  .on("click", ctx.action("OpenedAnnouncement"))
                  .children(h.span("See announcement"), Icon(h, { name: "arrow-right", size: 14 }))
              )
            )
          : null,
        h.header.class("oa-landing-header").children(
          h.div.class("oa-landing-container oa-landing-header-inner").children(
            h.a
              .class("oa-landing-brand")
              .attrs({ href: "/", "data-testid": "landing-brand" })
              .on("click", ctx.action("ClickedBrand"))
              .children(
                OpenAgentsMark(h, {
                  variant: "glyph",
                  size: 16,
                  stroke: strokeForPx(1.5, 16),
                  className: "oa-landing-mark"
                }),
                h.span("OpenAgents")
              ),
            h.div.class("oa-landing-nav-group").children(
              h.nav
                .class("oa-landing-nav")
                .attrs({ "aria-label": "Primary" })
                .children(
                  ...NAV_LINKS.map((link) =>
                    h.a
                      .key(link.label)
                      .class("oa-landing-nav-link")
                      .attrs({ href: link.href })
                      .on("click", ctx.action(`Nav:${link.label}`))
                      .children(link.label)
                  )
                ),
              h.span.class("oa-landing-nav-divider").attrs({ "aria-hidden": "true" }),
              h.div.class("oa-landing-auth").children(
                h.a
                  .class("oa-landing-nav-link")
                  .attrs({ href: "/login", "data-testid": "landing-login" })
                  .on("click", ctx.action("ClickedLogin"))
                  .children("Log in"),
                h.a
                  .class("oa-landing-nav-cta")
                  .attrs({ href: "/chat", "data-testid": "landing-nav-cta" })
                  .on("click", ctx.action("ClickedGetStarted"))
                  .children("Get started")
              )
            )
          )
        ),
        h.main.class("oa-landing-main").children(
          h.section.class("oa-landing-container oa-landing-hero").children(
            h.h1
              .class("oa-landing-headline")
              .attrs({ "data-testid": "landing-headline" })
              .children(args.headline),
            h.p
              .class("oa-landing-subhead")
              .attrs({ "data-testid": "landing-subhead" })
              .children(args.subhead),
            h.div.class("oa-landing-hero-row").children(
              h.div.class("oa-landing-hero-actions").children(
                h.a
                  .class("oa-landing-btn-primary")
                  .attrs({ href: "/chat", "data-testid": "landing-cta-primary" })
                  .on("click", ctx.action("ClickedHeroPrimary"))
                  .children("Get started"),
                h.a
                  .class("oa-landing-btn-secondary")
                  .attrs({ href: "/library/screens/api-platform", "data-testid": "landing-cta-secondary" })
                  .on("click", ctx.action("ClickedHeroSecondary"))
                  .children("API platform")
              ),
              h.a
                .class("oa-landing-release-pill")
                .attrs({
                  href: "/blog/introducing-psionic-qwen-4-abliterated",
                  "data-testid": "landing-release-pill"
                })
                .on("click", ctx.action("ClickedReleasePill"))
                .children(
                  h.span.class("oa-landing-release-tag").children("New"),
                  h.span.class("oa-landing-release-label").children("Psionic Qwen 4"),
                  Icon(h, { name: "arrow-right", size: 14 })
                )
            )
          ),
          args.showSpline
            ? h.section
                .class("oa-landing-container oa-landing-spline-band")
                .attrs({ "aria-label": "Capabilities", "data-testid": "landing-capabilities" })
                .children(
                  h.div.class("oa-landing-features").children(
                    h.div.class("oa-landing-spline").attrs({ "aria-hidden": "true" }).children(
                      h.div.class("oa-landing-tile").children(
                        OpenAgentsMark(h, { variant: "tile", size: 64, className: "oa-landing-tile-svg" })
                      ),
                      h.svg
                        .class("oa-landing-spline-svg")
                        .attrs({
                          viewBox: `0 0 ${SPLINE_WIDTH} ${splineHeight}`,
                          width: String(SPLINE_WIDTH),
                          height: String(splineHeight),
                          fill: "none"
                        })
                        .children(
                          ...STATEMENTS.map((_, index) =>
                            h.path.key(String(index)).attrs({
                              d: statementSplinePath(index, STATEMENTS.length)
                            })
                          )
                        )
                    ),
                    h.ul.class("oa-landing-statements").children(
                      ...STATEMENTS.map((item) =>
                        h.li.key(item.primary).children(
                          InlinePair(h, { primary: item.primary, muted: item.muted, size: "body" })
                        )
                      )
                    )
                  )
                )
            : null
        ),
        h.footer.class("oa-landing-footer").children(
          h.div.class("oa-landing-container oa-landing-footer-inner").children(
            h.span.class("oa-landing-footer-copy").children("© 2026 OpenAgents, Inc."),
            h.nav
              .class("oa-landing-footer-nav")
              .attrs({ "aria-label": "Footer" })
              .children(
                ...FOOTER_LINKS.map((link) =>
                  h.a
                    .key(link.label)
                    .class("oa-landing-nav-link")
                    .attrs({ href: link.href })
                    .on("click", ctx.action(`Footer:${link.label}`))
                    .children(link.label)
                )
              )
          )
        )
      )
  },
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("landing-headline")).toExist()
    },
    Minimal: {
      args: {
        showAnnouncement: false,
        showSpline: true
      }
    }
  },
  budget: { words: 0 }
})
