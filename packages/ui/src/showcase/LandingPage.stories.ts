import { control, defineStories } from "../library/story.ts"
import { LandingPage } from "./LandingPage.ts"

const NAV_LINKS = [
  { label: "Models", href: "/blog/introducing-psionic-qwen-4-abliterated" },
  { label: "Docs", href: "/docs" },
  { label: "Pricing", href: "/pricing" }
] as const

const STATEMENTS = [
  { primary: "Models", muted: "open weights, 1M context" },
  { primary: "Inference", muted: "private cloud or local" },
  { primary: "Agents", muted: "desktop, web, and API" }
] as const

const FOOTER_LINKS = [
  { label: "GitHub", href: "https://github.com/OpenAgentsInc/openagents", external: true },
  { label: "About", href: "/about" },
  { label: "Privacy", href: "/privacy" },
  { label: "Terms", href: "/terms" }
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
