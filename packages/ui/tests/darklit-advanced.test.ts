import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import { Advanced } from "../src/Advanced.ts"
import { cssRule, darklitCss } from "./darklit-helpers.ts"

describe("Advanced (#14429, DESIGN-SYSTEM §5.5)", () => {
  const Message = UiSchema.TaggedEnum({ Toggled: { open: Schema.Boolean } })
  const Harness = Html.component({
    name: "AdvancedHarness",
    props: Schema.Struct({}),
    model: Schema.Struct({ open: Schema.Boolean }),
    message: Message,
    restore: false
  }).make({
    init: () => ({ open: false }),
    update: { Toggled: ($, { open }) => $.evolve({ open }) },
    view: (h, model) =>
      Advanced(h, {
        open: model.open,
        onOpenChange: (open) => Message.Toggled({ open }),
        testId: "advanced",
        children: h.div.attr("data-testid", "advanced-body").children("OTLP endpoint")
      })
  })

  it("is closed at rest behind one word", async () => {
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Harness, {}))
    expect(html).toContain("data-closed")
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain("<span>Advanced</span>")
  })

  it("opens from its button and exposes the state", async () => {
    await Effect.runPromise(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Harness, {})
        yield* play.expect(Locator.testId("advanced")).toHaveAttribute("data-closed", "")
        yield* play.click(Locator.className("oa-advanced-trigger"))
        yield* play.expect(Locator.testId("advanced")).toHaveAttribute("data-open", "")
        yield* play.expect(Locator.className("oa-advanced-trigger")).toHaveAttribute("aria-expanded", "true")
        yield* play.expect(Locator.testId("advanced-body")).toHaveText("OTLP endpoint")
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })

  it("turns its chevron in 220ms and holds still under reduced motion", () => {
    const css = darklitCss()
    expect(cssRule(css, ".oa-advanced-chevron {")).toContain("var(--_dur-base) var(--_ease)")
    expect(cssRule(css, ".oa-advanced[data-open] .oa-advanced-chevron")).toContain("rotate(90deg)")
    const reduced = css.slice(css.indexOf(".oa-advanced-panel {"))
    expect(reduced).toContain("prefers-reduced-motion: reduce")
  })
})
