import { control, defineStories } from "../library/story.ts"
import { LandingPage } from "./LandingPage.ts"

const NAV_LINKS = [
  { label: "Models", href: "/blog/introducing-psionic-qwen-4-abliterated" },
  { label: "Docs", href: "/docs" },
  { label: "Pricing", href: "/pricing" }
] as const

const BLOG_POSTS = [
  {
    title: "Introducing Psionic Qwen 4 Abliterated",
    preview:
      "Surgical 14-layer refusal removal, 1M context, and hardware-attested Confidential Cloud inference.",
    date: "December 11, 2026",
    href: "/blog/introducing-psionic-qwen-4-abliterated"
  }
] as const

const FOOTER_LINKS = [
  { label: "About", href: "/about" },
  { label: "Terms", href: "/terms" },
  { label: "Privacy", href: "/privacy" },
  { label: "GitHub", href: "https://github.com/OpenAgentsInc/openagents", external: true }
] as const

export default defineStories({
  group: "Screens",
  title: "LandingPage",
  covers: ["LandingPage"],
  status: "draft",
  tokens: ["--oa-void", "--oa-surface-0", "--oa-surface-1", "--oa-ink-primary", "--oa-ink-body", "--oa-ink-muted"],
  layout: "fill",
  args: {
    headline: control.text("Open frontier intelligence"),
    subhead: control.text("OpenAgents builds open models, fast inference, and coding agents."),
    showBlog: control.boolean(true),
    showAnnouncement: control.boolean(false)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ "data-words": "skip" }).children(
      LandingPage(h, {
        brandName: "OpenAgents",
        headline: args.headline,
        subhead: args.subhead,
        navLinks: NAV_LINKS,
        loginLabel: "Log in",
        loginHref: "/login",
        primaryCtaLabel: "Get started",
        primaryCtaHref: "/chat",
        secondaryCtaLabel: "API",
        secondaryCtaHref: "/library/screens/api-platform",
        announcement: args.showAnnouncement
          ? {
              lead: "Introducing Psionic Qwen 4",
              text: "Surgical 14-layer refusal removal, 1M context, and Confidential Cloud.",
              ctaLabel: "See announcement",
              href: "/blog/introducing-psionic-qwen-4-abliterated"
            }
          : undefined,
        releasePill: {
          tag: "New",
          label: "Psionic Qwen 4",
          href: "/blog/introducing-psionic-qwen-4-abliterated"
        },
        blogSectionLabel: "Blog",
        blogReadLabel: "Read",
        blogPosts: args.showBlog ? BLOG_POSTS : [],
        footerCopy: "© 2026 OpenAgents, Inc.",
        footerLinks: FOOTER_LINKS,
        navAriaLabel: "Primary",
        blogAriaLabel: "Blog",
        footerAriaLabel: "Footer",
        onAction: (name) => ctx.action(name)
      })
    ),
  stories: {
    Default: {
      play: ({ play, Locator }) => play.expect(Locator.testId("landing-headline")).toExist()
    },
    WithAnnouncement: {
      args: {
        showAnnouncement: true,
        showBlog: true
      }
    }
  },
  budget: { words: 0 }
})
