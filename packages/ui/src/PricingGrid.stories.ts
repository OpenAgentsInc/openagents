import {
  PricingClosingCta,
  PricingComparisonTable,
  PricingFaq,
  PricingTierCard,
  PricingTierGrid
} from "./PricingCard.ts"
import { control, defineStories } from "./library/story.ts"

export default defineStories({
  group: "Patterns",
  title: "PricingTierGrid",
  covers: ["PricingTierGrid", "PricingComparisonTable", "PricingFaq", "PricingClosingCta"],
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
    "--oa-radius-composer",
    "--oa-radius-full",
    "--oa-ink-primary",
    "--oa-ink-body",
    "--oa-ink-muted",
    "--oa-ink-faint"
  ],
  args: {
    variant: control.select(["joined", "cards"], "joined"),
    columns: control.select([2, 3, 4], 3),
    tone: control.select(["surface-1", "surface-0"], "surface-1"),
    align: control.select(["center", "start"], "center"),
    showHeader: control.boolean(true)
  },
  render: (h, args, ctx) => {
    const allCards = [
      PricingTierCard(h, {
        key: "local",
        name: "Free / Local",
        summary: "Local open source.",
        price: "$0",
        cadence: "forever",
        tone: args.tone,
        cta: { label: "Download", href: "/download" },
        features: ["Local Psionic", "BYOK"]
      }),
      PricingTierCard(h, {
        key: "pro",
        name: "Pro",
        badge: "Popular",
        featured: true,
        summary: "Prepaid team credits.",
        price: "Credits",
        cadence: "usage",
        tone: args.tone,
        cta: { label: "Get started", onPress: ctx.action("PickedPro") },
        secondaryLink: { prefix: "or", label: "contact sales", href: "mailto:enterprise@openagents.com" },
        features: ["Cloud sandboxes", "Slack agent"]
      }),
      PricingTierCard(h, {
        key: "enterprise",
        name: "Enterprise",
        summary: "Dedicated fleet.",
        price: "Custom",
        cadence: "annual",
        tone: args.tone,
        cta: { label: "Contact sales", href: "mailto:enterprise@openagents.com" },
        features: ["SSO & ZDR", "Operators"]
      }),
      PricingTierCard(h, {
        key: "sovereign",
        name: "Sovereign",
        summary: "Air-gapped customer hardware.",
        price: "Custom",
        cadence: "fleet",
        tone: args.tone,
        cta: { label: "Contact sales", href: "mailto:enterprise@openagents.com" },
        features: ["CMEK keys", "LoRA"]
      })
    ]

    return PricingTierGrid(h, {
      eyebrow: args.showHeader ? "Pricing" : undefined,
      heading: args.showHeader ? "Start local. Scale fast." : undefined,
      align: args.align,
      columns: args.columns,
      variant: args.variant,
      testId: "pricing-grid",
      children: allCards.slice(0, args.columns)
    })
  },
  stories: {
    ThreeTiers: {
      args: { variant: "joined", columns: 3, align: "center" },
      play: ({ play, Locator }) => play.expect(Locator.testId("pricing-grid")).toExist()
    },
    SeparatedCards: {
      args: { variant: "cards", columns: 3, align: "center" },
      play: ({ play, Locator }) => play.expect(Locator.testId("pricing-grid")).toExist()
    },
    TwoTiers: {
      args: { variant: "joined", columns: 2, align: "start" },
      play: ({ play, Locator }) => play.expect(Locator.text("Free / Local")).toExist()
    },
    ComparisonTable: {
      render: (h) =>
        PricingComparisonTable(h, {
          featureHeader: "Features",
          tiers: ["Free / Local", "Pro", "Enterprise"],
          testId: "pricing-compare",
          groups: [
            {
              rows: [
                { feature: "Local Psionic", values: [true, true, true] },
                {
                  feature: "Cloud sandboxes",
                  hint: "Idle sandboxes cost $0",
                  values: [false, { included: true, label: "Usage-based", underlined: true }, "Dedicated"]
                }
              ]
            },
            {
              title: "Security",
              link: { label: "Full docs", href: "/docs" },
              rows: [
                { feature: "Encrypted vaults", values: ["Keychain", true, "CMEK"] },
                { feature: "WorkOS SSO", values: [false, false, "Google + SAML"] }
              ]
            }
          ],
          footerCtas: [
            { label: "Download", href: "/download" },
            {
              label: "Get started",
              href: "/chat",
              featured: true,
              secondaryLink: { prefix: "or", label: "contact sales", href: "mailto:enterprise@openagents.com" }
            },
            { label: "Contact sales", href: "mailto:enterprise@openagents.com" }
          ]
        }),
      budget: { words: 45 },
      play: ({ play, Locator }) => play.expect(Locator.testId("pricing-compare")).toExist()
    },
    Faq: {
      render: (h) =>
        PricingFaq(h, {
          title: "FAQ",
          testId: "pricing-faq",
          items: [
            { question: "How do credits work?", answer: "Prepay USD credits for token and sandbox usage." },
            { question: "Any per-seat tax?", answer: "No per-user seat fees on Slack teams." },
            { question: "Are secrets isolated?", answer: "Sandboxes hold zero credentials via Agent Proxy." },
            { question: "Enterprise deployment?", answer: "Self-hosted fleets with ZDR, CMEK, and SSO." }
          ]
        }),
      budget: { words: 45 },
      play: ({ play, Locator }) => play.expect(Locator.testId("pricing-faq")).toExist()
    },
    ClosingCta: {
      render: (h) =>
        PricingClosingCta(h, {
          headline: "Built for autonomous work.",
          secondLine: "Available today.",
          primaryCta: { label: "Get started", href: "/chat" },
          secondaryCta: { label: "Contact sales", href: "mailto:enterprise@openagents.com" },
          testId: "pricing-closing"
        }),
      budget: { words: 12 },
      play: ({ play, Locator }) => play.expect(Locator.testId("pricing-closing")).toExist()
    },
    Matrix: {
      matrix: { variant: "*", tone: "*" },
      args: { columns: 2, showHeader: false },
      budget: { words: 35 }
    }
  },
  budget: { words: 45 }
})
