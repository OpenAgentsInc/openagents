import { Effect, Schema } from "effect"
import { TestClock } from "effect/testing"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  HINT_HOVER_DELAY_MS,
  HINT_LONG_PRESS_MS,
  HintTiles,
  type HintTilesProps,
  HintTriad
} from "../src/HintTriad.ts"
import { cssRule, darklitCss, renderView, visibleText } from "./darklit-helpers.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

const props: HintTilesProps = {
  label: "Views",
  testId: "ht",
  items: [
    { id: "a", icon: "layers", name: "Projects", sentence: "Group threads that share a repo." },
    { id: "b", icon: "folder", name: "Files", sentence: "Browse what the agent changed." },
    { id: "c", icon: "terminal", name: "Terminal", sentence: "Run a command in the workspace." }
  ]
}

const selected: Array<string> = []
const Harness = Html.component({
  name: "HintTilesHarness",
  props: Schema.Struct({}),
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({ Selected: { id: Schema.String } }),
  restore: false
}).make({
  init: () => ({}),
  update: {
    Selected: ($, { id }) => {
      selected.push(id)
      return $.model
    }
  },
  view: (h) =>
    HintTiles(h, {
      props,
      onEmit: { Selected: ({ id }) => ({ _tag: "Selected" as const, id }) }
    })
})

const tile = (id: string) => Locator.testId(`ht-tile-${id}`)
const hint = (id: string) => Locator.testId(`ht-hint-${id}`)
const mouse = { pointerType: "mouse" }
const touch = { pointerType: "touch" }

const run = <A>(body: (play: HtmlPlay.HtmlPlay<any, any, any, any>) => Effect.Effect<A, any, any>) =>
  Effect.runPromise(
    Effect.gen(function*() {
      const play = yield* HtmlPlay.make(Harness, {})
      return yield* body(play)
    }).pipe(
      Effect.scoped,
      Effect.provide(TestHost.layer()),
      Effect.provide(TestClock.layer())
    ) as Effect.Effect<A>
  )

describe("HintTriad (#14429, COMPONENT-LIBRARY §4.5)", () => {
  it("renders a tile, a name and one sentence as a tooltip", async () => {
    const html = await renderView((h) =>
      HintTriad(h, { id: "hint-x", icon: "layers", name: "Projects", sentence: "Group threads that share a repo.", open: true })
    )
    expect(html).toContain('id="hint-x"')
    expect(html).toContain('role="tooltip"')
    expect(html).toContain('data-open="true"')
    expect(html).toContain('data-static="true"')
    expect(html).toContain('<strong class="oa-hint-name">Projects</strong>')
    expect(visibleText(html)).toBe("Projects Group threads that share a repo.")
  })

  it("warns when the name or the sentence is over budget", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    await renderView((h) =>
      HintTriad(h, {
        id: "hint-y",
        name: "Three word name",
        sentence: "This sentence has many more words than a hint on focus is ever allowed to show.",
        open: false
      })
    )
    expect(warn).toHaveBeenCalledTimes(2)
    expect(String(warn.mock.calls[0]?.[0])).toContain("name has 3 words, the budget is 2")
    expect(String(warn.mock.calls[1]?.[0])).toContain("the budget is 12")
  })

  it("is 12px, 20ch wide and 3 lines, fades in 140ms, and stays described when closed", () => {
    const css = darklitCss()
    const root = cssRule(css, ".oa-hint {")
    expect(root).toContain("minmax(0, 20ch)")
    expect(root).toContain("font-size: var(--_text-micro)")
    expect(root).toContain("opacity var(--_dur-fast) var(--_ease)")
    expect(cssRule(css, ".oa-hint-sentence {")).toContain("line-clamp: 3")
    const closed = cssRule(css, '.oa-hint[data-open="false"]')
    expect(closed).toContain("visibility: hidden")
    expect(closed).not.toContain("display: none")
  })
})

