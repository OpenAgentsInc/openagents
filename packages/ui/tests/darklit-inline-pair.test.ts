import { afterEach, describe, expect, it, vi } from "vitest"
import { InlinePair } from "../src/InlinePair.ts"
import { cssRule, darklitCss, renderView, visibleText } from "./darklit-helpers.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

describe("InlinePair (#14429, COMPONENT-LIBRARY §4.2)", () => {
  it("renders a bright thing and a muted value on one line", async () => {
    const html = await renderView((h) =>
      InlinePair(h, { primary: "Local models", muted: "run on your GPU at $0" })
    )
    expect(html).toContain('<span class="oa-inline-pair-primary">Local models</span>')
    expect(html).toContain('<span class="oa-inline-pair-muted">run on your GPU at $0</span>')
    expect(html).not.toContain("oa-inline-pair-separator")
    expect(visibleText(html)).toBe("Local models run on your GPU at $0")
  })

  it("renders at most one separator, hidden from assistive technology", async () => {
    const html = await renderView((h) =>
      InlinePair(h, { primary: "GitHub", muted: "@atlantispleb", separator: "·", size: "body" })
    )
    expect(html.match(/oa-inline-pair-separator/g)).toHaveLength(1)
    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain('data-size="body"')
    const alone = await renderView((h) => InlinePair(h, { primary: "GitHub", separator: "·" }))
    expect(alone).not.toContain("oa-inline-pair-separator")
  })

  it("warns in development when a part is over its word budget", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    await renderView((h) =>
      InlinePair(h, {
        primary: "A much too long primary",
        muted: "and a value that runs on for far too many words"
      })
    )
    expect(warn).toHaveBeenCalledTimes(2)
    expect(String(warn.mock.calls[0]?.[0])).toContain("primary has 5 words, the budget is 3")
    expect(String(warn.mock.calls[1]?.[0])).toContain("muted has 11 words, the budget is 6")
  })

  it("never logs word-budget warnings outside test runs (e.g. production browser)", async () => {
    const prevNodeEnv = process.env["NODE_ENV"]
    const prevVitest = process.env["VITEST"]
    process.env["NODE_ENV"] = "production"
    delete process.env["VITEST"]
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    try {
      await renderView((h) =>
        InlinePair(h, {
          primary: "Capital Push Q4 2026 User Project",
          muted: "Created project Capital Push Q4 2026 in production"
        })
      )
      expect(warn).not.toHaveBeenCalled()
    } finally {
      if (prevNodeEnv === undefined) delete process.env["NODE_ENV"]
      else process.env["NODE_ENV"] = prevNodeEnv
      if (prevVitest === undefined) delete process.env["VITEST"]
      else process.env["VITEST"] = prevVitest
    }
  })

  it("never wraps, truncates the muted part first, and uses tabular numbers", () => {
    const css = darklitCss()
    const root = cssRule(css, ".oa-inline-pair {")
    expect(root).toContain("white-space: nowrap")
    expect(root).toContain("font-variant-numeric: tabular-nums")
    expect(cssRule(css, ".oa-inline-pair-muted {")).toContain("flex: 0 9999 auto")
    expect(cssRule(css, ".oa-inline-pair-primary {")).toContain("font-weight: 450")
  })
})
