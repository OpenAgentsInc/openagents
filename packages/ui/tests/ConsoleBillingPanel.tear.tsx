/**
 * Tear Browser Component Model Test (`@anomaly/tear-browser`, `*.tear.tsx`)
 * for `@openagentsinc/ui` `ConsoleBillingPanel`.
 *
 * Mounts the real `ConsoleBillingPanel` in headless Chromium, explores reachable UI states
 * (Add Funds drawer, top-up amount selection, Redeem Code drawer, Auto-Recharge toggle),
 * and proves OpenAgents v1.0 USD-only copy invariants (never sats/Bitcoin/Lightning).
 */
import { Effect, Layer, Schema } from "effect"
import { BrowserHost, Html } from "effect/ui/html"
import { assert, choice, expect, test, type Choice } from "@anomaly/tear/mbt"
import { browser, type MountContext } from "@anomaly/tear-browser"
import { ConsoleBillingPanel } from "../src/ConsoleBillingPanel.ts"

const BillingModel = Schema.Struct({
  balanceUsdMicros: Schema.Number,
  addFundsOpen: Schema.Boolean,
  redeemOpen: Schema.Boolean,
  autoRechargeEnabled: Schema.Boolean,
  selectedTopUpUsd: Schema.Number,
  topUpsSubmitted: Schema.Number
})

const BillingMsg = Schema.Union([
  Schema.TaggedStruct("ToggleAddFunds", { open: Schema.Boolean }),
  Schema.TaggedStruct("SelectTopUp", { amountUsd: Schema.Number }),
  Schema.TaggedStruct("SubmitTopUp", {}),
  Schema.TaggedStruct("ToggleRedeem", { open: Schema.Boolean }),
  Schema.TaggedStruct("ToggleAutoRecharge", { enabled: Schema.Boolean })
])

export function mount(root: HTMLElement, ctx: MountContext): void {
  const leakSatsBug = ctx.bug === "leak-sats-label"

  const Demo = Html.component({
    name: "TearBillingDemo",
    model: BillingModel,
    message: BillingMsg,
    restore: false
  }).make({
    init: () => ({
      balanceUsdMicros: 25_000_000,
      addFundsOpen: false,
      redeemOpen: false,
      autoRechargeEnabled: false,
      selectedTopUpUsd: 25,
      topUpsSubmitted: 0
    }),
    update: {
      ToggleAddFunds: ($, msg) => $.evolve({ addFundsOpen: msg.open }),
      SelectTopUp: ($, msg) => $.evolve({ selectedTopUpUsd: msg.amountUsd }),
      SubmitTopUp: ($) =>
        $.evolve({
          balanceUsdMicros: $.model.balanceUsdMicros + $.model.selectedTopUpUsd * 1_000_000,
          addFundsOpen: false,
          topUpsSubmitted: $.model.topUpsSubmitted + 1
        }),
      ToggleRedeem: ($, msg) => $.evolve({ redeemOpen: msg.open }),
      ToggleAutoRecharge: ($, msg) => $.evolve({ autoRechargeEnabled: msg.enabled })
    },
    view: (h, model) =>
      h.div
        .attrs({
          style: "background:#000;color:#fff;padding:24px;min-height:100vh",
          "data-testid": "tear-billing-root",
          "data-balance": String(model.balanceUsdMicros),
          "data-add-funds": model.addFundsOpen ? "1" : "0",
          "data-redeem": model.redeemOpen ? "1" : "0",
          "data-topups": String(model.topUpsSubmitted)
        })
        .children(
          ConsoleBillingPanel(h, {
            balanceUsdMicros: model.balanceUsdMicros,
            planLabel: leakSatsBug ? "Pro (500 sats)" : "Pro",
            billingModelLabel: "Pay as you go",
            autoRecharge: {
              enabled: model.autoRechargeEnabled,
              thresholdUsd: 10,
              rechargeAmountUsd: 25,
              updatedAtMs: null
            },
            history: [],
            addFundsOpen: model.addFundsOpen,
            selectedTopUpUsd: model.selectedTopUpUsd,
            redeemOpen: model.redeemOpen,
            stripeTopUpConfigured: true,
            testId: "tear-billing",
            onToggleAddFunds: (open) => ({ _tag: "ToggleAddFunds", open }),
            onSelectTopUpUsd: (amountUsd) => ({ _tag: "SelectTopUp", amountUsd }),
            onSubmitTopUp: { _tag: "SubmitTopUp" },
            onToggleRedeem: (open) => ({ _tag: "ToggleRedeem", open }),
            onToggleAutoRecharge: (enabled) => ({ _tag: "ToggleAutoRecharge", enabled })
          })
        )
  })

  Layer.launch(BrowserHost.mount(Demo, {}, root, { head: false })).pipe(Effect.runFork)
}

