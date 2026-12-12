import { describe, expect, it } from "vitest"
import { resolveStory, storyFiles } from "../src/library/registry.ts"
import {
  PricingClosingCta,
  PricingComparisonTable,
  PricingFaq,
  PricingTierCard,
  PricingTierGrid
} from "../src/PricingCard.ts"
import { renderView } from "./darklit-helpers.ts"

describe("PricingTierCard, PricingTierGrid, PricingComparisonTable, PricingFaq & PricingClosingCta", () => {
  it("registers pricing primitives in the /library story registry", () => {
    const card = resolveStory("primitives", "pricing-tier-card")
    const grid = resolveStory("patterns", "pricing-tier-grid")
    expect(card?.file.title).toBe("PricingTierCard")
    expect(grid?.file.title).toBe("PricingTierGrid")
    expect(grid?.file.covers).toEqual(
      expect.arrayContaining(["PricingTierGrid", "PricingComparisonTable", "PricingFaq", "PricingClosingCta"])
    )
    expect(storyFiles.some((f) => f.id === "primitives/pricing-tier-card")).toBe(true)
    expect(storyFiles.some((f) => f.id === "patterns/pricing-tier-grid")).toBe(true)
  })

  it("renders Linear-style joined tiers, void feature matrix, FAQ, and closing CTA on SSR", async () => {
    const html = await renderView((h) => [
      PricingTierGrid(h, {
        eyebrow: "Pricing",
        heading: "Start local. Scale fast.",
        variant: "joined",
        columns: 3,
        children: [
          PricingTierCard(h, {
            name: "Free / Local",
            summary: "Apache-2.0 open source.",
            price: "$0",
            cadence: "forever",
            cta: { label: "Download", href: "/download" },
            features: ["Local Psionic", "BYOK"]
          }),
          PricingTierCard(h, {
            name: "Pro",
            badge: "Most popular",
            featured: true,
            summary: "Prepaid USD credits.",
            price: "USD credits",
            cadence: "pay as you go",
            cta: { label: "Get started", onPress: { _tag: "Noop" } },
            secondaryLink: { prefix: "or", label: "contact sales", href: "mailto:enterprise@openagents.com" },
            features: ["Cloud sandboxes", "Slack agent"]
          }),
          PricingTierCard(h, {
            name: "Enterprise",
            summary: "Dedicated fleet and SSO.",
            price: "Custom",
            cadence: "annual",
            cta: { label: "Contact sales", href: "mailto:enterprise@openagents.com" },
            features: ["ZDR & CMEK", "Operators"]
          })
        ]
      }),
      PricingComparisonTable(h, {
        featureHeader: "Features",
        tiers: ["Free / Local", "Pro", "Enterprise"],
        groups: [
          {
            title: "Compute",
            link: { label: "Full docs", href: "/docs" },
            rows: [
              {
                feature: "Cloud sandboxes",
                hint: "Idle sandboxes cost $0",
                values: [false, { included: true, label: "Usage-based", underlined: true }, "Dedicated"]
              }
            ]
          }
        ],
        footerCtas: [
          { label: "Download", href: "/download" },
          { label: "Get started", href: "/chat", featured: true },
          { label: "Contact sales", href: "mailto:enterprise@openagents.com" }
        ]
      }),
      PricingFaq(h, {
        title: "FAQ",
        items: [{ question: "Credits?", answer: "Prepaid USD." }]
      }),
      PricingClosingCta(h, {
        headline: "Built for autonomous work.",
        secondLine: "Available today.",
        primaryCta: { label: "Get started", href: "/chat" },
        secondaryCta: { label: "Contact sales", href: "mailto:enterprise@openagents.com" }
      })
    ])

    expect(html).toContain('data-variant="joined"')
    expect(html).toContain('data-featured="true"')
    expect(html).toContain("oa-pricing-compare-table")
    expect(html).toContain("oa-pricing-compare-cross")
    expect(html).toContain("oa-pricing-closing-heading")
    expect(html).toContain("Available today.")
  })
})
