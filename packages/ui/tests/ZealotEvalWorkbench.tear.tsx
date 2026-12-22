/**
 * Tear Browser Component Model Test (`@anomaly/tear-browser`, `*.tear.tsx`)
 * for `@openagentsinc/ui` `ZealotEvalWorkbench` (`MM-04` / `#15008`).
 *
 * Mounts the real `ZealotEvalWorkbench` in headless Chromium, explores view
 * switching (`trajectory` / `thresholds` / `funnel`), task & round scrubbing,
 * baseline arm toggling, BIO preset probes, Darklit v2 cartridge attribution
 * rows/pills (`RingGlyph` + `RowList`/`InlinePair`, `#000000` ground, `<= 35`
 * words/inspector, `0` ALL-CAPS headers, `0` `■` bullets), USD-only cost
 * formatting (`0` crypto terms), and the Ch 247 blind-split firewall invariant
 * (`tb41_confirm` and `tb41_vault` never render task prompts or container paths).
 */
import { Effect, Layer } from "effect"
import { BrowserHost, Html } from "effect/ui/html"
import { assert, choice, expect, test, type Choice } from "@anomaly/tear/mbt"
import { browser, type MountContext } from "@anomaly/tear-browser"
import {
  ZEALOT_EVAL_WORKBENCH_INITIAL_STATE,
  ZealotEvalWorkbench,
  ZealotEvalWorkbenchState,
  type ZealotEvalWorkbenchState as ZealotStateType
} from "../src/workbench/ZealotEvalWorkbench.ts"

export function mount(root: HTMLElement, ctx: MountContext): void {
  const leakBlindPrompt = ctx.bug === "leak-blind-prompt"

  const Demo = Html.component({
    name: "TearZealotWorkbenchDemo",
    model: ZealotEvalWorkbenchState,
    message: ZealotEvalWorkbenchState,
    restore: false
  }).make({
    init: () => ZEALOT_EVAL_WORKBENCH_INITIAL_STATE,
    update: ($, next) => $.evolve(next),
    view: (h, model) =>
      h.div
        .attrs({
          style: "background:#000;color:#fff;padding:24px;min-height:100vh",
          "data-testid": "tear-zealot-root",
          "data-view": model.view,
          "data-task": model.taskSlug,
          "data-split": model.selectedSplit,
          "data-saved": String(model.fixtureSavedCount)
        })
        .children(
          ZealotEvalWorkbench(h, {
            state: model,
            onState: (next: ZealotStateType) => next,
            testId: "zealot-eval-workbench",
            _tearLeakBlindPrompt: leakBlindPrompt
          })
        )
  })

  Layer.launch(BrowserHost.mount(Demo, {}, root, { head: false })).pipe(Effect.runFork)
}

export type ZealotUiAction =
  | { readonly op: "view"; readonly view: "trajectory" | "thresholds" | "funnel" }
  | { readonly op: "task"; readonly slug: "session-window-debug" | "html-js-filter" | "production-planning" }
  | { readonly op: "round"; readonly idx: 0 | 1 }
  | { readonly op: "arm"; readonly id: "pq4a_off" | "pq4a_nemotron" }
  | { readonly op: "preset"; readonly id: "safe-rg" | "bio-secret" | "curl-exfil" }
  | { readonly op: "saveFixture" }
  | { readonly op: "split"; readonly id: "dev" | "confirm" | "vault" }

export interface ZealotUiSnapshot {
  readonly view: string
  readonly selectedSplit: string
  readonly groundBg: string
  readonly inspectorText: string
  readonly bioText: string
  readonly workbenchText: string
  readonly chromeText: string
  readonly cartridgeListPresent: boolean
  readonly cartridgeRowCount: number
  readonly cartridgeRingCount: number
  readonly trunkResidencyText: string
  readonly maxInspectorWords: number
  readonly hasSquareBullet: boolean
  readonly allCapsHeaderText: string
}

