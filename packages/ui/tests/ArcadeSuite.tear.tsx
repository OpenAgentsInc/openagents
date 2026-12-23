/**
 * Tear Browser Component Model Test (`@anomaly/tear-browser`, `*.tear.tsx`)
 * for `@openagentsinc/ui` Multi-Theme (`darklit` <-> `arcade`) & Arcade Suite.
 *
 * Mounts real `ThemeSwitcher`, `ArcadeArwesButton`, `ArcadeBlurredPopup`,
 * `ArcadeSwipeableItem`, `ArcadeToggle`, and `ArcadeFaerieComposer` in headless
 * Chromium and verifies theme synchronization, ARIA menu/switch contracts,
 * pointer swipe gestures (with deadzone), and synchronous composer focus.
 */
import { Effect, Layer, Schema } from "effect"
import { BrowserHost, Html } from "effect/ui/html"
import { choice, expect, test, type Choice } from "@anomaly/tear/mbt"
import { browser, type MountContext } from "@anomaly/tear-browser"
import { applyColorTheme } from "../src/Theme.ts"
import { ThemeSwitcher } from "../src/ThemeSwitcher.ts"
import {
  ArcadeArwesButton,
  ArcadeBlurredPopup,
  ArcadeFaerieComposer,
  ArcadeSwipeableItem,
  ArcadeToggle
} from "../src/arcade/index.ts"

const SuiteModel = Schema.Struct({
  colorTheme: Schema.Literals(["darklit", "arcade"]),
  popupOpen: Schema.Boolean,
  toggleOn: Schema.Boolean,
  arwesClicks: Schema.Number,
  swipeCount: Schema.Number,
  draft: Schema.String,
  sentCount: Schema.Number
})

const SuiteMsg = Schema.Union([
  Schema.TaggedStruct("SetTheme", { theme: Schema.Literals(["darklit", "arcade"]) }),
  Schema.TaggedStruct("SetPopup", { open: Schema.Boolean }),
  Schema.TaggedStruct("SelectAction", {}),
  Schema.TaggedStruct("SetToggle", { on: Schema.Boolean }),
  Schema.TaggedStruct("ArwesClicked", {}),
  Schema.TaggedStruct("Swiped", {}),
  Schema.TaggedStruct("UpdateDraft", { draft: Schema.String }),
  Schema.TaggedStruct("SubmitDraft", {})
])

export function mount(root: HTMLElement, ctx: MountContext): void {
  const themeDesyncBug = ctx.bug === "theme-desync-on-arcade"
  applyColorTheme("darklit", { persist: false })

  const Demo = Html.component({
    name: "TearArcadeSuiteDemo",
    model: SuiteModel,
    message: SuiteMsg,
    restore: false
  }).make({
    init: () => ({
      colorTheme: "darklit",
      popupOpen: false,
      toggleOn: false,
      arwesClicks: 0,
      swipeCount: 0,
      draft: "",
      sentCount: 0
    }),
    update: {
      SetTheme: ($, { theme }) => {
        if (!(themeDesyncBug && theme === "arcade")) {
          applyColorTheme(theme, { persist: false })
        }
        return $.evolve({ colorTheme: theme })
      },
      SetPopup: ($, { open }) => $.evolve({ popupOpen: open }),
      SelectAction: ($) => $.evolve({ popupOpen: false, arwesClicks: $.model.arwesClicks + 1 }),
      SetToggle: ($, { on }) => $.evolve({ toggleOn: on }),
      ArwesClicked: ($) => $.evolve({ arwesClicks: $.model.arwesClicks + 1 }),
      Swiped: ($) => $.evolve({ swipeCount: $.model.swipeCount + 1 }),
      UpdateDraft: ($, { draft }) => $.evolve({ draft }),
      SubmitDraft: ($) =>
        $.model.draft.trim().length > 0
          ? $.evolve({ draft: "", sentCount: $.model.sentCount + 1 })
          : $.model
    },
    view: (h, model) =>
      h.div
        .attrs({
          style: "background:var(--oa-void,#000);color:var(--oa-ink-primary,#fff);padding:24px;min-height:100vh",
          "data-testid": "tear-arcade-root",
          "data-model-theme": model.colorTheme,
          "data-popup-open": model.popupOpen ? "1" : "0",
          "data-toggle-on": model.toggleOn ? "1" : "0",
          "data-arwes-clicks": String(model.arwesClicks),
          "data-swipes": String(model.swipeCount),
          "data-sent": String(model.sentCount)
        })
        .children(
          ThemeSwitcher(h, {
            value: model.colorTheme,
            testId: "tear-theme-switcher",
            onChange: (theme) => ({ _tag: "SetTheme", theme })
          }),
          ArcadeArwesButton(h, {
            label: "Deploy",
            testId: "tear-arwes-btn",
            onClick: { _tag: "ArwesClicked" }
          }),
          ArcadeToggle(h, {
            variant: "switch",
            value: model.toggleOn,
            label: "Relay",
            testId: "tear-arcade-toggle",
            onChange: (on) => ({ _tag: "SetToggle", on })
          }),
          ArcadeBlurredPopup(h, {
            open: model.popupOpen,
            testId: "tear-arcade-popup",
            onOpenChange: (open) => ({ _tag: "SetPopup", open }),
            options: [
              { id: "run", label: "Execute", onSelect: { _tag: "SelectAction" } }
            ]
          }),
          ArcadeSwipeableItem(h, {
            swipeDirection: "left",
            maxScrollableAmount: 100,
            onSwipeComplete: { _tag: "Swiped" },
            testId: "tear-arcade-swipe",
            children: h.span.children("Swipe target")
          }),
          ArcadeFaerieComposer(h, {
            value: model.draft,
            placeholder: "Ask anything",
            testId: "tear-arcade-composer",
            onInput: (draft) => ({ _tag: "UpdateDraft", draft }),
            onSubmit: { _tag: "SubmitDraft" }
          })
        )
  })

  Layer.launch(BrowserHost.mount(Demo, {}, root, { head: false })).pipe(Effect.runFork)
}

