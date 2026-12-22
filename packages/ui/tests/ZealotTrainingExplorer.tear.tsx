/**
 * Tear Browser Component Model Test (`@anomaly/tear-browser`, `*.tear.tsx`)
 * for `@openagentsinc/ui` `ZealotTrainingExplorer` (`#15025`).
 *
 * Mounts the real `ZealotTrainingExplorer` in headless Chromium and explores:
 *  - View switching (`dataflow` / `curves` / `receipts`)
 *  - Unit-ported `DataflowGraph` (`openagents.dataflow-graph.v1`) unit selection,
 *    `Graph | List` toggling, and `"no receipt, no light"` conduit verification
 *  - Stage-2 `4K` mid-training vs Stage-1 `1K` vs `Full 115B` loss curves & step presets
 *  - Cryptographic checkpoint receipts & SHA-256 `Details` disclosure
 *  - Darklit v2 invariants (`#000000` ground, `<= 35` words/inspector, `0` ALL-CAPS
 *    headers, `0` `■` bullets, `0` v1.0 forbidden crypto terms)
 */
import { Effect, Layer } from "effect"
import { BrowserHost, Html } from "effect/ui/html"
import { assert, choice, expect, test, type Choice } from "@anomaly/tear/mbt"
import { browser, type MountContext } from "@anomaly/tear-browser"
import {
  ZEALOT_TRAINING_EXPLORER_INITIAL_STATE,
  ZealotTrainingExplorer,
  ZealotTrainingExplorerState,
  type ZealotTrainingExplorerState as ExplorerStateType
} from "../src/workbench/ZealotTrainingExplorer.ts"

export function mount(root: HTMLElement, ctx: MountContext): void {
  const fakeUnrunLight = ctx.bug === "fake-unrun-light"

  const Demo = Html.component({
    name: "TearZealotTrainingExplorerDemo",
    model: ZealotTrainingExplorerState,
    message: ZealotTrainingExplorerState,
    restore: false
  }).make({
    init: () => ZEALOT_TRAINING_EXPLORER_INITIAL_STATE,
    update: ($, next) => $.evolve(next),
    view: (h, model) =>
      h.div
        .attrs({
          style: "background:#000;color:#fff;padding:24px;min-height:100vh",
          "data-testid": "tear-zealot-train-root",
          "data-view": model.view,
          "data-scope": model.curveScope
        })
        .children(
          ZealotTrainingExplorer(h, {
            state: model,
            onState: (next: ExplorerStateType) => next,
            testId: "zealot-training-explorer",
            _tearFakeUnrunLight: fakeUnrunLight
          })
        )
  })

  Layer.launch(BrowserHost.mount(Demo, {}, root, { head: false })).pipe(Effect.runFork)
}

export type ExplorerUiAction =
  | { readonly op: "view"; readonly view: "dataflow" | "curves" | "receipts" }
  | { readonly op: "unit"; readonly unitId: "corpus-1k" | "stage2-midtrain" | "tassadar-diloco" | "zealot-base-v1" }
  | { readonly op: "toggleDfView" }
  | { readonly op: "scope"; readonly scope: "stage2" | "stage1" | "combined" }
  | { readonly op: "preset"; readonly id: "start" | "mid" | "latest" }
  | { readonly op: "ckpt"; readonly id: "ch325-preflight" | "stage1-step-40000" | "stage2-latest" }

export interface ExplorerUiSnapshot {
  readonly view: string
  readonly scope: string
  readonly groundBg: string
  readonly chromeText: string
  readonly maxInspectorWords: number
  readonly hasSquareBullet: boolean
  readonly allCapsHeaderText: string
  readonly activeMidtrainConduitStatus: string
  readonly unrunDilocoConduitStatus: string
  readonly curveSvgPresent: boolean
  readonly checkpointsPresent: boolean
}

