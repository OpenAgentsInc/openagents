import { Effect } from "effect"
import { SiteFooter } from "./SiteFooter.ts"
import { control, defineStories } from "./library/story.ts"

const COLUMNS = [
  {
    heading: "Platform",
    links: [
      { label: "Models", href: "/models" },
      { label: "Swarm", href: "/swarm" },
      { label: "Playground", href: "/playground", requiresAuth: true }
    ]
  },
  {
    heading: "Docs",
    links: [
      { label: "Quickstart", href: "/docs/quickstart", native: true },
      { label: "Sandboxes", href: "/docs/sandboxes", native: true }
    ]
  },
  {
    heading: "Resources",
    links: [
      { label: "Blog", href: "/blog" },
      { label: "Changelog", href: "/changelog" }
    ]
  },
  {
    heading: "Company",
    links: [
      { label: "GitHub", href: "https://github.com/OpenAgentsInc/openagents", external: true },
      { label: "Terms", href: "/terms", native: true },
      { label: "Privacy", href: "/privacy", native: true }
    ]
  }
] as const

const COMPACT_LINKS = [
  { label: "Models", href: "/models" },
  { label: "Swarm", href: "/swarm" },
  { label: "Playground", href: "/playground", requiresAuth: true },
  { label: "Terms", href: "/terms", native: true },
  { label: "Privacy", href: "/privacy", native: true }
] as const

export default defineStories({
  group: "Patterns",
  title: "SiteFooter",
  covers: ["SiteFooter"],
  status: "stable",
  layout: "fill",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-surface-2",
    "--oa-hairline",
    "--oa-hairline-subtle",
    "--oa-hairline-strong",
    "--oa-radius-control",
    "--oa-radius-full",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted"
  ],
  args: {
    variant: control.select(["columns", "centered", "compact"], "columns"),
    showCta: control.boolean(false),
    showSocial: control.boolean(true)
  },
  render: (h, args, ctx) =>
    SiteFooter(h, {
      variant: args.variant,
      brandName: "OpenAgents",
      mission: "Open models and coding agents.",
      socialLinks: args.showSocial
        ? [
            { label: "GitHub", href: "https://github.com/OpenAgentsInc/openagents", icon: "code" },
            { label: "Web", href: "https://openagents.com", icon: "globe" }
          ]
        : undefined,
      columns: COLUMNS,
      links: COMPACT_LINKS,
      cta: args.showCta
        ? {
            eyebrow: "Get started",
            headline: "Build with OpenAgents.",
            subhead: "Run locally or scale with credits.",
            primaryCta: { label: "Get started", onPress: ctx.action("FooterPrimaryCta") },
            secondaryCta: { label: "Docs", href: "/docs", native: true }
          }
        : undefined,
      copyright: "© 2026 OpenAgents, Inc.",
      bottomNote: "Made in Austin, Texas",
      testId: "site-footer-demo",
      onAction: (name) => ctx.action(name)
    }),
  stories: {
    FourColumnMission: {
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("site-footer-playground")).toHaveAttribute("data-requires-auth", "true")
    },
    WithCallToAction: {
      args: { variant: "columns", showCta: true },
      play: ({ play, Locator }) => play.expect(Locator.text("Build with OpenAgents.")).toExist()
    },
    SimpleCentered: {
      args: { variant: "centered" },
      play: ({ play, Locator }) => play.expect(Locator.testId("site-footer-demo")).toHaveAttribute("data-variant", "centered")
    },
    Compact: {
      args: { variant: "compact" },
      play: ({ play, Locator }) => play.expect(Locator.testId("site-footer-demo")).toHaveAttribute("data-variant", "compact")
    },
    ClicksPlaygroundLink: {
      play: ({ play, Locator }) =>
        play.click(Locator.testId("site-footer-playground")).pipe(
          Effect.andThen(
            play.expect(Locator.testId("library-story")).toHaveAttribute("data-last-action", "Footer:Playground")
          )
        )
    }
  },
  budget: { words: 45 }
})