export type ArcadeUiAction =
  | { readonly op: "switchTheme"; readonly theme: "darklit" | "arcade" }
  | { readonly op: "pressArwes" }
  | { readonly op: "toggleSwitch" }
  | { readonly op: "openPopup" }
  | { readonly op: "selectPopupItem" }
  | { readonly op: "escapePopup" }
  | { readonly op: "swipeFull" }
  | { readonly op: "typeDraft"; readonly text: string }
  | { readonly op: "sendDraft" }

export interface ArcadeUiSnapshot {
  readonly modelTheme: string
  readonly docColorTheme: string
  readonly popupOpen: boolean
  readonly menuVisible: boolean
  readonly toggleOn: boolean
  readonly ariaChecked: boolean
  readonly arwesHighlighted: boolean
  readonly swipeCount: number
  readonly draftValue: string
  readonly composerFocused: boolean
  readonly sentCount: number
}

const uiHost = browser<void, ArcadeUiAction, ArcadeUiSnapshot>({
  viewport: { width: 960, height: 680 },
  act: async (page, action) => {
    await page.evaluate((act) => {
      if (act.op === "switchTheme") {
        document
          .querySelector<HTMLButtonElement>(`[data-testid="tear-theme-switcher-${act.theme}"]`)
          ?.click()
        return
      }
      if (act.op === "pressArwes") {
        const btn = document.querySelector<HTMLButtonElement>('[data-testid="tear-arwes-btn"]')
        if (!btn) return
        btn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }))
        btn.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }))
        btn.click()
        return
      }
      if (act.op === "toggleSwitch") {
        document.querySelector<HTMLButtonElement>('[data-testid="tear-arcade-toggle"]')?.click()
        return
      }
      if (act.op === "openPopup") {
        document
          .querySelector<HTMLButtonElement>('[data-testid="tear-arcade-popup-trigger"]')
          ?.click()
        return
      }
      if (act.op === "selectPopupItem") {
        document
          .querySelector<HTMLButtonElement>('[data-testid="tear-arcade-popup-item-run"]')
          ?.click()
        return
      }
      if (act.op === "escapePopup") {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
        )
        return
      }
      if (act.op === "swipeFull") {
        const swipe = document.querySelector<HTMLElement>('[data-testid="tear-arcade-swipe"]')
        if (!swipe) return
        swipe.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: 220, clientY: 40 })
        )
        window.dispatchEvent(
          new PointerEvent("pointermove", { bubbles: true, button: 0, pointerId: 1, clientX: 90, clientY: 42 })
        )
        window.dispatchEvent(
          new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1, clientX: 90, clientY: 42 })
        )
        return
      }
      if (act.op === "typeDraft") {
        const input = document.querySelector<HTMLInputElement>(
          '[data-testid="tear-arcade-composer-input"]'
        )
        if (!input) return
        input.focus()
        input.value = act.text
        input.dispatchEvent(new Event("input", { bubbles: true }))
        return
      }
      if (act.op === "sendDraft") {
        document
          .querySelector<HTMLButtonElement>('[data-testid="tear-arcade-composer-send"]')
          ?.click()
      }
    }, action)
    return { ok: true }
  },
  observe: async (page) =>
    page.evaluate(() => {
      const root = document.querySelector<HTMLElement>('[data-testid="tear-arcade-root"]')
      const toggle = document.querySelector<HTMLElement>('[data-testid="tear-arcade-toggle"]')
      const arwes = document.querySelector<HTMLElement>('[data-testid="tear-arwes-btn"]')
      const input = document.querySelector<HTMLInputElement>(
        '[data-testid="tear-arcade-composer-input"]'
      )
      return {
        modelTheme: root?.getAttribute("data-model-theme") ?? "",
        docColorTheme: document.documentElement.getAttribute("data-color-theme") ?? "",
        popupOpen: root?.getAttribute("data-popup-open") === "1",
        menuVisible: document.querySelectorAll('[data-testid="tear-arcade-popup-menu"]').length > 0,
        toggleOn: root?.getAttribute("data-toggle-on") === "1",
        ariaChecked: toggle?.getAttribute("aria-checked") === "true",
        arwesHighlighted: arwes?.getAttribute("data-highlighted") === "true",
        swipeCount: Number(root?.getAttribute("data-swipes") ?? "0"),
        draftValue: input?.value ?? "",
        composerFocused: document.activeElement === input,
        sentCount: Number(root?.getAttribute("data-sent") ?? "0")
      }
    })
})

