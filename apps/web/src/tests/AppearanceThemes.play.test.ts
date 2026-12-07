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
  applyColorTheme,
  applyTheme,
  DEFAULT_COLOR_THEME_ID,
  getTheme,
  readStoredColorTheme,
  readStoredThemeMode,
  resolveTheme,
  UI_COLOR_THEMES
} from "@openagentsinc/ui/tokens"

const RETIRED_THEME_IDS = [
  "institute-noir",
  "dark",
  "dark-midnight",
  "dark-high-contrast",
  "dark-colorblind",
  "light",
  "light-high-contrast",
  "light-colorblind"
]

const resetThemeState = () => {
  window.localStorage.removeItem("oa.color.theme.v1")
  window.localStorage.removeItem("oa.theme.mode.v1")
  document.documentElement.setAttribute("data-theme", "dark")
  document.documentElement.setAttribute("data-color-theme", "darklit")
}

describe("Appearance (Darklit is the only theme)", () => {
  it.effect("ships one theme, Darklit, on a #000000 ground", () =>
    Effect.sync(() => {
      assert.strictEqual(DEFAULT_COLOR_THEME_ID, "darklit")
      assert.deepStrictEqual(
        UI_COLOR_THEMES.map((t) => ({
          id: t.id,
          label: t.label,
          polarity: t.polarity,
          windowBackgroundHex: t.windowBackgroundHex
        })),
        [{ id: "darklit", label: "Darklit", polarity: "dark", windowBackgroundHex: "#000000" }]
      )
    })
  )

  it.effect("resolves every stored retired theme id and mode to Darklit", () =>
    Effect.sync(() => {
      try {
        for (const retired of RETIRED_THEME_IDS) {
          window.localStorage.setItem("oa.color.theme.v1", retired)
          window.localStorage.setItem("oa.theme.mode.v1", retired.startsWith("light") ? "light" : "system")
          document.documentElement.setAttribute("data-theme", "light")
          document.documentElement.setAttribute("data-color-theme", retired)

          assert.strictEqual(readStoredColorTheme(), "darklit")
          assert.strictEqual(readStoredThemeMode(), "dark")
          assert.strictEqual(resolveTheme("system"), "dark")
          assert.strictEqual(resolveTheme("light"), "dark")

          const spec = applyColorTheme(readStoredColorTheme(), { persist: true })
          assert.strictEqual(spec.id, "darklit")
          assert.strictEqual(document.documentElement.getAttribute("data-color-theme"), "darklit")
          assert.strictEqual(document.documentElement.getAttribute("data-theme"), "dark")
          assert.strictEqual(document.documentElement.getAttribute("data-theme-mode"), "dark")
          assert.strictEqual(document.documentElement.style.colorScheme, "dark")
          assert.strictEqual(window.localStorage.getItem("oa.color.theme.v1"), "darklit")
          assert.strictEqual(window.localStorage.getItem("oa.theme.mode.v1"), "dark")
        }

        // The retired light and system modes can no longer be applied.
        for (const mode of ["light", "system"]) {
          applyTheme(mode)
          assert.strictEqual(document.documentElement.getAttribute("data-theme"), "dark")
          assert.strictEqual(document.documentElement.getAttribute("data-color-theme"), "darklit")
          assert.strictEqual(window.localStorage.getItem("oa.theme.mode.v1"), "dark")
          assert.strictEqual(getTheme(), "dark")
        }
      } finally {
        resetThemeState()
      }
    })
  )

  it.effect("shows no theme picker and no theme mode control in SettingsPage", () =>
    Effect.gen(function* () {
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

      window.localStorage.setItem("oa.color.theme.v1", "light-colorblind")
      window.localStorage.setItem("oa.theme.mode.v1", "light")

      try {
        yield* Effect.gen(function* () {
          const play = yield* HtmlPlay.make(SettingsPage, {
            section: "general",
            theme: "light",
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

          yield* play.expect(Locator.testId("account-settings-panel")).toExist()
          yield* play.expect(Locator.testId("settings-appearance-themes")).toBeAbsent()
          yield* play.expect(Locator.testId("appearance-theme-grid")).toBeAbsent()
          yield* play.expect(Locator.testId("account-theme-control")).toBeAbsent()
        }).pipe(Effect.provide(testLayer))
      } finally {
        resetThemeState()
      }
    })
  )
})