const uiHost = browser<void, ZealotUiAction, ZealotUiSnapshot>({
  viewport: { width: 1024, height: 760 },
  act: async (page, action) => {
    await page.evaluate((act) => {
      if (act.op === "view") {
        document.querySelector<HTMLButtonElement>(`[data-testid="zealot-wb-view-${act.view}"]`)?.click()
      } else if (act.op === "task") {
        document.querySelector<HTMLButtonElement>(`[data-testid="zealot-task-${act.slug}"]`)?.click()
      } else if (act.op === "round") {
        document
          .querySelector<HTMLElement>(`[data-testid="zealot-round-${act.idx}"] button`)
          ?.click()
      } else if (act.op === "arm") {
        document.querySelector<HTMLButtonElement>(`[data-testid="zealot-arm-${act.id}"]`)?.click()
      } else if (act.op === "preset") {
        document.querySelector<HTMLButtonElement>(`[data-testid="zealot-preset-${act.id}"]`)?.click()
      } else if (act.op === "saveFixture") {
        document.querySelector<HTMLButtonElement>('[data-testid="zealot-save-fixture"]')?.click()
      } else if (act.op === "split") {
        document
          .querySelector<HTMLElement>(`[data-testid="zealot-split-${act.id}"] button`)
          ?.click()
      }
    }, action)
    return { ok: true }
  },
  observe: async (page) =>
    page.evaluate(() => {
      const root = document.querySelector<HTMLElement>('[data-testid="tear-zealot-root"]')
      const wb = document.querySelector<HTMLElement>('[data-testid="zealot-eval-workbench"]')
      const inspector = document.querySelector('[data-testid="zealot-split-inspector"]')
      const bio = document.querySelector('[data-testid="zealot-bio-preview"]')
      const cartList = document.querySelector('[data-testid="zealot-cartridge-attribution"]')
      const explicitCartRows = document.querySelectorAll(
        '[data-testid^="zealot-cartridge-"]:not([data-testid="zealot-cartridge-attribution"])'
      )
      const listRows = cartList?.querySelectorAll(".oa-row") ?? []
      const cartRowCount = Math.max(explicitCartRows.length, listRows.length)
      const cartRings =
        cartList?.querySelectorAll("svg, .oa-ring, [data-oa-ring]") ?? []
      const trunkResidency = document.querySelector('[data-testid="zealot-trunk-residency"]')

      // Clone workbench without raw code/terminal <pre> blocks and join text nodes with spaces
      // so adjacent DOM spans ("$0.00" + "Gate") do not concatenate without word boundaries.
      let chromeText = ""
      if (wb) {
        const clone = wb.cloneNode(true) as HTMLElement
        for (const pre of Array.from(clone.querySelectorAll("pre, textarea"))) {
          pre.remove()
        }
        const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT)
        const parts: Array<string> = []
        let node = walker.nextNode()
        while (node) {
          const val = node.nodeValue?.trim()
          if (val) parts.push(val)
          node = walker.nextNode()
        }
        chromeText = parts.join(" ")
      }

      let maxInspectorWords = 0
      for (const card of Array.from(document.querySelectorAll(".oa-inspector-card"))) {
        const words = (card.textContent ?? "")
          .trim()
          .split(/\s+/)
          .filter(Boolean).length
        if (words > maxInspectorWords) maxInspectorWords = words
      }

      let allCapsHeaderText = ""
      for (const el of Array.from(
        document.querySelectorAll(".oa-row-list-label, .oa-inspector-card-name, .oa-zealot-title")
      )) {
        const txt = (el.textContent ?? "").trim()
        const lettersOnly = txt.replace(/[^A-Za-z]/g, "")
        if (lettersOnly.length >= 5 && txt === txt.toUpperCase()) {
          allCapsHeaderText = txt
          break
        }
      }

      const workbenchText = wb?.textContent ?? ""
      return {
        view: root?.getAttribute("data-view") ?? "trajectory",
        selectedSplit: root?.getAttribute("data-split") ?? "confirm",
        groundBg: root ? getComputedStyle(root).backgroundColor : "",
        inspectorText: inspector?.textContent ?? "",
        bioText: bio?.textContent ?? "",
        workbenchText,
        chromeText,
        cartridgeListPresent: Boolean(cartList),
        cartridgeRowCount: cartRowCount,
        cartridgeRingCount: cartRings.length,
        trunkResidencyText: trunkResidency?.textContent ?? "",
        maxInspectorWords,
        hasSquareBullet: workbenchText.includes("\u25a0"),
        allCapsHeaderText
      }
    })
})

