import type { BillingHistoryRow } from "@openagentsinc/shared/billing.ts"
import { ConsoleBillingPanel } from "./ConsoleBillingPanel.ts"
import { control, defineStories } from "./library/story.ts"

const SAMPLE_HISTORY: ReadonlyArray<BillingHistoryRow> = [
  {
    id: "grant_monthly",
    kind: "grant",
    typeLabel: "Monthly credit",
    amountUsdMicros: 5_000_000,
    remainingUsdMicros: 5_000_000,
    expiresAtMs: Date.UTC(2026, 11, 17, 0, 0),
    createdAtMs: Date.UTC(2026, 10, 17, 0, 0),
    status: "active",
    reason: "monthly_starter_credit",
    model: null
  },
  {
    id: "grant_topup_1",
    kind: "grant",
    typeLabel: "Purchased credit",
    amountUsdMicros: 25_000_000,
    remainingUsdMicros: 19_450_000,
    expiresAtMs: Date.UTC(2027, 9, 12, 0, 0),
    createdAtMs: Date.UTC(2026, 9, 12, 18, 29),
    status: "paid",
    reason: "stripe_checkout_topup",
    model: null
  },
  {
    id: "usage_1",
    kind: "debit",
    typeLabel: "API usage",
    amountUsdMicros: 900_000,
    remainingUsdMicros: null,
    expiresAtMs: null,
    createdAtMs: Date.UTC(2026, 10, 2, 12, 8),
    status: "settled",
    reason: "chat_completion",
    model: "openagents/pq4a-confidential"
  }
]

export default defineStories({
  group: "Patterns",
  title: "ConsoleBillingPanel",
  covers: ["ConsoleBillingPanel"],
  status: "stable",
  tokens: [
    "--oa-void",
    "--oa-surface-0",
    "--oa-surface-1",
    "--oa-hairline",
    "--oa-ink-primary",
    "--oa-ink-muted",
    "--oa-sem-ok",
    "--oa-sem-warn",
    "--oa-sem-alert"
  ],
  layout: "fill",
  args: {
    addFundsOpen: control.boolean(false),
    redeemOpen: control.boolean(false),
    autoRechargeEnabled: control.boolean(false),
    editingAddress: control.boolean(false),
    hasCard: control.boolean(true),
    selectedTopUpUsd: control.select([10, 25, 50, 100], 25)
  },
  render: (h, args, ctx) =>
    h.div.attrs({ "data-words": "skip" }).children(
      ConsoleBillingPanel(h, {
        balanceUsdMicros: 24_450_000,
        planLabel: "Pro",
        billingModelLabel: "Pay as you go",
        nearestExpiryMs: Date.UTC(2026, 11, 17, 0, 0),
        hasExpiringCredits: true,
        monthSpendUsdMicros: 5_550_000,
        monthlyBudgetUsdMicros: 250_000_000,
        paymentMethod: args.hasCard
          ? { brand: "Mastercard", last4: "0831", expMonth: 11, expYear: 2030 }
          : null,
        billingEmail: "chris@openagents.com",
        billingAddress: null,
        autoRecharge: {
          enabled: args.autoRechargeEnabled,
          thresholdUsd: 10,
          rechargeAmountUsd: 25,
          updatedAtMs: null
        },
        history: SAMPLE_HISTORY,
        addFundsOpen: args.addFundsOpen,
        selectedTopUpUsd: args.selectedTopUpUsd,
        redeemOpen: args.redeemOpen,
        editingAddress: args.editingAddress,
        onToggleAddFunds: (open) => ctx.set("addFundsOpen", open),
        onSelectTopUpUsd: (amt) =>
          ctx.set("selectedTopUpUsd", (amt === 10 || amt === 25 || amt === 50 || amt === 100 ? amt : 25)),
        onSubmitTopUp: ctx.action("Checkout", `$${args.selectedTopUpUsd}`),
        onToggleRedeem: (open) => ctx.set("redeemOpen", open),
        onSubmitRedeem: ctx.action("Redeem", "submit"),
        onToggleAutoRecharge: (enabled) => ctx.set("autoRechargeEnabled", enabled),
        onManagePaymentMethod: ctx.action("StripePortal", "open"),
        onToggleEditEmail: (open) => ctx.action("EditEmail", String(open)),
        onToggleEditAddress: (open) => ctx.set("editingAddress", open),
        onChangeAddressField: (field, val) => ctx.action(`Address:${field}`, val),
        onSaveAddress: ctx.action("SaveAddress", "save"),
        onExportCsv: ctx.action("ExportCsv", "billing-history.csv"),
        onSelectHistoryRow: (id) => ctx.action("SelectRow", id ?? "none")
      })
    ),
  stories: {
    Default: {
      args: { addFundsOpen: false, redeemOpen: false, autoRechargeEnabled: false, hasCard: true },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("billing-balance-amount")).toHaveText("$24.45")
    },
    AddFunds: {
      args: { addFundsOpen: true, selectedTopUpUsd: 50 },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("billing-add-funds-sheet")).toExist()
    },
    RedeemCode: {
      args: { redeemOpen: true },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("billing-redeem-sheet")).toExist()
    },
    AddressForm: {
      args: { editingAddress: true, hasCard: false },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("billing-address-form")).toExist()
    }
  },
  budget: { words: 0 }
})
