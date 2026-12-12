import { control, defineStories } from "../library/story.ts"
import { LandingPage } from "./LandingPage.ts"

const NAV_LINKS = [
  { label: "Models", href: "/blog" },
  { label: "Docs", href: "/docs", native: true },
  { label: "Pricing", href: "/pricing", native: true },
  { label: "Download", href: "/download" }
] as const

const STATEMENTS = [
  { primary: "Models", muted: "open weights, 1M context" },
  { primary: "Inference", muted: "private cloud or local" },
  { primary: "Agents", muted: "desktop, web, and API" }
] as const

const FOOTER_LINKS = [
  { label: "About", href: "/about", native: true },
  { label: "Terms", href: "/terms", native: true },
  { label: "Privacy", href: "/privacy", native: true },
  { label: "GitHub", href: "https://github.com/OpenAgentsInc/openagents", external: true }
] as const

export default defineStories({
  group: "Screens",
  title: "LandingPage",
  covers: ["LandingPage", "LandingHeader", "LandingFooter"],
  status: "draft",
  tokens: ["--oa-void", "--oa-surface-0", "--oa-surface-1", "--oa-ink-primary", "--oa-ink-body", "--oa-ink-muted"],
  layout: "fill",
  args: {
    headline: control.text("Open frontier intelligence"),
    subhead: control.text("OpenAgents builds open models, fast inference, and coding agents."),
    showSpline: control.boolean(true),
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
        secondaryCtaHref: "/docs/api",
        secondaryCtaNative: true,
        announcement: args.showAnnouncement
          ? {
              lead: "Introducing Psionic Qwen 4",
              text: "Surgical 14-layer refusal removal, 1M context, and Confidential Cloud.",
              ctaLabel: "See announcement",
              href: "/blog/introducing-psionic-qwen-4-abliterated"
            }
          : undefined,
        releasePill: {
          tag: "Blog",
          label: "Introducing Psionic Qwen 4 Abliterated",
          href: "/blog/introducing-psionic-qwen-4-abliterated"
        },
        statements: args.showSpline ? STATEMENTS : [],
        footerCopy: "© 2026 OpenAgents, Inc.",
        footerLinks: FOOTER_LINKS,
        navAriaLabel: "Primary",
        capabilitiesAriaLabel: "Capabilities",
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
        showSpline: true
      }
    }
  },
  budget: { words: 0 }
})
