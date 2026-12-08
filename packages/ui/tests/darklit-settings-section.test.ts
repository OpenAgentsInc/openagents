import { afterEach, describe, expect, it, vi } from "vitest"
import { Row } from "../src/Row.ts"
import {
  SettingsAdvanced,
  SettingsNote,
  SettingsRow,
  SettingsSection,
  toggleSettingsAdvanced
} from "../src/workbench/SettingsSection.ts"
import { cssRule, darklitCss, renderView, visibleText } from "./darklit-helpers.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

describe("SettingsSection (#14430, COMPONENT-LIBRARY §4.28)", () => {
  it("is a title and flat 44px rows, with no subtitle and no card", async () => {
    const html = await renderView((h) =>
      SettingsSection(h, {
        title: "General",
        testId: "general",
        rows: [
          SettingsRow(h, { pair: { primary: "GitHub", muted: "@atlantispleb" }, icon: "git-branch" }),
          null,
          SettingsRow(h, { label: "Ask before tools" })
        ],
        after: [SettingsNote(h, { text: "The server did not answer.", tone: "alert" })]
      })
    )
    expect(html).toContain('<h2 class="oa-settings-title">General</h2>')
    expect(html).toContain('aria-label="General"')
    expect(html.match(/data-size="settings"/g)).toHaveLength(2)
    expect(html).not.toContain("<p class=\"text-xs")
    expect(html).toContain('role="alert"')
    const css = darklitCss()
    const section = cssRule(css, ".oa-settings-section {")
    expect(section).not.toMatch(/border|background/)
    expect(section).toContain("max-width: 640px")
  })

  it("can hide the title when the page header already shows it", async () => {
    const html = await renderView((h) =>
      SettingsSection(h, { title: "Voice", hideTitle: true, rows: [SettingsRow(h, { label: "Speak replies" })] })
    )
    expect(html).not.toContain("oa-settings-title")
    expect(html).toContain('aria-label="Voice"')
  })

  it("keeps technical fields behind Advanced, closed at rest", async () => {
    const closed = await renderView((h) =>
      SettingsAdvanced(h, {
        id: "otlp",
        openIds: [],
        onToggle: () => ({ _tag: "Noop" }),
        children: [h.span("https://otel.example.com")]
      })
    )
    expect(closed).toContain('aria-expanded="false"')
    expect(visibleText(closed)).toBe("Advanced")
    const open = await renderView((h) =>
      SettingsAdvanced(h, {
        id: "otlp",
        openIds: ["otlp"],
        onToggle: () => ({ _tag: "Noop" }),
        rows: [SettingsRow(h, { pair: { primary: "Version", muted: "1.0.0" } })],
        children: [h.span("https://otel.example.com")]
      })
    )
    expect(open).toContain('aria-expanded="true"')
    expect(open).toContain("otel.example.com")
    expect(open).toContain("oa-settings-fields")
  })

  it("toggles one fold id in the host's list", () => {
    expect(toggleSettingsAdvanced([], "a", true)).toEqual(["a"])
    expect(toggleSettingsAdvanced(["a", "b"], "a", false)).toEqual(["b"])
    expect(toggleSettingsAdvanced(["a"], "a", true)).toEqual(["a"])
  })
})

describe("Row hint (#14430, DESIGN-SYSTEM §5.8)", () => {
  it("renders a closed hint that describes the row and is not counted at rest", async () => {
    const html = await renderView((h) =>
      Row(h, {
        label: "Ask before tools",
        size: "settings",
        icon: "shield",
        hint: { id: "hint-approvals", name: "Approvals", sentence: "Ask before running commands or editing files." }
      })
    )
    expect(html).toContain('aria-describedby="hint-approvals"')
    expect(html).toMatch(/id="hint-approvals"[^>]*role="tooltip"[^>]*data-open="false"/)
    expect(html).toContain('data-words="skip"')
    expect(html).toContain("Ask before running commands or editing files.")
  })

  it("warns when the hint sentence is over 12 words", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    await renderView((h) =>
      Row(h, {
        label: "Model",
        hint: {
          id: "hint-long",
          sentence: "This sentence is much too long to be a hint and it keeps going on."
        }
      })
    )
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it("shows the hint on hover after 300ms and at once on keyboard focus", () => {
    const css = darklitCss()
    expect(cssRule(css, ".oa-row:hover > .oa-row-hint")).toContain("300ms")
    expect(cssRule(css, ".oa-row:has(:focus-visible) > .oa-row-hint")).toContain("visibility: visible")
    const hint = cssRule(css, ".oa-row > .oa-row-hint")
    expect(hint).toContain("position: absolute")
    expect(hint).toContain("var(--_surface-2)")
  })
})