const uiHost = browser<void, ExplorerUiAction, ExplorerUiSnapshot>({
  viewport: { width: 1024, height: 760 },
  act: async (page, action) => {
    await page.evaluate((act) => {
      if (act.op === "view") {
        document.querySelector<HTMLButtonElement>(`[data-testid="zealot-train-view-${act.view}"]`)?.click()
      } else if (act.op === "unit") {
        const g = document.querySelector<SVGGElement>(`[data-testid="zealot-train-df-unit-${act.unitId}"]`)
        if (g) g.dispatchEvent(new MouseEvent("click", { bubbles: true }))
        document
          .querySelector<HTMLElement>(`[data-testid="zealot-train-df-list-${act.unitId}"] button`)
          ?.click()
      } else if (act.op === "toggleDfView") {
        document.querySelector<HTMLButtonElement>('[data-testid="zealot-train-df-view"]')?.click()
      } else if (act.op === "scope") {
        document.querySelector<HTMLButtonElement>(`[data-testid="zealot-curve-scope-${act.scope}"]`)?.click()
      } else if (act.op === "preset") {
        document.querySelector<HTMLButtonElement>(`[data-testid="zealot-step-preset-${act.id}"]`)?.click()
      } else if (act.op === "ckpt") {
        document
          .querySelector<HTMLElement>(`[data-testid="zealot-ckpt-${act.id}"] button`)
          ?.click()
      }
    }, action)
    return { ok: true }
  },
  observe: async (page) =>
    page.evaluate(() => {
      const root = document.querySelector<HTMLElement>('[data-testid="tear-zealot-train-root"]')
      const wb = document.querySelector<HTMLElement>('[data-testid="zealot-training-explorer"]')

      let chromeText = ""
      if (wb) {
        const clone = wb.cloneNode(true) as HTMLElement
        for (const pre of Array.from(clone.querySelectorAll("pre"))) {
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

      const midtrainLink = document.querySelector<SVGPathElement>(
        '[data-testid="zealot-train-df-link-l-c4k-s2"]'
      )
      const dilocoLink = document.querySelector<SVGPathElement>(
        '[data-testid="zealot-train-df-link-l-earn-diloco"]'
      )

      return {
        view: root?.getAttribute("data-view") ?? "",
        scope: root?.getAttribute("data-scope") ?? "",
        groundBg: root ? getComputedStyle(root).backgroundColor : "",
        chromeText,
        maxInspectorWords,
        hasSquareBullet: chromeText.includes("\u25A0"),
        allCapsHeaderText,
        activeMidtrainConduitStatus: midtrainLink?.getAttribute("data-status") ?? "",
        unrunDilocoConduitStatus: dilocoLink?.getAttribute("data-status") ?? "",
        curveSvgPresent: Boolean(document.querySelector('[data-testid="zealot-train-curve-svg"]')),
        checkpointsPresent: Boolean(document.querySelector('[data-testid="zealot-train-checkpoints"]'))
      }
    })
})

export default test<{ readonly ui: ExplorerUiAction }, { steps: number }, { ui: typeof uiHost }>({
  id: "ui-zealot-training-explorer",
  description:
    "Browser UI state-tree exploration of ZealotTrainingExplorer: Unit DataflowGraph no-receipt-no-light invariant, 4K mid-training curves, SHA-256 receipts, and Darklit v2 / USD-only compliance",
  bug: "fake-unrun-light",
  maxSteps: 10,
  hosts: { ui: uiHost },

  state: () => ({ steps: 0 }),

  choices(w): Choice<{ readonly ui: ExplorerUiAction }>[] {
    const snap = w.snapshots.ui
    if (snap.view === "dataflow") {
      return [
        choice({ ui: { op: "unit", unitId: "stage2-midtrain" } }, 4),
        choice({ ui: { op: "unit", unitId: "tassadar-diloco" } }, 4),
        choice({ ui: { op: "unit", unitId: "corpus-1k" } }, 2),
        choice({ ui: { op: "toggleDfView" } }, 2),
        choice({ ui: { op: "view", view: "curves" } }, 5),
        choice({ ui: { op: "view", view: "receipts" } }, 4)
      ]
    }
    if (snap.view === "curves") {
      return [
        choice({ ui: { op: "scope", scope: "stage2" } }, 3),
        choice({ ui: { op: "scope", scope: "stage1" } }, 3),
        choice({ ui: { op: "scope", scope: "combined" } }, 3),
        choice({ ui: { op: "preset", id: "start" } }, 2),
        choice({ ui: { op: "preset", id: "latest" } }, 2),
        choice({ ui: { op: "view", view: "dataflow" } }, 5),
        choice({ ui: { op: "view", view: "receipts" } }, 4)
      ]
    }
    return [
      choice({ ui: { op: "ckpt", id: "ch325-preflight" } }, 3),
      choice({ ui: { op: "ckpt", id: "stage1-step-40000" } }, 3),
      choice({ ui: { op: "ckpt", id: "stage2-latest" } }, 3),
      choice({ ui: { op: "view", view: "dataflow" } }, 6),
      choice({ ui: { op: "view", view: "curves" } }, 4)
    ]
  },

  check(w) {
    const snap = w.snapshots.ui
    expect(["dataflow", "curves", "receipts"].includes(snap.view), "valid-view").toEqual(true)

    assert(
      snap.groundBg === "rgb(0, 0, 0)",
      "darklit-void-ground",
      `expected #000000 void ground, got ${snap.groundBg}`
    )
    assert(
      !snap.hasSquareBullet,
      "darklit-zero-square-bullets",
      "Darklit v2 forbids ■ square bullets in ZealotTrainingExplorer"
    )
    assert(
      snap.allCapsHeaderText === "",
      "darklit-zero-all-caps-headers",
      `Darklit v2 forbids ALL-CAPS UI headers: found "${snap.allCapsHeaderText}"`
    )
    assert(
      snap.maxInspectorWords <= 35,
      "darklit-inspector-word-budget",
      `InspectorCard exceeded 35-word Darklit v2 budget (${snap.maxInspectorWords} words)`
    )
    assert(
      !/\b(sats?|msats?|bitcoin|lightning|wallet)\b/i.test(snap.chromeText),
      "usd-only-no-crypto-terms",
      `v1 UI chrome leaked crypto terminology: ${snap.chromeText}`
    )

    if (snap.view === "dataflow" && snap.activeMidtrainConduitStatus !== "") {
      expect(snap.activeMidtrainConduitStatus, "midtrain-conduit-lit").toEqual("evidence_backed")
      assert(
        snap.unrunDilocoConduitStatus === "inactive",
        "no-receipt-no-light-diloco",
        `Unverified Tassadar DiLoCo conduit lit prematurely (${snap.unrunDilocoConduitStatus}) without dereferenceable receipt`
      )
    }
    if (snap.view === "curves") {
      expect(snap.curveSvgPresent, "curves-svg-present").toEqual(true)
    }
    if (snap.view === "receipts") {
      expect(snap.checkpointsPresent, "receipts-checkpoints-present").toEqual(true)
    }
  }
})
