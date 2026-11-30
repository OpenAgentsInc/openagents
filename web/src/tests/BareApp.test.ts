// @vitest-environment happy-dom
import { HtmlPlay } from "@effect/ui/html/testing"
import { Locator, TestHost } from "@effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import {
  BareApp,
  BareMsg,
  dispatchBareWorkerEvent,
  InterruptBareTurn,
  SubmitBarePrompt
} from "../client/BareApp.ts"

describe("BareApp (bare Coax + @effect/ui Neon chat & tool calls)", () => {
  it.effect("streams Neon thoughts, tool calls with expandable output, file reads, and replies", () =>
    Effect.gen(function* () {
      const submitted: Array<string> = []
      const testLayer = Layer.mergeAll(
        TestHost.layer(),
        SubmitBarePrompt.toLayer(({ text }) =>
          Effect.sync(() => {
            submitted.push(text.trim())
            return BareMsg.SubmitAck({ accepted: text.trim().length > 0 })
          })
        ),
        InterruptBareTurn.toLayer(() => Effect.void)
      )

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(BareApp, {})
        yield* play.expect(Locator.testId("bare-input")).toExist()
        yield* play.expect(Locator.testId("bare-input")).toHaveAttribute(
          "placeholder",
          "Message OpenAgents"
        )
        yield* play.expect(Locator.testId("bare-submit")).toHaveAttribute("aria-disabled", "true")

        // Type prompt and submit
        yield* play.type(Locator.testId("bare-input"), "Check git status")
        yield* play.expect(Locator.testId("bare-submit")).toHaveAttribute("aria-disabled", false)
        yield* play.click(Locator.testId("bare-submit"))

        assert.deepStrictEqual(submitted, ["Check git status"])
        yield* play.expect(Locator.testId("bare-input")).toHaveValue("")
        yield* play.expect(Locator.text("Check git status")).toExist()
        yield* play.expect(Locator.testId("bare-stop")).toExist()

        // Stream thought, running tool call, completed tool output, file view, and final reply
        dispatchBareWorkerEvent({ kind: "thought", text: "Checking repository status." })
        dispatchBareWorkerEvent({ kind: "ask", command: "git status --short", ticket: 1 })
        yield* play.expect(Locator.testId("bare-tool")).toHaveAttribute("data-tool-state", "running")

        dispatchBareWorkerEvent({
          kind: "command",
          command: "git status --short",
          exit: 0,
          timed_out: false,
          output: "M apps/desktop/main.swift"
        })
        yield* play.expect(Locator.testId("bare-tool")).toHaveAttribute("data-tool-state", "done")

        // Click tool row to expand output
        yield* play.click(Locator.text("git status --short"))
        yield* play.expect(Locator.text("M apps/desktop/main.swift")).toExist()

        dispatchBareWorkerEvent({ kind: "view", path: "apps/desktop/core.coax", found: true })
        dispatchBareWorkerEvent({ kind: "reply", text: "One modified file: `main.swift`." })
        dispatchBareWorkerEvent({ kind: "ended", ending: "finished", text: "" })

        yield* play.expect(Locator.text("One modified file:")).toExist()
        yield* play.expect(Locator.testId("bare-submit")).toExist()
      }).pipe(Effect.provide(testLayer))
    })
  )
})
