import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { afterEach, describe, expect, it, vi } from "vitest"
import { visibleText } from "../src/library/story.ts"
import { ViewDock, type ViewDockItems } from "../src/ViewDock.ts"
import { cssRule, darklitCss, renderView } from "./darklit-helpers.ts"

afterEach(() => {
  vi.restoreAllMocks()
})

const View = Schema.Literals(["thread", "structure", "changes"])
const Message = UiSchema.TaggedEnum({ Picked: { value: View } })
const Harness = Html.component({
  name: "ViewDockHarness",
  props: Schema.Struct({}),
  model: Schema.Struct({ value: View }),
  message: Message,
  restore: false
}).make({
  init: () => ({ value: "thread" as const }),
  update: { Picked: ($, { value }) => $.evolve({ value }) },
  view: (h, model) =>
    ViewDock(h, {
      label: "Views",
      items: [
        { value: "thread", icon: "message-square", label: "Thread", describedBy: "hint-thread" },
        { value: "structure", icon: "list-checks", label: "Structure" },
        { value: "changes", icon: "git-diff", label: "Changes" }
      ],
      value: model.value,
      onSelect: (value) => Message.Picked({ value }),
      testId: "dock"
    })
})

describe("ViewDock (#14429, COMPONENT-LIBRARY §4.25)", () => {
  it("is a named tablist of icon-only tiles with one inverted", async () => {
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Harness, {}))
    expect(html).toContain('role="tablist"')
    expect(html).toContain('aria-label="Views"')
    expect(html.match(/role="tab"/g)).toHaveLength(3)
    expect(html.match(/class="oa-glyph-tile"/g)).toHaveLength(3)
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1)
    expect(html).toContain('aria-label="Structure"')
    expect(html).toContain('aria-describedby="hint-thread"')
    expect(visibleText(html)).toBe("")
  })

  it("switches on click and moves focus with the arrow keys without switching", async () => {
    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})
        yield* play.click(Locator.testId("dock-structure"))
        yield* play.expect(Locator.testId("dock-structure")).toHaveAttribute("aria-selected", "true")
        yield* play.expect(Locator.testId("dock-structure")).toHaveAttribute("aria-selected", "true")
        yield* play.expect(Locator.attr("aria-selected", "true")).toHaveCount(1)
        yield* play.focus(Locator.testId("dock-structure"))
        yield* play.keydown(Locator.testId("dock-structure"), "ArrowRight")
        yield* play.expect(Locator.testId("dock-changes")).toBeFocused()
        yield* play.expect(Locator.testId("dock-structure")).toHaveAttribute("aria-selected", "true")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("shows at most 6 tiles and warns about a seventh", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    const seven = Array.from({ length: 7 }, (_, i) => ({
      value: `v${i}`,
      icon: "folder" as const,
      label: `View ${i}`
    })) as unknown as ViewDockItems
    const html = await renderView((h) =>
      ViewDock(h, { label: "Views", items: seven, value: "v0", onSelect: () => ({ _tag: "Noop" as const }) })
    )
    expect(html.match(/role="tab"/g)).toHaveLength(6)
    expect(String(warn.mock.calls[0]?.[0])).toContain("has 7 tiles, the limit is 6")
  })

  it("sets tiles 8px apart and inverts the open view", () => {
    const css = darklitCss()
    expect(cssRule(css, ".oa-view-dock {")).toContain("gap: 8px")
    const active = cssRule(css, '.oa-view-dock > .oa-glyph-tile[aria-selected="true"],')
    expect(active).toContain("background: var(--_ink-primary)")
    expect(active).toContain("color: var(--_ink-inverse)")
  })
})
