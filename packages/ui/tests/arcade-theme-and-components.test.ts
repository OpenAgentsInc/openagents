import { Effect, Schema } from "effect"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlPlay } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { describe, expect, it } from "vitest"
import {
  resetUiStoragePortForTests,
  setUiStoragePort
} from "../src/dom/index.ts"
import { contrastRatio } from "../src/library/pages/contrast.ts"
import {
  applyColorTheme,
  ARCADE_THEME,
  ARCADE_TOKENS,
  COLOR_THEME_STORAGE_KEY,
  DARKLIT_THEME,
  getActiveColorTheme,
  getColorThemeSpec,
  isUiColorThemeId,
  normalizeColorThemeId,
  readStoredColorTheme,
  subscribeColorThemeChanges,
  ThemeSwitcher,
  UI_COLOR_THEMES,
  ArcadeActivityIndicator,
  ArcadeAnimatedArc,
  ArcadeAnimatedDonut,
  ArcadeAnimatedRectBorder,
  ArcadeAnimatedTyping,
  ArcadeArwesButton,
  ArcadeArwesTextInput,
  ArcadeBackgroundGradient,
  ArcadeBlurredPopup,
  ArcadeButton,
  ArcadeCard,
  ArcadeChannelItem,
  ArcadeCityBackground,
  ArcadeContactItem,
  ArcadeContactPicker,
  ArcadeCopyButton,
  ArcadeDirectMessageItem,
  ArcadeDonutChart,
  ArcadeDrawerIconButton,
  ArcadeEmptyState,
  ArcadeFaerieComposer,
  ArcadeFaerieMessage,
  ArcadeFrame,
  ArcadeFrameSquare,
  ArcadeHeader,
  ArcadeLinkPreview,
  ArcadeListingCard,
  ArcadeListItem,
  ArcadeOfferCard,
  ArcadeReply,
  ArcadeScaler,
  ArcadeScreenWithSidebar,
  ArcadeSolidScreen,
  ArcadeSplashDissolve,
  ArcadeSpotlight,
  ArcadeSwipeableItem,
  ArcadeTextField,
  ArcadeToggle,
  ArcadeTouchableFeedback,
  ArcadeTouchablePopupHandler,
  clampProgress,
  clampSwipeValue,
  computeScalerTransform,
  formatUsdCredits,
  shortenPubkey,
  stepDampedSpring
} from "../src/index.ts"

const runPlay = <A>(
  effect: Effect.Effect<A, unknown, TestHost.TestHost | import("effect").Scope.Scope>
) => Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(TestHost.layer())))

