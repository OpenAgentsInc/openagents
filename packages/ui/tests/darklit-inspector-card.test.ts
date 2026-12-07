import { afterEach, describe, expect, it, vi } from "vitest"
import { InspectorCard } from "../src/InspectorCard.ts"
import { countWordsInText, visibleText } from "../src/library/story.ts"
import { cssRule, darklitCss, renderView } from "./darklit-helpers.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

describe("InspectorCard (#14429, COMPONENT-LIBRARY §4.17)", () => {
  it("renders a ring and name, bullets, one summary line and one state button", async () => {
    const html = await renderView((h) =>
      InspectorCard(h, {
        name: "GitHub",
        ring: { state: "semantic", tone: "ok" },
        bullets: ["Reads your repositories", "Opens pull requests"],
        summary: "Connected as @atlantispleb since March.",
        action: { label: "Connect", onPress: { _tag: "Noop" } }
      })
    )
    expect(html).toMatch(/<aside[^>]*class="oa-inspector-card"[^>]*aria-label="GitHub"/)
    expect(html).toContain('aria-label="Connected"')
    expect(html).toContain('<h3 class="oa-inspector-card-name">GitHub</h3>')
    expect(html.match(/<li/g)).toHaveLength(2)
    expect(html.match(/<button/g)).toHaveLength(1)
    expect(countWordsInText(visibleText(html))).toBeLessThanOrEqual(35)
  })

  it("shows a done state with a check, and renders without optional parts", async () => {
    const done = await renderView((h) => InspectorCard(h, { name: "GitHub", action: { label: "Added", done: true } }))
    expect(done).toContain('data-done="true"')
    expect(done).toContain("oa-inspector-card-check")
    expect(done).toContain('aria-label="Idle"')
    const bare = await renderView((h) => InspectorCard(h, { name: "Node" }))
    expect(bare).not.toContain("<ul")
    expect(bare).not.toContain("<button")
    expect(bare).not.toContain("oa-inspector-card-summary")
  })

  it("shows at most 4 bullets and warns about limits and budgets", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const html = await renderView((h) =>
      InspectorCard(h, {
        name: "GitHub",
        bullets: ["One", "Two", "Three", "Four", "Five"] as unknown as readonly [string, string, string, string],
        summary: "This summary line is far too long to be one quiet line in an inspector card.",
        action: { label: "Connect this account now" }
      })
    )
    expect(html.match(/<li/g)).toHaveLength(4)
    const messages = warn.mock.calls.map((call) => String(call[0]))
    expect(messages.some((m) => m.includes("has 5 bullets, the limit is 4"))).toBe(true)
    expect(messages.some((m) => m.includes("summary has 16 words, the budget is 12"))).toBe(true)
    expect(messages.some((m) => m.includes("action has 4 words, the budget is 3"))).toBe(true)
    await renderView((h) => InspectorCard(h, { name: "X", bullets: ["A bullet with six whole words"] }))
    expect(warn.mock.calls.some((call) => String(call[0]).includes("bullet has 6 words, the budget is 5"))).toBe(true)
  })

  it("is 260px on surface-1 with a hairline, a 12px radius, 16px padding and no shadow", () => {
    const css = darklitCss()
    const card = cssRule(css, ".oa-inspector-card {")
    expect(card).toContain("width: 260px")
    expect(card).toContain("padding: 16px")
    expect(card).toContain("background: var(--_surface-1)")
    expect(card).toContain("border: 1px solid var(--_hairline)")
    expect(card).toContain("border-radius: var(--_radius-card)")
    expect(card).not.toContain("box-shadow")
    expect(cssRule(css, ".oa-inspector-card-check {")).toContain("color: var(--_sem-ok)")
    expect(cssRule(css, '.oa-inspector-card-action[data-done="true"]')).not.toMatch(/^\s*background/m)
  })
})
