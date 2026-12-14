import { Effect, Layer, Schema } from "effect"
import { TestClock } from "effect/testing"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { UiSchema } from "effect/ui"
import { describe, expect, it } from "vitest"
import { Button } from "../Button.ts"
import { Reasoning } from "./Reasoning.ts"

const renderReasoningHtml = async (props: {
  readonly text: string
  readonly streaming: boolean
  readonly durationSeconds?: number | undefined
  readonly defaultOpen?: boolean | undefined
}): Promise<string> => (await Effect.runPromise(HtmlServer.renderToHtml(Reasoning, props))).html

describe("Reasoning expanded streaming + 2s delayed fade-collapse", () => {
  it("mounts ready while streaming without showing a vertical rail until reasoning text arrives", async () => {
    const html = await renderReasoningHtml({
      text: "",
      streaming: true
    })
    expect(html).toContain("Thinking")
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain('data-slot="reasoning-panel"')
    expect(html).toContain('data-open="true"')
    expect(html).toContain('data-streaming="true"')
    expect(html).not.toContain('data-slot="trace-collapsible-content-inner"')

    const emptyDone = await renderReasoningHtml({
      text: "",
      streaming: false
    })
    expect(emptyDone).not.toContain("ai-reasoning")
    expect(emptyDone).not.toContain("Thought")
  })

  it("expands automatically while streaming with no single-line ticker", async () => {
    const html = await renderReasoningHtml({
      text: "Checking open issues\nacross openagents and psionic repositories.",
      streaming: true
    })
    expect(html).toContain("Thinking")
    expect(html).not.toContain('data-slot="reasoning-ticker"')
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain('data-slot="reasoning-panel"')
    expect(html).toContain('data-open="true"')
    expect(html).toContain("oa-reasoning-prose")
  })

  it("renders collapsed by default for historical completed messages", async () => {
    const html = await renderReasoningHtml({
      text: "Completed reasoning pass.",
      streaming: false,
      durationSeconds: 3
    })
    expect(html).toContain("Thought")
    expect(html).toContain("3s")
    expect(html).not.toContain('data-slot="reasoning-ticker"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('data-open="false"')
    expect(html).toContain('data-streaming="false"')
  })

  it("holds open for 2 seconds after streaming finishes, then smoothly collapses", async () => {
    const Msg = UiSchema.TaggedEnum({ Finish: {} })
    const Harness = Html.component({
      name: "ReasoningAutoCollapseHarness",
      props: Schema.Struct({}),
      model: Schema.Struct({ streaming: Schema.Boolean }),
      message: Msg
    }).make({
      init: () => ({ streaming: true }),
      update: {
        Finish: ($) => $.evolve({ streaming: false })
      },
      view: (h, model) =>
        h.div.children(
          Button(h, {
            variant: "ghost",
            size: "xs",
            attrs: { "data-testid": "finish-thinking" },
            onClick: Msg.Finish(),
            children: "Finish"
          }),
          Reasoning(h, {
            key: "live-reasoning",
            props: {
              text: "Evaluating options and verifying the plan.",
              streaming: model.streaming,
              durationSeconds: 2
            }
          })
        )
    })

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(Harness, {})
          yield* play
            .expect(Locator.testId("ai-reasoning"))
            .toHaveAttribute("data-open", "true")

          // Thinking finishes: must stay open during the 2-second pause
          yield* play.click(Locator.testId("finish-thinking"))
          yield* TestClock.adjust("1500 millis")
          yield* play
            .expect(Locator.testId("ai-reasoning"))
            .toHaveAttribute("data-open", "true")

          // After 2 full seconds: fades and collapses automatically
          yield* TestClock.adjust("600 millis")
          yield* play
            .expect(Locator.testId("ai-reasoning"))
            .toHaveAttribute("data-open", "false")
        })
      ).pipe(Effect.provide(Layer.merge(TestHost.layer(), TestClock.layer())))
    )
  })
})
