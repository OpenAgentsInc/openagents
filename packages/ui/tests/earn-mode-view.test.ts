import { describe, expect, it } from "vitest"
import { EarnModeView } from "../src/desktop-kit/EarnModeView.ts"
import { renderView } from "./darklit-helpers.ts"

describe("EarnModeView Darklit contract & USD-only policy (#14586)", () => {
  it("renders centered 640px stack, 3-column KPI strip, single solid CTA, 5 class toggles, and zero BTC/sats strings", async () => {
    const html = await renderView((h) =>
      EarnModeView(h, {
        enabled: true,
        mode: "both_me_first",
        overallLevel: 4,
        totalXp: 800,
        nextLevelThresholdXp: 1118,
        progressRatio: 0.72,
        todayCreditsFormatted: "$4.20",
        balanceFormatted: "$12.40",
        claimableFormatted: "$5.00",
        verifiedTier: "hardened-os",
        hoursLabel: "00-24 UTC",
        linkedKeyPrefix: "62fb3991b705",
        classes: [
          { xpClass: "pirate", label: "Pirate", level: 2, xp: 300, enabled: true },
          { xpClass: "pylon", label: "Pylon", level: 2, xp: 225, enabled: true, postureLabel: "Tier 2" },
          { xpClass: "wizard", label: "Wizard", level: 1, xp: 150, enabled: false },
          { xpClass: "rogue", label: "Rogue", level: 0, xp: 0, enabled: false },
          { xpClass: "builder", label: "Builder", level: 1, xp: 125, enabled: true }
        ]
      })
    )

    expect(html).toContain("oa-swarm-rewards-stack")
    expect(html).toContain("earn-mode-kpi-strip")
    expect(html).toContain("earn-mode-tier-pill")
    expect(html).toContain("Claim $5.00")
    expect(html).toContain("$4.20")
    expect(html).toContain("Tier 2")

    // All 5 XP class rows & toggles present:
    for (const cls of ["pirate", "pylon", "wizard", "rogue", "builder"]) {
      expect(html).toContain(`earn-class-row-${cls}`)
      expect(html).toContain(`earn-class-toggle-${cls}`)
    }

    // Exactly 1 solid primary CTA button in the entire surface:
    const solidButtons = html.match(/data-variant="solid"/g) ?? []
    expect(solidButtons).toHaveLength(1)

    // Strict v1.0 USD-only UI invariant: zero Bitcoin, sats, Lightning, or Wallet strings:
    expect(html.toLowerCase()).not.toMatch(/\b(sats?|bitcoin|btc|lightning|wallet)\b/)
  })
})