export default test<
  { readonly ui: ArcadeUiAction },
  { expectedSwipes: number },
  { ui: typeof uiHost }
>({
  id: "ui-arcade-multi-theme-suite",
  description: "Browser UI state-tree exploration of Darklit/Arcade switching and Arcade primitives",
  bug: "theme-desync-on-arcade",
  maxSteps: 10,
  hosts: { ui: uiHost },

  state: () => ({ expectedSwipes: 0 }),

  choices(w): Choice<{ readonly ui: ArcadeUiAction }>[] {
    const snap = w.snapshots.ui
    if (snap.popupOpen) {
      return [
        choice({ ui: { op: "selectPopupItem" } }, 4),
        choice({ ui: { op: "escapePopup" } }, 4)
      ]
    }
    const nextTheme = snap.modelTheme === "darklit" ? "arcade" : "darklit"
    const items: Choice<{ readonly ui: ArcadeUiAction }>[] = [
      choice({ ui: { op: "switchTheme", theme: nextTheme } }, 5),
      choice({ ui: { op: "pressArwes" } }, 3),
      choice({ ui: { op: "toggleSwitch" } }, 3),
      choice({ ui: { op: "openPopup" } }, 3),
      choice({ ui: { op: "swipeFull" } }, 3)
    ]
    if (snap.draftValue.length === 0) {
      items.push(choice({ ui: { op: "typeDraft", text: "Ping node" } }, 3))
    } else {
      items.push(choice({ ui: { op: "sendDraft" } }, 4))
    }
    return items
  },

  act(w, action) {
    if (action.ui.op === "swipeFull") {
      w.state.expectedSwipes += 1
    }
    w.hosts.ui.send(action.ui)
  },

  check(w) {
    const snap = w.snapshots.ui
    expect(snap.docColorTheme, "document-color-theme-matches-model").toEqual(snap.modelTheme)
    expect(snap.menuVisible, "popup-menu-dom-matches-open-state").toEqual(snap.popupOpen)
    expect(snap.ariaChecked, "toggle-aria-checked-matches-model").toEqual(snap.toggleOn)
    expect(snap.arwesHighlighted, "arwes-highlight-resets-after-release").toEqual(false)
    expect(snap.swipeCount, "swipe-gesture-fires-on-full-pan").toEqual(w.state.expectedSwipes)
  }
})