describe("Arcade theme & full Effect UI component suite (#15052)", () => {
  it("registers both Darklit and Arcade with WCAG AA readable contrast on #030303", () => {
    expect(UI_COLOR_THEMES.map((t) => t.id)).toEqual(["darklit", "arcade", "psionic"])
    expect(isUiColorThemeId("darklit")).toBe(true)
    expect(isUiColorThemeId("arcade")).toBe(true)
    expect(isUiColorThemeId("institute-noir")).toBe(false)
    expect(normalizeColorThemeId("arcade")).toBe("arcade")
    expect(normalizeColorThemeId("light")).toBe("darklit")
    expect(getColorThemeSpec("arcade")).toEqual(ARCADE_THEME)
    expect(getColorThemeSpec("system")).toEqual(DARKLIT_THEME)

    // WCAG AA >= 4.5:1 on #030303 ground
    expect(contrastRatio(ARCADE_TOKENS.inkPrimary, ARCADE_TOKENS.void)).toBeGreaterThanOrEqual(15)
    expect(contrastRatio(ARCADE_TOKENS.inkBody, ARCADE_TOKENS.void)).toBeGreaterThanOrEqual(10)
    expect(contrastRatio(ARCADE_TOKENS.inkMuted, ARCADE_TOKENS.void)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(ARCADE_TOKENS.semOk, ARCADE_TOKENS.void)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(ARCADE_TOKENS.semAlert, ARCADE_TOKENS.void)).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio(ARCADE_TOKENS.semWarn, ARCADE_TOKENS.void)).toBeGreaterThanOrEqual(4.5)
  })

  it("persists and restores Darklit and Arcade via UiStoragePort and dispatches change events", () => {
    const store = new Map<string, string>()
    setUiStoragePort({
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v)
      },
      removeItem: (k) => {
        store.delete(k)
      }
    })
    const events: Array<string> = []
    const unsub = subscribeColorThemeChanges((spec) => events.push(spec.id))

    try {
      const g = globalThis as { window?: unknown }
      const hadWindow = "window" in g
      const prevWindow = g.window
      if (!hadWindow) {
        g.window = globalThis
      }
      try {
        expect(readStoredColorTheme()).toBeNull()
        const spec = applyColorTheme("arcade", { persist: true })
        expect(spec.id).toBe("arcade")
        expect(store.get(COLOR_THEME_STORAGE_KEY)).toBe("arcade")
        expect(readStoredColorTheme()).toBe("arcade")

        store.set(COLOR_THEME_STORAGE_KEY, "institute-noir")
        expect(readStoredColorTheme()).toBe("darklit")

        applyColorTheme("darklit", { persist: true })
        expect(getActiveColorTheme()).toBe("darklit")
      } finally {
        if (!hadWindow) delete g.window
        else g.window = prevWindow
      }
    } finally {
      unsub()
      resetUiStoragePortForTests()
    }
  })

  it("computes damped spring, scaler transforms, clamping, and USD-only market amounts", () => {
    const s1 = stepDampedSpring({ position: 0, velocity: 1.6 }, 1 / 60)
    expect(s1.position).toBeGreaterThan(0)
    expect(Number.isFinite(s1.velocity)).toBe(true)

    const looped = stepDampedSpring({ position: 0.998, velocity: 0.01 }, 0.016)
    expect(looped.position).toBe(0)

    expect(computeScalerTransform({ x: 50, y: 10 }, 0.5, "scaleX")).toBe(
      "translate(50 10) scale(0.5 1) translate(-50 -10)"
    )
    expect(clampProgress(-0.4)).toBe(0)
    expect(clampProgress(1.8)).toBe(1)
    expect(clampSwipeValue(-150, -100, 0)).toBe(-100)
    expect(shortenPubkey("npub1abcdefghijklmnopqrstuvwx99")).toBe("npub1a...wx99")
    expect(formatUsdCredits(2450)).toBe("$24.50")
    expect(formatUsdCredits("$9.00")).toBe("$9.00")
  })

  it("renders all 11 Arcade component families cleanly on HtmlServer with USD-only copy", async () => {
    const AllFamilies = Html.component({
      name: "ArcadeAllFamiliesHarness",
      props: Schema.Struct({}),
      model: Schema.Struct({}),
      message: Schema.String
    }).make({
      init: () => ({}),
      update: {},
      view: (h) =>
        h.div.children(
          ThemeSwitcher(h, { value: "arcade", onChange: (id) => id, testId: "ts" }),
          ArcadeFrame(h, { testId: "frame", children: h.span("HUD") }),
          h.svg.children(
            ArcadeScaler(h, {
              scaleOrigin: { x: 0, y: 0 },
              scale: 1,
              children: ArcadeFrameSquare(h, { x: 0, y: 0, size: 10 })
            }),
            ArcadeAnimatedRectBorder(h, { x: 0, y: 0, width: 100, height: 40 }),
            ArcadeAnimatedArc(h, { cx: 20, cy: 20, radius: 12 })
          ),
          ArcadeArwesButton(h, { label: "Engage", onClick: "engage", testId: "arwes-btn" }),
          ArcadeArwesTextInput(h, {
            value: "psi",
            placeholder: "Host",
            focused: true,
            onInput: () => "input",
            testId: "arwes-input"
          }),
          ArcadeActivityIndicator(h, { type: "large", testId: "activity" }),
          ArcadeAnimatedDonut(h, { percentageComplete: 0.75, testId: "donut" }),
          ArcadeDonutChart(h, { percentageComplete: 0.25, testId: "donut-alias" }),
          ArcadeBackgroundGradient(h, { width: 200, height: 96, children: h.span("Halo") }),
          ArcadeSpotlight(h, { children: h.span("Spot") }),
          ArcadeCityBackground(h, { children: h.span("City") }),
          ArcadeSplashDissolve(h, { wordmark: "Arcade", onComplete: "done" }),
          ArcadeBlurredPopup(h, {
            open: true,
            onOpenChange: () => "close",
            options: [{ id: "pin", label: "Pin", icon: "pin", onSelect: "pin" }]
          }),
          ArcadeTouchablePopupHandler(h, {
            onOpenPopup: "open",
            children: h.span("Hold")
          }),
          ArcadeSwipeableItem(h, { onSwipeComplete: "swipe", children: h.span("Row") }),
          ArcadeTouchableFeedback(h, { onClick: "tap", children: h.span("Tap") }),
          ArcadeSolidScreen(h, {
            children: [
              ArcadeAnimatedTyping(h, { messages: ["Ready."] }),
              ArcadeCopyButton(h, { text: "Ready." }),
              ArcadeFaerieMessage(h, { sender: "faerie", message: "Online", showCopy: true }),
              ArcadeFaerieComposer(h, {
                value: "Ping",
                onInput: () => "in",
                onSubmit: "send"
              })
            ]
          }),
          ArcadeScreenWithSidebar(h, {
            title: "Ops",
            sidebarOpen: true,
            onToggleSidebar: "nav",
            pins: [{ id: "p1", icon: "globe", label: "Channels", active: true, onClick: "p1" }],
            children: h.div.children(
              ArcadeHeader(h, { title: "Feed", leftIcon: "arrow-left", onLeftClick: "back" }),
              ArcadeDrawerIconButton(h, { open: true, onClick: "drawer" }),
              ArcadeButton(h, { preset: "hud", text: "Run", onClick: "run" }),
              ArcadeCard(h, {
                heading: "Node",
                content: "Healthy",
                footer: "$14.00",
                verticalAlignment: "force-footer-bottom"
              }),
              ArcadeToggle(h, { variant: "switch", value: true, label: "Mesh", onChange: () => "t" }),
              ArcadeTextField(h, { value: "", placeholder: "Search", onInput: () => "q" }),
              ArcadeListItem(h, { text: "Peer", topSeparator: true, bottomSeparator: true }),
              ArcadeEmptyState(h, { heading: "Empty", buttonLabel: "Create", onButtonClick: "c" }),
              ArcadeChannelItem(h, { name: "General", preview: "Active", unread: true }),
              ArcadeDirectMessageItem(h, { name: "Ada", content: "Synced", isSelf: true }),
              ArcadeReply(h, { author: "Ada", content: "Ack" }),
              ArcadeContactPicker(h, {
                contacts: [{ id: "1", name: "Ada", pubkey: "npub1234567890abcdef" }],
                selectedIds: ["1"],
                onToggle: (id) => id
              }),
              ArcadeContactItem(h, { name: "Hal", pubkey: "npub0987" }),
              ArcadeLinkPreview(h, { url: "https://openagents.com", title: "OpenAgents" }),
              ArcadeListingCard(h, { item: "Compute", action: "Lease", priceUsd: 3200, minUsd: 800 }),
              ArcadeOfferCard(h, { summary: "Slot", amountUsd: 1600, onAccept: "accept" })
            )
          })
        )
    })

    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(AllFamilies, {}))
    expect(html).toContain('data-testid="arwes-btn"')
    expect(html).toContain('data-testid="arwes-input"')
    expect(html).toContain('aria-valuenow="75"')
    expect(html).toContain('role="menu"')
    expect(html).toContain("$32.00")
    expect(html).toContain("$16.00")
    expect(html).not.toMatch(/\b(sats|Bitcoin|Lightning|Wallet|Sign in)\b/i)
  })

  it("drives interactive state transitions across ThemeSwitcher, Toggle, Popup, and Composer via HtmlPlay", async () => {
    const Interactive = Html.component({
      name: "ArcadeInteractiveHarness",
      props: Schema.Struct({}),
      model: Schema.Struct({
        theme: Schema.Literals(["darklit", "arcade"]),
        toggleOn: Schema.Boolean,
        popupOpen: Schema.Boolean,
        draft: Schema.String,
        sent: Schema.Number
      }),
      message: Schema.Union([
        Schema.TaggedStruct("SetTheme", { theme: Schema.Literals(["darklit", "arcade"]) }),
        Schema.TaggedStruct("SetToggle", { on: Schema.Boolean }),
        Schema.TaggedStruct("SetPopup", { open: Schema.Boolean }),
        Schema.TaggedStruct("SetDraft", { draft: Schema.String }),
        Schema.TaggedStruct("Send", {})
      ])
    }).make({
      init: () => ({
        theme: "darklit",
        toggleOn: false,
        popupOpen: false,
        draft: "",
        sent: 0
      }),
      update: {
        SetTheme: ($, { theme }) => $.evolve({ theme }),
        SetToggle: ($, { on }) => $.evolve({ toggleOn: on }),
        SetPopup: ($, { open }) => $.evolve({ popupOpen: open }),
        SetDraft: ($, { draft }) => $.evolve({ draft }),
        Send: ($) => $.evolve({ draft: "", sent: $.model.sent + 1 })
      },
      view: (h, m) =>
        h.div
          .attrs({
            "data-testid": "root",
            "data-color-theme": m.theme,
            "data-sent": String(m.sent)
          })
          .children(
            ThemeSwitcher(h, {
              value: m.theme,
              testId: "sw",
              onChange: (theme) => ({ _tag: "SetTheme", theme })
            }),
            ArcadeToggle(h, {
              variant: "switch",
              value: m.toggleOn,
              label: "HUD",
              testId: "tg",
              onChange: (on) => ({ _tag: "SetToggle", on })
            }),
            ArcadeBlurredPopup(h, {
              open: m.popupOpen,
              testId: "pop",
              onOpenChange: (open) => ({ _tag: "SetPopup", open }),
              options: [
                { id: "act", label: "Confirm", onSelect: { _tag: "SetPopup", open: false } }
              ]
            }),
            ArcadeFaerieComposer(h, {
              value: m.draft,
              testId: "comp",
              onInput: (draft) => ({ _tag: "SetDraft", draft }),
              onSubmit: { _tag: "Send" }
            })
          )
    })

    await runPlay(
      Effect.gen(function*() {
        const play = yield* HtmlPlay.make(Interactive, {})
        yield* play.click(Locator.testId("sw-arcade"))
        yield* play.expect(Locator.testId("root")).toHaveAttribute("data-color-theme", "arcade")

        yield* play.click(Locator.testId("tg"))
        yield* play.expect(Locator.testId("tg")).toHaveAttribute("aria-checked", "true")

        yield* play.click(Locator.testId("pop-trigger"))
        yield* play.expect(Locator.testId("pop-menu")).toExist()
        yield* play.click(Locator.testId("pop-item-act"))
        yield* play.expect(Locator.testId("pop-menu")).toBeAbsent()

        yield* play.type(Locator.testId("comp-input"), "Hello")
        yield* play.click(Locator.testId("comp-send"))
        yield* play.expect(Locator.testId("root")).toHaveAttribute("data-sent", "1")
      })
    )
  })
})
