// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Option } from "effect"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { PsionicCodePage } from "../client/pages/PsionicCodePage.ts"
import { isSimpleDec14AllowedPath } from "../server/chatAuthGuard.ts"

describe("PsionicCodePage (/psionic-code)", () => {
  it("parses and allows the /psionic-code public route", () => {
    const parsed = Option.getOrThrow(AppRoute.parse("/psionic-code"))
    assert.strictEqual(parsed._tag, "PsionicCode")
    assert.strictEqual(AppRoute.print(AppRoute.PsionicCode()), "/psionic-code")
    assert.isTrue(isSimpleDec14AllowedPath("/psionic-code"))
    assert.isTrue(isSimpleDec14AllowedPath("/psionic-code/"))
  })

  it.effect("renders only the Matrix ASCII backdrop, teaser, and download/info links above the fold", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(PsionicCodePage, {})
      yield* TestHost.settle

      yield* play.expect(Locator.testId("psionic-code-page")).toExist()
      yield* play.expect(Locator.testId("psionic-code-matrix")).toExist()
      yield* play.expect(Locator.testId("psi-title")).toHaveText("Psionic Code")
      yield* play
        .expect(Locator.testId("psi-teaser"))
        .toHaveText("Terminal coding agent for cloud and local Apple Silicon models.")

      yield* play.expect(Locator.testId("psi-download-link")).toHaveText("Download")
      yield* play.expect(Locator.testId("psi-download-link")).toHaveAttribute("href", "/download")

      yield* play.expect(Locator.testId("psi-docs-link")).toHaveText("Documentation")
      yield* play.expect(Locator.testId("psi-docs-link")).toHaveAttribute("href", "/docs/psionic-code")

      yield* play.expect(Locator.testId("psi-cli-link")).toHaveText("CLI reference")
      yield* play
        .expect(Locator.testId("psi-cli-link"))
        .toHaveAttribute("href", "/docs/psionic-code/cli-and-tui-reference")

      yield* play.expect(Locator.testId("psi-changelog-link")).toHaveText("Changelog")
      yield* play
        .expect(Locator.testId("psi-changelog-link"))
        .toHaveAttribute("href", "/psionic-code/changelog")

      yield* play.expect(Locator.testId("psi-github-link")).toHaveText("GitHub")
      yield* play
        .expect(Locator.testId("psi-github-link"))
        .toHaveAttribute("href", "https://github.com/OpenAgentsInc/openagents/tree/main/apps/psionic-code")
    }).pipe(Effect.provide(TestHost.layer()))
  )
})