describe("HintTiles (#14429, DESIGN-SYSTEM §5.8)", () => {
  it("names every tile and points it at its hint, with all hints closed at rest", async () => {
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Harness, {}))
    expect(html).toContain('role="group"')
    expect(html).toContain('aria-label="Views"')
    for (const id of ["a", "b", "c"]) {
      expect(html).toContain(`aria-describedby="ht-hint-${id}"`)
      expect(html).toContain(`id="ht-hint-${id}"`)
    }
    expect(html.match(/data-open="false"/g)).toHaveLength(3)
    expect(html).toContain('aria-label="Projects"')
  })

  it("shows a hint after 300ms of hover, not before, and hides it on leave", () =>
    run((play) =>
      Effect.gen(function*() {
        yield* play.fire(tile("a"), "pointerenter", mouse)
        yield* TestClock.adjust(HINT_HOVER_DELAY_MS - 1)
        yield* play.expect(hint("a")).toHaveAttribute("data-open", "false")
        yield* TestClock.adjust(1)
        yield* play.expect(hint("a")).toHaveAttribute("data-open", "true")
        yield* play.fire(tile("a"), "pointerleave", mouse)
        yield* play.expect(hint("a")).toHaveAttribute("data-open", "false")
      })
    ))

  it("cancels a pending hint when the pointer leaves early", () =>
    run((play) =>
      Effect.gen(function*() {
        yield* play.fire(tile("a"), "pointerenter", mouse)
        yield* TestClock.adjust(200)
        yield* play.fire(tile("a"), "pointerleave", mouse)
        yield* TestClock.adjust(500)
        yield* play.expect(hint("a")).toHaveAttribute("data-open", "false")
      })
    ))

  it("shows a hint at once on keyboard focus and hides it on blur or Escape", () =>
    run((play) =>
      Effect.gen(function*() {
        yield* play.fire(tile("b"), "focus", { focusVisible: true })
        yield* play.expect(hint("b")).toHaveAttribute("data-open", "true")
        yield* play.keydown(tile("b"), "Escape")
        yield* play.expect(hint("b")).toHaveAttribute("data-open", "false")
        yield* play.fire(tile("b"), "blur", {})
        yield* play.fire(tile("c"), "focus", { focusVisible: true })
        yield* play.expect(hint("c")).toHaveAttribute("data-open", "true")
        yield* play.fire(tile("c"), "blur", {})
        yield* play.expect(hint("c")).toHaveAttribute("data-open", "false")
        // Focus from a mouse press does not open a hint.
        yield* play.fire(tile("a"), "focus", { focusVisible: false })
        yield* play.expectIgnored()
        yield* play.expect(hint("a")).toHaveAttribute("data-open", "false")
      })
    ))

  it("shows one hint at a time", () =>
    run((play) =>
      Effect.gen(function*() {
        yield* play.fire(tile("a"), "focus", { focusVisible: true })
        yield* play.fire(tile("b"), "pointerenter", mouse)
        yield* TestClock.adjust(HINT_HOVER_DELAY_MS)
        yield* play.expect(hint("b")).toHaveAttribute("data-open", "true")
        yield* play.expect(hint("a")).toHaveAttribute("data-open", "false")
        // Leaving the hovered tile gives the hint back to the focused one.
        yield* play.fire(tile("b"), "pointerleave", mouse)
        yield* play.expect(hint("a")).toHaveAttribute("data-open", "true")
        yield* play.expect(hint("b")).toHaveAttribute("data-open", "false")
      })
    ))

  it("shows a hint on long press, and that press does not select", () =>
    run((play) =>
      Effect.gen(function*() {
        selected.length = 0
        yield* play.fire(tile("c"), "pointerdown", touch)
        yield* TestClock.adjust(HINT_LONG_PRESS_MS)
        yield* play.expect(hint("c")).toHaveAttribute("data-open", "true")
        yield* play.fire(tile("c"), "pointerup", touch)
        yield* play.click(tile("c"))
        expect(selected).toEqual([])
        yield* play.expect(hint("c")).toHaveAttribute("data-open", "true")
        // A short tap selects and shows no hint.
        yield* play.fire(tile("a"), "pointerdown", touch)
        yield* TestClock.adjust(100)
        yield* play.fire(tile("a"), "pointerup", touch)
        yield* play.click(tile("a"))
        expect(selected).toEqual(["a"])
        yield* TestClock.adjust(1000)
        yield* play.expect(hint("a")).toHaveAttribute("data-open", "false")
        yield* play.expect(hint("c")).toHaveAttribute("data-open", "false")
      })
    ))
})
