import { control, defineStories } from "../library/story.ts"
import { LandingPage } from "./LandingPage.ts"

const NAV_LINKS = [
  { label: "Models", href: "/blog/introducing-psionic-qwen-4-abliterated" },
  { label: "Platform", href: "/library/screens/api-platform" },
  { label: "Docs", href: "/docs" },
  { label: "Pricing", href: "/pricing" },
  { label: "GitHub", href: "https://github.com/OpenAgentsInc/openagents", external: true }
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

export default defineStories({
  group: "Screens",
  title: "LandingPage",
  covers: ["LandingPage"],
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
  render: (h, args, ctx) =>
    h.div.attrs({ "data-words": "skip" }).children(
      LandingPage(h, {
        brandName: "OpenAgents",
        headline: args.headline,
        subhead: args.subhead,
        navLinks: NAV_LINKS,
        loginLabel: "Log in",
        loginHref: "/login",
        navCtaLabel: "Get started",
        navCtaHref: "/chat",
        primaryCtaLabel: "Get started",
        primaryCtaHref: "/chat",
        secondaryCtaLabel: "API platform",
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
    Minimal: {
      args: {
        showAnnouncement: false,
        showSpline: true
      }
    }
  },
  budget: { words: 0 }
})
