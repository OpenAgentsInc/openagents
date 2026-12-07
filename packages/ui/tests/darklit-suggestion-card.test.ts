import { afterEach, describe, expect, it, vi } from "vitest"
import { visibleText } from "../src/library/story.ts"
import { SuggestionCard, SuggestionStack } from "../src/SuggestionCard.ts"
import { cssRule, darklitCss, renderView } from "./darklit-helpers.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

const noop = { _tag: "Noop" } as const
const card = (id: string, extra?: { loading?: boolean; leaving?: boolean }) => ({
  id,
  title: `Suggestion ${id}`,
  body: "One line that says why.",
  onOpen: noop,
  onDismiss: noop,
  ...extra
})

describe("SuggestionCard (#14429, COMPONENT-LIBRARY §4.26)", () => {
  it("renders dismiss, a title, a chevron and one line, in that order", async () => {
    const html = await renderView((h) =>
      SuggestionCard(h, {
        title: "Fix the failing login test",
        body: "One test in auth has failed since the last merge.",
        onOpen: noop,
        onDismiss: noop
      })
    )
    expect(html.match(/<button/g)).toHaveLength(2)
    const dismiss = html.indexOf('aria-label="Dismiss"')
    const title = html.indexOf("oa-suggestion-card-title")
    const chevron = html.indexOf("oa-suggestion-card-chevron")
    const body = html.indexOf("oa-suggestion-card-body")
    expect(dismiss).toBeGreaterThan(-1)
    expect(dismiss).toBeLessThan(title)
    expect(title).toBeLessThan(chevron)
    expect(chevron).toBeLessThan(body)
    expect(visibleText(html)).toBe("Fix the failing login test One test in auth has failed since the last merge.")
  })

  it("arrives as a skeleton with no content and no controls", async () => {
    const html = await renderView((h) =>
      SuggestionCard(h, { title: "Later", loading: true, onOpen: noop, onDismiss: noop })
    )
    expect(html).toContain('data-loading="true"')
    expect(html).toContain('aria-busy="true"')
    expect(html).not.toContain("<button")
    expect(visibleText(html)).toBe("")
  })

  it("marks a dismissed card as leaving", async () => {
    const html = await renderView((h) =>
      SuggestionCard(h, { title: "Gone", leaving: true, onOpen: noop, onDismiss: noop })
    )
    expect(html).toContain('data-leaving="true"')
  })

  it("warns when the title or body is over budget", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    await renderView((h) =>
      SuggestionCard(h, {
        title: "This suggestion title has far too many words in it",
        body: "And the body goes on and on with far more than sixteen words, which is the most a suggestion may say.",
        onOpen: noop,
        onDismiss: noop
      })
    )
    expect(String(warn.mock.calls[0]?.[0])).toContain("title has 10 words, the budget is 8")
    expect(String(warn.mock.calls[1]?.[0])).toContain("the budget is 16")
  })
})

describe("SuggestionStack (#14429, DESIGN-SYSTEM §5.11)", () => {
  it("names its source and shows at most 4 cards", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const html = await renderView((h) =>
      SuggestionStack(h, {
        source: "From this repo",
        cards: [card("a"), card("b"), card("c"), card("d"), card("e")]
      })
    )
    expect(html).toMatch(/<section[^>]*aria-label="From this repo"/)
    expect(html).toContain('<p class="oa-suggestions-source">From this repo</p>')
    expect(html.match(/class="oa-suggestions-item"/g)).toHaveLength(4)
    expect(html).not.toContain("Suggestion e")
    expect(String(warn.mock.calls[0]?.[0])).toContain("has 5 cards, at most 4 show")
  })

  it("renders nothing when empty, and collapses a leaving card's row", async () => {
    const empty = await renderView((h) => SuggestionStack(h, { source: "From this repo", cards: [] }))
    expect(empty).not.toContain("oa-suggestions")
    const html = await renderView((h) =>
      SuggestionStack(h, { source: "From this repo", cards: [card("a", { leaving: true }), card("b")] })
    )
    expect(html.match(/class="oa-suggestions-item" data-leaving="true"/g)).toHaveLength(1)
  })

  it("warns when the source is over 3 words", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    await renderView((h) => SuggestionStack(h, { source: "From the repository you opened", cards: [card("a")] }))
    expect(String(warn.mock.calls[0]?.[0])).toContain("source has 5 words, the budget is 3")
  })

  it("is surface-1 with a 12px radius and no border, and closes in 220ms", () => {
    const all = darklitCss()
    const css = all.slice(all.indexOf("SuggestionCard and SuggestionStack"))
    const rule = cssRule(css, ".oa-suggestion-card {")
    expect(rule).toContain("background: var(--_surface-1)")
    expect(rule).toContain("border-radius: var(--_radius-card)")
    expect(rule).not.toMatch(/^\s*border:/m)
    expect(rule).not.toContain("box-shadow")
    expect(cssRule(css, '.oa-suggestion-card[data-loading="true"]')).toContain("background: var(--_surface-2)")
    expect(cssRule(css, ".oa-suggestions-item {")).toContain("grid-template-rows var(--_dur-base) var(--_ease)")
    expect(cssRule(css, '.oa-suggestions-item[data-leaving="true"] {')).toContain("grid-template-rows: 0fr")
  })
})