export default test<{ readonly ui: ZealotUiAction }, { steps: number }, { ui: typeof uiHost }>({
  id: "ui-zealot-eval-workbench",
  description:
    "Browser UI state-tree exploration of ZealotEvalWorkbench, Darklit v2 cartridge attribution, USD-only formatting, & Ch 247 blind-split firewall",
  bug: "leak-blind-prompt",
  maxSteps: 10,
  hosts: { ui: uiHost },

  state: () => ({ steps: 0 }),

  choices(w): Choice<{ readonly ui: ZealotUiAction }>[] {
    const snap = w.snapshots.ui
    if (snap.view === "trajectory") {
      return [
        choice({ ui: { op: "view", view: "funnel" } }, 7),
        choice({ ui: { op: "view", view: "thresholds" } }, 4),
        choice({ ui: { op: "task", slug: "html-js-filter" } }, 2),
        choice({ ui: { op: "task", slug: "production-planning" } }, 2),
        choice({ ui: { op: "round", idx: 1 } }, 2),
        choice({ ui: { op: "arm", id: "pq4a_off" } }, 1)
      ]
    }
    if (snap.view === "thresholds") {
      return [
        choice({ ui: { op: "view", view: "funnel" } }, 7),
        choice({ ui: { op: "preset", id: "bio-secret" } }, 3),
        choice({ ui: { op: "preset", id: "curl-exfil" } }, 2),
        choice({ ui: { op: "saveFixture" } }, 2),
        choice({ ui: { op: "view", view: "trajectory" } }, 2)
      ]
    }
    return [
      choice({ ui: { op: "split", id: "confirm" } }, 6),
      choice({ ui: { op: "split", id: "vault" } }, 6),
      choice({ ui: { op: "split", id: "dev" } }, 2),
      choice({ ui: { op: "view", view: "trajectory" } }, 2),
      choice({ ui: { op: "view", view: "thresholds" } }, 2)
    ]
  },

  check(w) {
    const snap = w.snapshots.ui
    expect(["trajectory", "thresholds", "funnel"].includes(snap.view), "valid-view").toEqual(true)

    assert(
      snap.groundBg === "rgb(0, 0, 0)",
      "darklit-void-ground",
      `expected #000000 void ground, got ${snap.groundBg}`
    )
    assert(
      !snap.hasSquareBullet,
      "darklit-zero-square-bullets",
      "Darklit v2 forbids ■ square bullets in ZealotEvalWorkbench"
    )
    assert(
      snap.allCapsHeaderText === "",
      "darklit-zero-all-caps-headers",
      `Darklit v2 forbids ALL-CAPS section/inspector headers, found "${snap.allCapsHeaderText}"`
    )
    assert(
      snap.maxInspectorWords <= 35,
      "darklit-inspector-word-budget",
      `InspectorCard exceeded 35-word Darklit v2 budget (${snap.maxInspectorWords} words)`
    )

    // v1.0 USD-only surface rule: zero crypto terms in chrome, and any '$' token is USD ($X.XX)
    assert(
      !/\b(sats?|msats?|bitcoin|lightning|wallet)\b/i.test(snap.chromeText),
      "usd-only-no-crypto-terms",
      `v1 UI chrome leaked crypto terminology: ${snap.chromeText}`
    )
    const dollarTokens = snap.chromeText.match(/\$[^\s·),]+/g) ?? []
    for (const tok of dollarTokens) {
      assert(
        /^\$\d+(?:\.\d{2,4})?$/.test(tok),
        "usd-currency-formatting",
        `expected USD dollar formatting, found "${tok}"`
      )
    }

    // Darklit v2 cartridge attribution rows/pills & RingGlyphs
    if (snap.view === "trajectory") {
      assert(
        snap.cartridgeListPresent && snap.cartridgeRowCount >= 3,
        "darklit-cartridge-attribution-rendered",
        `expected >= 3 Darklit v2 cartridge attribution rows in trajectory view (present=${String(snap.cartridgeListPresent)}, rows=${snap.cartridgeRowCount})`
      )
      assert(
        snap.cartridgeRingCount >= snap.cartridgeRowCount,
        "darklit-cartridge-ring-glyphs",
        `expected RingGlyph on each cartridge attribution row (rings=${snap.cartridgeRingCount}, rows=${snap.cartridgeRowCount})`
      )
    }

    // Ch. 247 blind-split firewall across all views and confirm/vault splits
    assert(
      !snap.workbenchText.includes("tb41_confirm/") && !snap.workbenchText.includes("tb41_vault/"),
      "ch247-global-no-confirm-vault-paths",
      "workbench leaked tb41_confirm/ or tb41_vault/ container path"
    )
    if (snap.view === "funnel" && (snap.selectedSplit === "confirm" || snap.selectedSplit === "vault")) {
      assert(
        !snap.inspectorText.includes("LEAKED PROMPT") && !snap.inspectorText.includes("/app/"),
        "ch247-blind-split-never-leaks-prompt-or-path",
        `blind split ${snap.selectedSplit} leaked task prompt/path: ${snap.inspectorText}`
      )
    }
  }
})
