import { control, defineStories } from "../library/story.ts"
import { LandingPage } from "./LandingPage.ts"

const NAV_LINKS = [
  { label: "Models", href: "/models" },
  { label: "Docs", href: "/docs", native: true },
  { label: "Pricing", href: "/pricing", native: true },
  { label: "Download", href: "/download" }
] as const

const STATEMENTS = [
  { primary: "Models", muted: "open weights, 1M context" },
  { primary: "Inference", muted: "private cloud or local" },
  { primary: "Agents", muted: "desktop, web, and API" }
] as const

const BENTO = {
  eyebrow: "Platform",
  heading: "Models, inference, and agents",
  cards: [
    {
      key: "models",
      eyebrow: "Models",
      title: "Open frontier weights",
      summary: "Run Psionic Qwen 4 with 1M context in cloud or locally.",
      media: {
        kind: "feed" as const,
        items: [
          { label: "Psionic Qwen 4", detail: "1M context, open weights", meta: "live", ring: { state: "semantic" as const, tone: "ok" as const } },
          { label: "Qwen 4 Abliterated", detail: "14-layer surgical removal", meta: "ready", ring: { state: "semantic" as const, tone: "ok" as const } },
          { label: "Local runtime", detail: "Apple Silicon and CUDA", meta: "offline", ring: { state: "semantic" as const, tone: "info" as const } }
        ]
      }
    },
    {
      key: "inference",
      eyebrow: "Inference",
      title: "Private by default",
      summary: "Confidential cloud GPUs or local hardware with zero retention.",
      media: {
        kind: "cluster" as const,
        centerIcon: "shield" as const,
        nodes: [
          { label: "Local", icon: "laptop" as const },
          { label: "Cloud", icon: "cloud" as const },
          { label: "Keys", icon: "key" as const },
          { label: "Scoped", ring: { state: "semantic" as const, tone: "ok" as const } }
        ]
      }
    },
    {
      key: "clients",
      eyebrow: "Clients",
      title: "Desktop, web, mobile",
      summary: "Start a thread on desktop and approve diffs on phone.",
      media: {
        kind: "cluster" as const,
        centerIcon: "openagents" as const,
        nodes: [
          { label: "Desktop", icon: "monitor" as const },
          { label: "Web", icon: "globe" as const },
          { label: "iOS", icon: "smartphone" as const },
          { label: "API", icon: "code" as const }
        ]
      }
    },
    {
      key: "agents",
      eyebrow: "Agents",
      title: "Code, verify, ship",
      summary: "Parallel sandboxes run tests, check diffs, and stream every step.",
      media: {
        kind: "bars" as const,
        tone: "ok" as const,
        points: [28, 42, 48, 62, 74, 86, 96],
        labels: ["p50 12ms", "p95 28ms", "99.98% uptime"]
      }
    }
  ]
} as const

const FOOTER_LINKS = [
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
        bento: BENTO,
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