export type BillingUiAction =
  | { readonly op: "toggleAddFunds" }
  | { readonly op: "selectAmount"; readonly usd: 10 | 25 | 50 }
  | { readonly op: "toggleRedeem" }

export interface BillingUiSnapshot {
  readonly balanceUsdMicros: number
  readonly addFundsOpen: boolean
  readonly redeemOpen: boolean
  readonly hasForbiddenCryptoCopy: boolean
  readonly hasUsdDollarSign: boolean
}

const uiHost = browser<void, BillingUiAction, BillingUiSnapshot>({
  viewport: { width: 1024, height: 720 },
  act: async (page, action) => {
    await page.evaluate((act) => {
      const buttons = [...document.querySelectorAll<HTMLButtonElement>("button")]
      if (act.op === "toggleAddFunds") {
        buttons.find((b) => /add funds/i.test(b.textContent ?? ""))?.click()
      } else if (act.op === "selectAmount") {
        const re = new RegExp(`^\\$${act.usd}$`)
        buttons.find((b) => re.test((b.textContent ?? "").trim()))?.click()
      } else {
        buttons.find((b) => /redeem/i.test(b.textContent ?? ""))?.click()
      }
    }, action)
    return { ok: true }
  },
  observe: async (page) =>
    page.evaluate(() => {
      const root = document.querySelector<HTMLElement>('[data-testid="tear-billing-root"]')
      const text = (root?.textContent ?? "").toLowerCase()
      return {
        balanceUsdMicros: Number(root?.getAttribute("data-balance") ?? "0"),
        addFundsOpen: root?.getAttribute("data-add-funds") === "1",
        redeemOpen: root?.getAttribute("data-redeem") === "1",
        hasForbiddenCryptoCopy: /\b(sats|bitcoin|lightning)\b/.test(text),
        hasUsdDollarSign: text.includes("$")
      }
    })
})

export default test<{ readonly ui: BillingUiAction }, { seq: number }, { ui: typeof uiHost }>({
  id: "ui-console-billing-panel",
  description: "Browser UI state-tree exploration of ConsoleBillingPanel USD-only invariants",
  bug: "leak-sats-label",
  maxSteps: 8,
  hosts: { ui: uiHost },

  state: () => ({ seq: 1 }),

  choices(): Choice<{ readonly ui: BillingUiAction }>[] {
    return [
      choice({ ui: { op: "toggleAddFunds" } }, 4),
      choice({ ui: { op: "selectAmount", usd: 10 } }, 2),
      choice({ ui: { op: "selectAmount", usd: 50 } }, 2),
      choice({ ui: { op: "toggleRedeem" } }, 3)
    ]
  },

  check(w) {
    const snap = w.snapshots.ui
    expect(snap.hasForbiddenCryptoCopy, "usd-only-no-sats-or-bitcoin").toEqual(false)
    expect(snap.hasUsdDollarSign, "renders-usd-credits").toEqual(true)
    assert(snap.balanceUsdMicros >= 0, "balance-non-negative", "balance went negative")
  }
})
