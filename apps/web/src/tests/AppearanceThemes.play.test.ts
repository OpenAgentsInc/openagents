// @vitest-environment happy-dom
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { SettingsPage } from "../client/pages/SettingsPage.ts"
import { BriefingsQueriesSsr } from "../client/queries/BriefingQueries.ts"
import { BrowserSessionQueriesSsr } from "../client/queries/BrowserSessionQueries.ts"
import { ConsumerAppsQueriesSsr } from "../client/queries/ConsumerAppQueries.ts"
import {
  DiagnosticsQuery,
  UpdateOtlpConfigCommand
} from "../client/queries/DiagnosticsQueries.ts"
import { MobilePushQueriesSsr } from "../client/queries/MobilePushQueries.ts"
import { ProviderAccountQueriesSsr } from "../client/queries/ProviderAccountQueries.ts"
import { RuntimeQueriesSsr } from "../client/queries/RuntimeQueries.ts"
import { SovereignIdentityQueriesSsr } from "../client/queries/SovereignIdentityQueries.ts"
import { EMPTY_DIAGNOSTICS_SNAPSHOT } from "@openagentsinc/shared/diagnostics.ts"
import {
  DEFAULT_COLOR_THEME_ID,
  UI_COLOR_THEMES
} from "@openagentsinc/ui/tokens"

describe("Appearance Settings (8 Color Themes, Institute Noir Default)", () => {
  it.effect(
    "defaults to Institute Noir across exact 8 theme specs without Cursor branding and supports live preview + persistence in SettingsPage",
    () =>
      Effect.gen(function* () {
        assert.strictEqual(DEFAULT_COLOR_THEME_ID, "institute-noir")
        assert.deepStrictEqual(
          UI_COLOR_THEMES.map((t) => ({
            id: t.id,
            label: t.label,
            polarity: t.polarity,
            categoryBadge: t.categoryBadge ?? null
          })),
          [
            {
              id: "institute-noir",
              label: "Institute Noir",
              polarity: "dark",
              categoryBadge: "Default"
            },
            { id: "dark", label: "Dark", polarity: "dark", categoryBadge: null },
            { id: "dark-midnight", label: "Dark Midnight", polarity: "dark", categoryBadge: null },
            {
              id: "dark-high-contrast",
              label: "Dark High Contrast",
              polarity: "dark",
              categoryBadge: "High Contrast"
            },
            {
              id: "dark-colorblind",
              label: "Dark v2 Colorblind (Beta)",
              polarity: "dark",
              categoryBadge: "Colorblind"
            },
            { id: "light", label: "Light", polarity: "light", categoryBadge: null },
            {
              id: "light-high-contrast",
              label: "Light High Contrast",
              polarity: "light",
              categoryBadge: "High Contrast"
            },
            {
              id: "light-colorblind",
              label: "Light Colorblind",
              polarity: "light",
              categoryBadge: "Colorblind"
            }
          ]
        )

        for (const spec of UI_COLOR_THEMES) {
          assert.strictEqual(spec.label.toLowerCase().includes("cursor"), false)
          assert.strictEqual(spec.description.toLowerCase().includes("cursor"), false)
        }

        const testLayer = Layer.mergeAll(
          TestHost.layer(),
          SessionCommandsNoop,
          MobilePushQueriesSsr,
          ProviderAccountQueriesSsr,
          RuntimeQueriesSsr,
          BrowserSessionQueriesSsr,
          ConsumerAppsQueriesSsr,
          BriefingsQueriesSsr,
          SovereignIdentityQueriesSsr,
          DiagnosticsQuery.toLayer(() => Effect.succeed(EMPTY_DIAGNOSTICS_SNAPSHOT)),
          UpdateOtlpConfigCommand.layerNoop
        )

        window.localStorage.removeItem("oa.color.theme.v1")
        window.localStorage.removeItem("oa.theme.mode.v1")
        document.documentElement.setAttribute("data-theme", "dark")
        document.documentElement.removeAttribute("data-color-theme")

        try {
          yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(SettingsPage, {
              section: "general",
              theme: "dark",
              executionMode: "auto",
              sessionId: "ses_theme_test",
              userLabel: "Christopher David",
              userEmail: "chris@openagents.com",
              initials: "CD",
              signedIn: true,
              workosEnabled: true,
              githubConnected: true,
              githubNeedsReauth: false,
              balance: null,
              isDesktop: true,
              authChecked: true
            })
            yield* TestClock.adjust("20 millis")

            yield* play.expect(Locator.testId("settings-appearance-themes")).toExist()
            yield* play
              .expect(Locator.testId("appearance-theme-select-institute-noir"))
              .toHaveAttribute("aria-checked", "true")

            // Live preview Dark High Contrast without persisting
            yield* play.click(Locator.testId("appearance-theme-preview-dark-high-contrast"))
            yield* TestClock.adjust("20 millis")
            assert.strictEqual(
              document.documentElement.getAttribute("data-color-theme"),
              "dark-high-contrast"
            )
            assert.strictEqual(window.localStorage.getItem("oa.color.theme.v1"), null)
            yield* play.expect(Locator.testId("appearance-preview-banner")).toExist()

            // Apply directly from preview banner
            yield* play.click(Locator.testId("appearance-preview-apply-btn"))
            yield* TestClock.adjust("20 millis")
            assert.strictEqual(
              window.localStorage.getItem("oa.color.theme.v1"),
              "dark-high-contrast"
            )
            yield* play.expect(Locator.testId("appearance-preview-banner")).toBeAbsent()

            // Select Light Colorblind and verify polarity + localStorage update
            yield* play.click(Locator.testId("appearance-theme-select-light-colorblind"))
            yield* TestClock.adjust("20 millis")
            assert.strictEqual(
              document.documentElement.getAttribute("data-color-theme"),
              "light-colorblind"
            )
            assert.strictEqual(document.documentElement.getAttribute("data-theme"), "light")
            assert.strictEqual(
              window.localStorage.getItem("oa.color.theme.v1"),
              "light-colorblind"
            )

            // Select Institute Noir and verify return to dark #09090a default
            yield* play.click(Locator.testId("appearance-theme-select-institute-noir"))
            yield* TestClock.adjust("20 millis")
            assert.strictEqual(
              document.documentElement.getAttribute("data-color-theme"),
              "institute-noir"
            )
            assert.strictEqual(document.documentElement.getAttribute("data-theme"), "dark")
            assert.strictEqual(
              window.localStorage.getItem("oa.color.theme.v1"),
              "institute-noir"
            )
          }).pipe(Effect.provide(testLayer))
        } finally {
          window.localStorage.removeItem("oa.color.theme.v1")
          window.localStorage.removeItem("oa.theme.mode.v1")
          document.documentElement.setAttribute("data-theme", "dark")
          document.documentElement.setAttribute("data-color-theme", "institute-noir")
        }
      })
  )
})
