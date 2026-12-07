import { describe, expect, it } from "vitest"
import { visibleText } from "../src/library/story.ts"
import {
  PresenceOrb,
  presenceOrbLabel,
  presenceOrbLevel,
  type PresenceOrbState
} from "../src/PresenceOrb.ts"
import { cssRule, darklitCss, renderView } from "./darklit-helpers.ts"

const states: ReadonlyArray<PresenceOrbState> = ["idle", "listening", "thinking", "speaking", "muted"]

describe("PresenceOrb (#14429, COMPONENT-LIBRARY §4.24)", () => {
  it("renders a form with no icon, no caption and no visible words", async () => {
    const html = await renderView((h) => PresenceOrb(h))
    expect(html).toContain('class="oa-orb"')
    expect(html).toContain('data-state="idle"')
    expect(html).toContain("--oa-orb-size:200px")
    expect(html).toContain("--oa-orb-level:0.000")
    expect(html).not.toContain("<svg")
    expect(html).not.toContain("<img")
    expect(visibleText(html)).toBe("")
  })

  it("announces each state through a polite live region", async () => {
    for (const state of states) {
      const html = await renderView((h) => PresenceOrb(h, { state }))
      expect(html).toContain(`data-state="${state}"`)
      expect(html).toMatch(
        new RegExp(`role="status" aria-live="polite" aria-atomic="true">${presenceOrbLabel(state)}<`)
      )
    }
    expect(states.map((state) => presenceOrbLabel(state))).toEqual([
      "Ready",
      "Listening",
      "Thinking",
      "Speaking",
      "Muted"
    ])
    const custom = await renderView((h) => PresenceOrb(h, { state: "listening", labels: { listening: "Hearing you" } }))
    expect(custom).toContain(">Hearing you<")
  })

  it("is driven by the level while listening or speaking, clamped to 0..1", async () => {
    expect(presenceOrbLevel("listening", 0.42)).toBe(0.42)
    expect(presenceOrbLevel("speaking", 3)).toBe(1)
    expect(presenceOrbLevel("speaking", -1)).toBe(0)
    expect(presenceOrbLevel("speaking", Number.NaN)).toBe(0)
    expect(presenceOrbLevel("idle", 0.9)).toBe(0)
    expect(presenceOrbLevel("thinking", 0.9)).toBe(0)
    expect(presenceOrbLevel("muted", 0.9)).toBe(0)
    const html = await renderView((h) => PresenceOrb(h, { state: "speaking", level: 0.8 }))
    expect(html).toContain("--oa-orb-level:0.800")
  })

  it("keeps its size between 160 and 240px and can dim", async () => {
    const small = await renderView((h) => PresenceOrb(h, { size: 40 }))
    expect(small).toContain("--oa-orb-size:160px")
    const large = await renderView((h) => PresenceOrb(h, { size: 900, dimmed: true }))
    expect(large).toContain("--oa-orb-size:240px")
    expect(large).toContain('data-dimmed="true"')
    expect(cssRule(darklitCss(), '.oa-orb[data-dimmed="true"]')).toContain("opacity: var(--oa-dim, 0.15)")
  })

  it("moves by state, follows the level, and holds still when muted", () => {
    const css = darklitCss()
    expect(cssRule(css, ".oa-orb-body {")).toContain("scale(calc(1 + var(--_orb-level) * var(--_orb-reach)))")
    expect(cssRule(css, ".oa-orb-form {")).toContain("oa-orb-breathe")
    expect(cssRule(css, '.oa-orb[data-state="thinking"] .oa-orb-form')).toContain("oa-orb-inward")
    expect(cssRule(css, '.oa-orb[data-state="speaking"] {')).toContain("--_orb-reach: 0.16")
    expect(cssRule(css, '.oa-orb[data-state="muted"] .oa-orb-form,')).toContain("animation: none")
    expect(cssRule(css, '.oa-orb[data-state="muted"] .oa-orb-form {')).toContain("opacity: 0.4")
  })

  it("becomes a still ring under reduced motion, with a brightness per state", () => {
    const css = darklitCss()
    expect(cssRule(css, ".oa-orb-ring {")).toContain("display: none")
    const reduced = css.slice(css.indexOf("Reduced motion: a still ring"))
    expect(reduced).toContain("prefers-reduced-motion: reduce")
    expect(cssRule(reduced, ".oa-orb-form {")).toContain("display: none")
    expect(cssRule(reduced, ".oa-orb-ring {")).toContain("display: block")
    const brightness = [
      cssRule(css, ".oa-orb-ring {").match(/opacity: ([\d.]+)/)?.[1],
      ...["listening", "thinking", "speaking", "muted"].map((state) =>
        cssRule(reduced, `.oa-orb[data-state="${state}"] .oa-orb-ring`).match(/opacity: ([\d.]+)/)?.[1]
      )
    ]
    expect(new Set(brightness).size).toBe(5)
    expect(brightness.every((value) => value !== undefined)).toBe(true)
  })
})
