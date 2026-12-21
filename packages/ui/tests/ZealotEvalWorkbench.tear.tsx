/**
 * Tear Browser Component Model Test (`@anomaly/tear-browser`, `*.tear.tsx`)
 * for `@openagentsinc/ui` `ZealotEvalWorkbench`.
 *
 * Mounts the real `ZealotEvalWorkbench` in headless Chromium, explores view
 * switching (`trajectory` / `thresholds` / `funnel`), task scrubbing, BIO
 * preset probes, and verifies the Ch 247 blind-split firewall invariant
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
  | { readonly op: "preset"; readonly id: "safe-rg" | "bio-secret" }
  | { readonly op: "saveFixture" }
  | { readonly op: "split"; readonly id: "dev" | "confirm" | "vault" }

export interface ZealotUiSnapshot {
  readonly view: string
  readonly selectedSplit: string
  readonly inspectorText: string
  readonly bioText: string
}

const uiHost = browser<void, ZealotUiAction, ZealotUiSnapshot>({
  viewport: { width: 1024, height: 760 },
  act: async (page, action) => {
    await page.evaluate((act) => {
      if (act.op === "view") {
        document.querySelector<HTMLButtonElement>(`[data-testid="zealot-wb-view-${act.view}"]`)?.click()
      } else if (act.op === "task") {
        document.querySelector<HTMLButtonElement>(`[data-testid="zealot-task-${act.slug}"]`)?.click()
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
      const root = document.querySelector('[data-testid="tear-zealot-root"]')
      const inspector = document.querySelector('[data-testid="zealot-split-inspector"]')
      const bio = document.querySelector('[data-testid="zealot-bio-preview"]')
      return {
        view: root?.getAttribute("data-view") ?? "trajectory",
        selectedSplit: root?.getAttribute("data-split") ?? "confirm",
        inspectorText: inspector?.textContent ?? "",
        bioText: bio?.textContent ?? ""
      }
    })
})

export default test<{ readonly ui: ZealotUiAction }, { steps: number }, { ui: typeof uiHost }>({
  id: "ui-zealot-eval-workbench",
  description: "Browser UI state-tree exploration of ZealotEvalWorkbench & Ch 247 blind-split firewall",
  bug: "leak-blind-prompt",
  maxSteps: 8,
  hosts: { ui: uiHost },

  state: () => ({ steps: 0 }),

  choices(w): Choice<{ readonly ui: ZealotUiAction }>[] {
    const snap = w.snapshots.ui
    if (snap.view !== "funnel") {
      return [
        choice({ ui: { op: "view", view: "funnel" } }, 7),
        choice({ ui: { op: "view", view: "thresholds" } }, 4),
        choice({ ui: { op: "task", slug: "html-js-filter" } }, 2)
      ]
    }
    return [
      choice({ ui: { op: "split", id: "confirm" } }, 6),
      choice({ ui: { op: "split", id: "vault" } }, 6),
      choice({ ui: { op: "split", id: "dev" } }, 2),
      choice({ ui: { op: "view", view: "thresholds" } }, 2)
    ]
  },

  check(w) {
    const snap = w.snapshots.ui
    expect(["trajectory", "thresholds", "funnel"].includes(snap.view), "valid-view").toEqual(true)
    if (snap.view === "funnel" && (snap.selectedSplit === "confirm" || snap.selectedSplit === "vault")) {
      assert(
        !snap.inspectorText.includes("LEAKED PROMPT") && !snap.inspectorText.includes("/app/"),
        "ch247-blind-split-never-leaks-prompt-or-path",
        `blind split ${snap.selectedSplit} leaked task prompt/path: ${snap.inspectorText}`
      )
    }
  }
})
