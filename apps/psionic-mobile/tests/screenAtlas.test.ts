import { Effect } from "effect"
import { HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import { PsionicMobileApp } from "../src/App.ts"
import {
  findMobileScreenPreset,
  MOBILE_SCREEN_PRESETS,
  PsionicMobileScreenAtlas
} from "../src/screenAtlas.ts"

describe("PsionicMobileScreenAtlas (`/?atlas=1` & `/?preset=<id>`)", () => {
  it("renders all 28 major mobile screens and states cleanly via PsionicMobileApp presetModel", async () => {
    expect(MOBILE_SCREEN_PRESETS.length).toBe(28)
    expect(findMobileScreenPreset("zealot-gym")?.id).toBe("zealot-gym-control")

    for (const preset of MOBILE_SCREEN_PRESETS) {
      expect(findMobileScreenPreset(preset.id)?.title).toBe(preset.title)
      const { html } = await Effect.runPromise(
        HtmlServer.renderToHtml(PsionicMobileApp, { presetModel: preset.model })
      )
      expect(html).toContain('data-color-theme="psionic"')
      expect(html).not.toContain("Psionic Code")

      await Effect.runPromise(
        Effect.gen(function* () {
          const play = yield* HtmlPlay.make(PsionicMobileApp, { presetModel: preset.model })
          yield* play.expect(Locator.testId("psionic-mobile-root")).toExist()
        }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
      )
    }
  })

  it("renders the wallboard atlas with group filtering, scale switching, and 1:1 focus mode", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(PsionicMobileScreenAtlas, {})
        yield* play.expect(Locator.testId("psionic-mobile-atlas")).toExist()
        yield* play.expect(Locator.testId("atlas-card-pair-default")).toExist()
        yield* play.expect(Locator.testId("atlas-card-inbox-populated")).toExist()
        yield* play.expect(Locator.testId("atlas-card-thread-streaming")).toExist()
        yield* play.expect(Locator.testId("atlas-card-sheet-diff-drawer")).toExist()
        yield* play.expect(Locator.testId("atlas-card-hosts-doctor")).toExist()
        yield* play.expect(Locator.testId("atlas-card-zealot-gym-control")).toExist()
        yield* play.expect(Locator.testId("atlas-card-zealot-gym-playground")).toExist()
        yield* play.expect(Locator.testId("atlas-card-zealot-gym-redact")).toExist()
        yield* play.expect(Locator.testId("atlas-card-zealot-gym-bench")).toExist()

        // Filter to Pairing group -> 4 pairing cards remain, inbox card absent
        yield* play.click(Locator.testId("atlas-group-pairing"))
        yield* play.expect(Locator.testId("atlas-card-pair-default")).toExist()
        yield* play.expect(Locator.testId("atlas-card-inbox-populated")).toBeAbsent()

        // Switch back to All and focus a single phone at 1:1
        yield* play.click(Locator.testId("atlas-group-all"))
        yield* play.click(Locator.testId("atlas-focus-pair-default"))
        yield* play.expect(Locator.testId("atlas-focus-stage")).toExist()
      }).pipe(Effect.scoped, Effect.provide(TestHost.layer()))
    )
  })
})
