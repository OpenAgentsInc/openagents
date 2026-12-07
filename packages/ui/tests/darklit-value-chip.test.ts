import { afterEach, describe, expect, it, vi } from "vitest"
import { ValueChip } from "../src/ValueChip.ts"
import { cssRule, darklitCss, renderView, visibleText } from "./darklit-helpers.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

describe("ValueChip (#14429, COMPONENT-LIBRARY §4.6)", () => {
  it("shows its value and a 12px chevron, with no visible label", async () => {
    const html = await renderView((h) => ValueChip(h, { value: "Opus", label: "Model" }))
    expect(html).toMatch(/<button[^>]*class="oa-value-chip"/)
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('aria-label="Model: Opus"')
    expect(html).toContain('width="12"')
    expect(visibleText(html)).toBe("Opus")
  })

  it("exposes the open state, the menu it controls and disabled", async () => {
    const html = await renderView((h) =>
      ValueChip(h, { value: "main", expanded: true, controls: "branch-menu", disabled: true })
    )
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain('aria-controls="branch-menu"')
    expect(html).toMatch(/<button[^>]*disabled/)
    expect(html).not.toContain("aria-label")
  })

  it("warns when the value is more than 2 words", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    await renderView((h) => ValueChip(h, { value: "Every other week" }))
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it("does not check a named value against the budget, and truncates it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const html = await renderView((h) =>
      ValueChip(h, { value: "Claude Opus 4.5 Thinking", label: "Model", named: true })
    )
    expect(warn).not.toHaveBeenCalled()
    expect(html).toContain('data-named="true"')
    expect(cssRule(darklitCss(), ".oa-value-chip-value")).toContain("text-overflow: ellipsis")
  })

  it("is 24px high with a hairline, 13px text, no fill and a 36/44px target", () => {
    const css = darklitCss()
    const rest = cssRule(css, ".oa-value-chip {")
    expect(rest).toContain("height: 24px")
    expect(rest).toContain("border: 1px solid var(--_hairline)")
    expect(rest).toContain("border-radius: var(--_radius-control)")
    expect(rest).toContain("font-size: var(--_text-ui)")
    expect(rest).toContain("background: transparent")
    expect(cssRule(css, ".oa-value-chip::after")).toContain("var(--_target)")
  })
})
