import { afterEach, describe, expect, it, vi } from "vitest"
import { PanelHeader } from "../src/PanelHeader.ts"
import { renderView, visibleText } from "./darklit-helpers.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

describe("PanelHeader (#14429, DESIGN-SYSTEM §5.9)", () => {
  it("renders a glyph, one word and a named close button", async () => {
    const html = await renderView((h) =>
      PanelHeader(h, { icon: "folder", title: "Files", onClose: { _tag: "Noop" }, titleId: "files-title" })
    )
    expect(html).toContain("<header")
    expect(html).toMatch(/<h2[^>]*id="files-title"[^>]*>Files<\/h2>/)
    expect(html).toMatch(/<button[^>]*aria-label="Close"/)
    expect(html.match(/<svg/g)).toHaveLength(2)
    expect(visibleText(html)).toBe("Files")
  })

  it("omits the close button when it cannot close, and takes a ring and a level", async () => {
    const html = await renderView((h) => PanelHeader(h, { ring: { state: "working" }, title: "Thread", level: 3 }))
    expect(html).not.toContain("<button")
    expect(html).toContain("<h3")
    expect(html).toContain('data-state="working"')
    expect(html).toContain('aria-hidden="true"')
  })

  it("warns when the title is more than one word", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    await renderView((h) => PanelHeader(h, { title: "Changed files" }))
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toContain("title has 2 words, the budget is 1")
  })
})
