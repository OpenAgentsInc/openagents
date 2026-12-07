import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it, vi } from "vitest"
import { WordSwitcher, type WordSwitcherWords } from "../src/WordSwitcher.ts"
import { cssRule, darklitCss, renderView, visibleText } from "./darklit-helpers.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

const Mode = Schema.Literals(["text", "voice", "canvas"])
const Message = UiSchema.TaggedEnum({ Picked: { value: Mode } })
const Harness = Html.component({
  name: "WordSwitcherHarness",
  props: Schema.Struct({}),
  model: Schema.Struct({ value: Mode }),
  message: Message,
  restore: false
}).make({
  init: () => ({ value: "text" as const }),
  update: { Picked: ($, { value }) => $.evolve({ value }) },
  view: (h, model) =>
    WordSwitcher(h, {
      label: "Input",
      words: [
        { value: "text", word: "Text" },
        { value: "voice", word: "Voice" },
        { value: "canvas", word: "Canvas" }
      ],
      value: model.value,
      onSelect: (value) => Message.Picked({ value }),
      testId: "ws"
    })
})

describe("WordSwitcher (#14429, COMPONENT-LIBRARY §4.7)", () => {
  it("is a named tablist of one-word tabs with one selected", async () => {
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Harness, {}))
    expect(html).toContain('role="tablist"')
    expect(html).toContain('aria-label="Input"')
    expect(html.match(/role="tab"/g)).toHaveLength(3)
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1)
    expect(html).not.toContain("aria-controls")
    expect(visibleText(html)).toBe("Text Voice Canvas")
  })

  it("selects on click and moves with the arrow keys", async () => {
    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})
        yield* play.click(Locator.testId("ws-voice"))
        yield* play.expect(Locator.testId("ws-voice")).toHaveAttribute("aria-selected", "true")
        yield* play.expect(Locator.testId("ws-text")).toHaveAttribute("aria-selected", "false")
        yield* play.expect(Locator.testId("ws-voice")).toHaveAttribute("tabindex", "0")
        yield* play.expect(Locator.testId("ws-text")).toHaveAttribute("tabindex", "-1")
        yield* play.focus(Locator.testId("ws-voice"))
        yield* play.keydown(Locator.testId("ws-voice"), "ArrowRight")
        yield* play.expect(Locator.testId("ws-canvas")).toBeFocused()
        yield* play.keydown(Locator.testId("ws-canvas"), "ArrowLeft")
        yield* play.expect(Locator.testId("ws-voice")).toBeFocused()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("renders at most 3 words and warns about limits and budgets", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const four = [
      { value: "a", word: "One" },
      { value: "b", word: "Two" },
      { value: "c", word: "Three" },
      { value: "d", word: "Four more" }
    ] as unknown as WordSwitcherWords
    const html = await renderView((h) =>
      WordSwitcher(h, { label: "Mode", words: four, value: "a", onSelect: () => ({ _tag: "Noop" as const }) })
    )
    expect(html.match(/role="tab"/g)).toHaveLength(3)
    expect(String(warn.mock.calls[0]?.[0])).toContain("takes 2 or 3 words, got 4")
    await renderView((h) =>
      WordSwitcher(h, {
        label: "Mode",
        words: [{ value: "a", word: "Plain text" }, { value: "b", word: "Voice" }],
        value: "a",
        onSelect: () => ({ _tag: "Noop" as const })
      })
    )
    expect(String(warn.mock.calls[1]?.[0])).toContain("word has 2 words, the budget is 1")
  })

  it("sets words 20px apart, bright when selected and faint otherwise", () => {
    const css = darklitCss()
    const root = cssRule(css, ".oa-word-switcher {")
    expect(root).toContain("gap: 20px")
    expect(root).toContain("color: var(--_ink-faint)")
    expect(cssRule(css, '.oa-word-switcher-word[aria-selected="true"],')).toContain("color: var(--_ink-primary)")
  })
})
