import { describe, expect, it } from "vitest"
import { RingGlyph, ringGlyphLabel } from "../src/RingGlyph.ts"
import { cssRule, darklitCss, renderView, visibleText } from "./darklit-helpers.ts"

describe("RingGlyph (#14429, COMPONENT-LIBRARY §4.1)", () => {
  it("defaults to an idle 10px ring with an accessible name and no words", async () => {
    const html = await renderView((h) => RingGlyph(h))
    expect(html).toContain('class="oa-ring"')
    expect(html).toContain('data-state="idle"')
    expect(html).toContain('data-size="10"')
    expect(html).toContain('role="img"')
    expect(html).toContain('aria-label="Idle"')
    expect(visibleText(html)).toBe("")
  })

  it("renders every state with its own name", async () => {
    const cases = [
      [{ state: "working" }, "Working"],
      [{ state: "active" }, "Current"],
      [{ state: "semantic", tone: "ok" }, "Connected"],
      [{ state: "semantic", tone: "alert" }, "Failed"],
      [{ state: "semantic", tone: "info" }, "Subagent"],
      [{ state: "semantic", tone: "warn" }, "Waiting"],
      [{ state: "person" }, "Person"],
      [{ state: "phase", phases: 2 }, "2 phases done"],
      [{ state: "idle", settled: true }, "Done"]
    ] as const
    for (const [options, name] of cases) {
      const html = await renderView((h) => RingGlyph(h, options))
      expect(html).toContain(`data-state="${options.state}"`)
      expect(html).toContain(`aria-label="${name}"`)
      expect(ringGlyphLabel(options)).toBe(name)
    }
  })

  it("carries tone only on semantic rings and supports sizes 10, 12 and 14", async () => {
    const semantic = await renderView((h) => RingGlyph(h, { state: "semantic", tone: "warn", size: 12 }))
    expect(semantic).toContain('data-tone="warn"')
    expect(semantic).toContain('data-size="12"')
    const idle = await renderView((h) => RingGlyph(h, { tone: "alert", size: 14 }))
    expect(idle).not.toContain("data-tone")
    expect(idle).toContain('data-size="14"')
  })

  it("draws one concentric ring per finished phase, up to 3", async () => {
    for (const phases of [1, 2, 3] as const) {
      const html = await renderView((h) => RingGlyph(h, { state: "phase", phases }))
      expect(html.match(/<circle/g)).toHaveLength(phases)
      expect(html.match(/oa-ring-phase-outer/g)).toHaveLength(1)
    }
  })

  it("renders the mark as the power symbol, never a plain circle", async () => {
    const html = await renderView((h) => RingGlyph(h, { state: "mark", size: 14 }))
    expect(html).toContain('aria-label="OpenAgents"')
    expect(html).toContain("M22 18a18 18 0 1 0 20 0")
    expect(html).toContain("M32 10v22")
    expect(html).not.toContain("<circle")
  })

  it("accepts a custom name and can be decorative", async () => {
    const named = await renderView((h) => RingGlyph(h, { state: "working", label: "Running tests" }))
    expect(named).toContain('aria-label="Running tests"')
    const quiet = await renderView((h) => RingGlyph(h, { state: "working", decorative: true }))
    expect(quiet).toContain('aria-hidden="true"')
    expect(quiet).not.toContain("aria-label")
    expect(quiet).not.toContain("role=")
  })

  it("never fills a semantic ring, rotates in 1100ms, and has a still form", () => {
    const css = darklitCss()
    for (const tone of ["alert", "info", "warn"]) {
      const rule = cssRule(css, `.oa-ring[data-state="semantic"][data-tone="${tone}"]`)
      expect(rule).toContain("border-color")
      expect(rule).not.toContain("background")
    }
    expect(cssRule(css, '.oa-ring[data-state="semantic"] {')).not.toContain("background")
    expect(cssRule(css, '.oa-ring[data-state="working"] {')).toContain("var(--_dur-ring) linear infinite")
    const reduced = css.slice(css.indexOf("Still form: the arc stops"))
    expect(reduced).toContain("prefers-reduced-motion: reduce")
    expect(cssRule(reduced, '.oa-ring[data-state="working"]')).toContain("animation: none")
    expect(cssRule(reduced, '.oa-ring[data-state="working"]')).toContain("border-top-color: var(--_ink-primary)")
  })
})
