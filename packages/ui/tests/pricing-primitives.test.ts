import { describe, expect, it } from "vitest"
import { resolveStory, storyFiles } from "../src/library/registry.ts"
import {
  PricingComparisonTable,
  PricingFaq,
  PricingTierCard,
  PricingTierGrid
} from "../src/PricingCard.ts"
import { renderView } from "./darklit-helpers.ts"

describe("PricingTierCard, PricingTierGrid, PricingComparisonTable & PricingFaq", () => {
  it("registers pricing primitives in the /library story registry", () => {
    const card = resolveStory("primitives", "pricing-tier-card")
    const grid = resolveStory("patterns", "pricing-tier-grid")
    expect(card?.file.title).toBe("PricingTierCard")
    expect(grid?.file.title).toBe("PricingTierGrid")
    expect(grid?.file.covers).toEqual(
      expect.arrayContaining(["PricingTierGrid", "PricingComparisonTable", "PricingFaq"])
    )
    expect(storyFiles.some((f) => f.id === "primitives/pricing-tier-card")).toBe(true)
    expect(storyFiles.some((f) => f.id === "patterns/pricing-tier-grid")).toBe(true)
  })

  it("renders three pricing tiers, comparison table, and FAQ cleanly on SSR", async () => {
    const html = await renderView((h) => [
      PricingTierGrid(h, {
        eyebrow: "Pricing",
        heading: "Start local. Scale with credits.",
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
            features: ["Cloud sandboxes", "Slack agent"]
          }),
          PricingTierCard(h, {
            name: "Enterprise",
            summary: "Dedicated fleet and SSO.",
            price: "Custom",
            cadence: "annual",
            cta: { label: "Contact us", href: "mailto:enterprise@openagents.com" },
            features: ["ZDR & CMEK", "Operators"]
          })
        ]
      }),
      PricingComparisonTable(h, {
        title: "Compare plans",
        tiers: ["Free / Local", "Pro", "Enterprise"],
        groups: [
          {
            title: "Compute",
            rows: [{ feature: "Cloud sandboxes", values: [false, "Credits", "Dedicated"] }]
          }
        ]
      }),
      PricingFaq(h, {
        title: "FAQ",
        items: [{ question: "Credits?", answer: "Prepaid USD." }]
      })
    ])

    expect(html).toContain("oa-pricing-grid")
    expect(html).toContain('data-featured="true"')
    expect(html).toContain("oa-pricing-compare-table")
    expect(html).toContain("oa-pricing-faq-grid")
    expect(html).toContain("Most popular")
  })
})
