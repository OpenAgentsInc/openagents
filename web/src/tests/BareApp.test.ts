// @vitest-environment happy-dom
import { HtmlPlay } from "@effect/ui/html/testing"
import { Locator, TestHost } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { BareApp, BareMsg, SubmitBarePrompt } from "../client/BareApp.ts"

describe("BareApp (bare Coax + @effect/ui desktop shell)", () => {
  it.effect("renders only the input bar and submit button, and submits cleanly through SubmitBarePrompt", () =>
    Effect.gen(function* () {
      const submitted: Array<string> = []
      const testLayer = Layer.mergeAll(
        TestHost.layer(),
        SubmitBarePrompt.toLayer(({ text }) =>
          Effect.sync(() => {
            submitted.push(text.trim())
            return BareMsg.SubmitAck({ accepted: text.trim().length > 0 })
          })
        )
      )

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(BareApp, {})
        yield* play.expect(Locator.testId("bare-input")).toExist()
        yield* play.expect(Locator.testId("bare-submit")).toExist()
        yield* play.expect(Locator.testId("bare-submit")).toHaveAttribute("aria-disabled", "true")

        // Whitespace-only input keeps submit disabled
        yield* play.type(Locator.testId("bare-input"), "   ")
        yield* play.expect(Locator.testId("bare-submit")).toHaveAttribute("aria-disabled", "true")

        // Non-empty input enables submit; clicking submits via Command and clears draft
        yield* play.type(Locator.testId("bare-input"), "build openagents")
        yield* play.expect(Locator.testId("bare-submit")).toHaveAttribute("aria-disabled", false)
        yield* play.click(Locator.testId("bare-submit"))

        assert.deepStrictEqual(submitted, ["build openagents"])
        yield* play.expect(Locator.testId("bare-input")).toHaveValue("")
        yield* play.expect(Locator.testId("bare-submit")).toHaveAttribute("aria-disabled", "true")
      }).pipe(Effect.provide(testLayer))
    })
  )
})
