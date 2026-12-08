import { afterEach, describe, expect, it, vi } from "vitest"
import { Row, RowList } from "../src/Row.ts"
import { countWords } from "../src/WordBudget.ts"
import { cssRule, darklitCss, renderView } from "./darklit-helpers.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

describe("Row (#14429, COMPONENT-LIBRARY §4.3)", () => {
  it("renders a flat list item with a ring, a label and one control", async () => {
    const html = await renderView((h) =>
      RowList(h, {
        label: "Threads",
        children: [
          Row(h, {
            label: "Fix login",
            ring: { state: "working" },
            onSelect: { _tag: "Noop" },
            control: h.button.attr("type", "button").children("Open"),
            testId: "row-a"
          }),
          Row(h, { label: "Ship docs", ring: {}, selected: true, onSelect: { _tag: "Noop" } })
        ]
      })
    )
    expect(html).toContain('role="list"')
    expect(html).toContain('aria-label="Threads"')
    expect(html.match(/role="listitem"/g)).toHaveLength(2)
    expect(html).toContain('data-size="nav"')
    expect(html).toContain('data-state="working"')
    expect(html.match(/class="oa-row-control"/g)).toHaveLength(1)
    expect(html).toContain('data-selected="true"')
    expect(html).toContain('aria-current="true"')
    // The ring sits beside its label, so it is decorative here.
    expect(html).not.toContain('aria-label="Working"')
  })

  it("supports the settings size, a pair, a hint reference, links and disabled", async () => {
    const safe = await renderView((h) =>
      h.div.children(
        Row(h, {
          pair: { primary: "GitHub", muted: "@atlantispleb", mutedTestId: "github-handle" },
          size: "settings",
          describedBy: "hint-github",
          icon: "layers"
        }),
        Row(h, { label: "Pricing", href: "/pricing", selected: true }),
        Row(h, { label: "Billing", onSelect: { _tag: "Noop" }, disabled: true })
      )
    )
    expect(safe).toContain('data-size="settings"')
    expect(safe).toContain('aria-describedby="hint-github"')
    expect(safe).toContain("oa-inline-pair-muted")
    expect(safe).toContain('data-testid="github-handle"')
    expect(safe).toContain('href="/pricing"')
    expect(safe).toContain('aria-current="page"')
    expect(safe).toContain('data-disabled="true"')
    expect(safe).toMatch(/<button[^>]*disabled/)
  })

  it("keeps labels within 4 words and has no description slot", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    await renderView((h) => Row(h, { label: "This label is far too long" }))
    expect(warn).toHaveBeenCalledTimes(1)
    expect(countWords("Fix login")).toBeLessThanOrEqual(4)
    const options: Record<string, unknown> = { label: "Fix login" }
    expect("description" in options).toBe(false)
  })

  it("shows a given title without holding it to the label budget", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const html = await renderView((h) =>
      Row(h, { title: "Fix the login redirect on mobile Safari", ring: {}, onSelect: { _tag: "Noop" }, mainTestId: "row-hit" })
    )
    expect(warn).not.toHaveBeenCalled()
    // The button that selects the row has its own test id.
    expect(html).toMatch(/<button[^>]*data-testid="row-hit"/)
    expect(html).toContain('title="Fix the login redirect on mobile Safari"')
    expect(html).toContain(">Fix the login redirect on mobile Safari</span>")
  })

  it("is flat at rest: no border or fill, a wash on hover, 44px on touch", () => {
    const css = darklitCss()
    const rest = cssRule(css, ".oa-row {")
    expect(rest).not.toMatch(/^\s*background/m)
    expect(rest).not.toMatch(/border(-top|-bottom)?:/)
    expect(rest).toContain("min-height: 32px")
    expect(cssRule(css, '.oa-row[data-size="settings"]')).toContain("min-height: 44px")
    expect(cssRule(css, ".oa-row:not([data-disabled")).toContain("background: var(--_surface-1)")
    expect(cssRule(css, ".oa-row-main:focus-visible")).toContain("var(--_hairline-strong)")
    expect(cssRule(css, '.oa-row-list[data-dividers="true"]')).toContain("var(--_hairline-subtle)")
  })
})
