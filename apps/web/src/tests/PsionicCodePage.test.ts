// @vitest-environment happy-dom
import { assert, describe, it } from "@effect/vitest"
import { Effect, Option } from "effect"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { ChangelogPage } from "../client/pages/ChangelogPage.ts"
import { PsionicCodeMinimalPage, PsionicCodePage } from "../client/pages/PsionicCodePage.ts"
import { PUBLIC_PAGES, buildPublicPageHtml } from "../server/AgentReadyData.ts"
import { isSimpleDec14AllowedPath } from "../server/chatAuthGuard.ts"

describe("PsionicCodePage (/psionic-code) & /psionic-code/changelog", () => {
  it("parses and allows the /psionic-code and changelog public routes", () => {
    const parsed = Option.getOrThrow(AppRoute.parse("/psionic-code"))
    assert.strictEqual(parsed._tag, "PsionicCode")
    assert.strictEqual(AppRoute.print(AppRoute.PsionicCode()), "/psionic-code")
    assert.isTrue(isSimpleDec14AllowedPath("/psionic-code"))
    assert.isTrue(isSimpleDec14AllowedPath("/psionic-code/"))

    const minimal = Option.getOrThrow(AppRoute.parse("/psionic-code/minimal"))
    assert.strictEqual(minimal._tag, "PsionicCodeMinimal")
    assert.strictEqual(AppRoute.print(AppRoute.PsionicCodeMinimal()), "/psionic-code/minimal")
    assert.isTrue(isSimpleDec14AllowedPath("/psionic-code/minimal"))
    assert.isTrue(isSimpleDec14AllowedPath("/psionic-code/minimal/"))

    const psiChangelog = Option.getOrThrow(AppRoute.parse("/psionic-code/changelog"))
    assert.strictEqual(psiChangelog._tag, "PsionicCodeChangelog")
    assert.strictEqual(AppRoute.print(AppRoute.PsionicCodeChangelog()), "/psionic-code/changelog")
    assert.isTrue(isSimpleDec14AllowedPath("/psionic-code/changelog"))

    const altChangelog = Option.getOrThrow(AppRoute.parse("/changelog/psionic-code"))
    assert.strictEqual(altChangelog._tag, "ChangelogPsionicCode")
    assert.strictEqual(AppRoute.print(AppRoute.ChangelogPsionicCode()), "/changelog/psionic-code")
    assert.isTrue(isSimpleDec14AllowedPath("/changelog/psionic-code"))
  })

  it("aligns the docs header and footer max-width (1240px) with .oa-docs-shell", () => {
    const page = PUBLIC_PAGES.find((p) => p.path === "/docs/psionic-code")
    assert.isDefined(page)
    const html = buildPublicPageHtml(page!, "https://openagents.com")
    assert.include(
      html,
      'body[data-layout="docs"] .oa-site-header, body[data-layout="docs"] .oa-site-footer-inner { max-width: 1240px; }'
    )
  })

  it.effect("renders only the Matrix ASCII backdrop, teaser, and download/info links above the fold", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(PsionicCodePage, {})
      yield* TestHost.settle

      yield* play.expect(Locator.testId("psionic-code-page")).toExist()
      yield* play.expect(Locator.testId("psionic-code-matrix")).toExist()
      yield* play.expect(Locator.testId("psi-frame-kranox")).toExist()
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

  it.effect("renders /psionic-code/minimal with pure void (no Matrix backdrop), corner brackets, and minimal links", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(PsionicCodeMinimalPage, {})
      yield* TestHost.settle

      yield* play.expect(Locator.testId("psionic-code-minimal-page")).toExist()
      yield* play.expect(Locator.testId("psionic-code-matrix")).toBeAbsent()
      yield* play.expect(Locator.testId("psi-min-frame-corners")).toExist()
      yield* play.expect(Locator.testId("psi-min-title")).toHaveText("Psionic Code")
      yield* play
        .expect(Locator.testId("psi-min-teaser"))
        .toHaveText("Cloud and local terminal coding agent.")
      yield* play.expect(Locator.testId("psi-min-download-link")).toHaveAttribute("href", "/download")
      yield* play.expect(Locator.testId("psi-min-docs-link")).toHaveAttribute("href", "/docs/psionic-code")
      yield* play
        .expect(Locator.testId("psi-min-changelog-link"))
        .toHaveAttribute("href", "/psionic-code/changelog")
    }).pipe(Effect.provide(TestHost.layer()))
  )

  it.effect("renders the Psionic Code changelog page cleanly", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(ChangelogPage, { product: "psionic-code" })
      yield* TestHost.settle

      yield* play.expect(Locator.testId("psionic-code-changelog-page")).toExist()
      yield* play.expect(Locator.testId("changelog-title")).toHaveText("Psionic Code Changelog")
      assert.include(play.root.text(), "v0.1.18")
      assert.include(play.root.text(), "v0.1.1")
    }).pipe(Effect.provide(TestHost.layer()))
  )
})
