import { describe, expect, it } from "vitest"
import { GlyphTile, GlyphTileMark } from "../src/GlyphTile.ts"
import { RingGlyph } from "../src/RingGlyph.ts"
import { cssRule, darklitCss, renderView, visibleText } from "./darklit-helpers.ts"

describe("GlyphTile (#14429, COMPONENT-LIBRARY §4.4)", () => {
  it("is an icon-only button with an accessible name and a 16px glyph", async () => {
    const html = await renderView((h) => GlyphTile(h, { icon: "layers", label: "Projects" }))
    expect(html).toMatch(/<button[^>]*class="oa-glyph-tile"/)
    expect(html).toContain('type="button"')
    expect(html).toContain('aria-label="Projects"')
    expect(html).toContain('aria-pressed="false"')
    expect(html).toContain('width="16"')
    expect(visibleText(html)).toBe("")
  })

  it("inverts when active, as pressed or as current", async () => {
    const pressed = await renderView((h) => GlyphTile(h, { icon: "layers", label: "Projects", active: true }))
    expect(pressed).toContain('aria-pressed="true"')
    expect(pressed).toContain('data-active="true"')
    const current = await renderView((h) =>
      GlyphTile(h, { icon: "layers", label: "Projects", active: true, activeAs: "current" })
    )
    expect(current).toContain('aria-current="true"')
    expect(current).not.toContain("aria-pressed")
  })

  it("supports a hint reference, a custom glyph, the dock size and disabled", async () => {
    const html = await renderView((h) =>
      GlyphTile(h, {
        glyph: RingGlyph(h, { decorative: true }),
        label: "Thread",
        describedBy: "hint-thread",
        size: "dock",
        disabled: true
      })
    )
    expect(html).toContain('aria-describedby="hint-thread"')
    expect(html).toContain('data-size="dock"')
    expect(html).toContain('class="oa-ring"')
    expect(html).toMatch(/<button[^>]*disabled/)
  })

  it("has a static form hidden from assistive technology", async () => {
    const html = await renderView((h) => GlyphTileMark(h, { icon: "folder" }))
    expect(html).toMatch(/<span[^>]*class="oa-glyph-tile"/)
    expect(html).toContain('aria-hidden="true"')
    expect(html).not.toContain("<button")
  })

  it("is 36px with an 8px radius and hairline, 44px target on touch, inverted when active", () => {
    const css = darklitCss()
    const rest = cssRule(css, ".oa-glyph-tile {")
    expect(rest).toContain("--_tile: var(--oa-tile, 36px)")
    expect(rest).toContain("border: 1px solid var(--_hairline)")
    expect(rest).toContain("border-radius: var(--_radius-control)")
    expect(rest).toContain("color: var(--_ink-body)")
    const active = cssRule(css, '.oa-glyph-tile[data-active="true"],')
    expect(active).toContain("background: var(--_ink-primary)")
    expect(active).toContain("color: var(--_ink-inverse)")
    expect(cssRule(css, "button.oa-glyph-tile::after")).toContain("var(--_target)")
    expect(css).toMatch(/@media \(pointer: coarse\)[^}]*\.oa-glyph-tile[^}]*\{\s*--_target: 44px/s)
  })
})
