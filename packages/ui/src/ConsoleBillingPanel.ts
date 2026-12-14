import type { Html } from "effect/ui/html"
import {
  formatBillingAddress,
  type AutoRechargeSummary,
  type BillingAddress,
  type BillingHistoryRow,
  type PaymentMethodSummary
} from "@openagentsinc/shared/billing.ts"
import { formatCreditExpiryRemaining, formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import { Alert } from "./Alert.ts"
import { Button, ButtonLink } from "./Button.ts"
import { Icon } from "./Icon.ts"
import { Input } from "./Input.ts"
import { RingGlyph } from "./RingGlyph.ts"
import { Switch } from "./Switch.ts"

/**
 * Reusable Darklit v2 Billing & Credits Console Panel (`@openagentsinc/ui`).
 *
 * Covers Available credits (+ Add funds, Redeem code, Auto-recharge),
 * Payment method, Billing email, Billing address, Plan strip, and
 * exportable Billing history table. USD credits only (zero sats/Bitcoin/Wallet).
 */

export interface ConsoleBillingPanelOptions<Msg> {
  readonly balanceUsdMicros: number
  readonly planLabel: string
  readonly billingModelLabel: string
  readonly nearestExpiryMs?: number | null | undefined
  readonly hasExpiringCredits?: boolean | undefined
  readonly monthSpendUsdMicros?: number | undefined
  readonly monthlyBudgetUsdMicros?: number | null | undefined
  readonly topUpPresetsUsd?: ReadonlyArray<number> | undefined
  readonly stripeTopUpConfigured?: boolean | undefined
  readonly stripePortalAvailable?: boolean | undefined

  readonly paymentMethod?: PaymentMethodSummary | null | undefined
  readonly billingEmail?: string | null | undefined
  readonly billingAddress?: BillingAddress | null | undefined
  readonly autoRecharge: AutoRechargeSummary
  readonly history: ReadonlyArray<BillingHistoryRow>
  readonly selectedHistoryId?: string | null | undefined

  // Interactive UI state (controlled by parent page or /library story)
  readonly addFundsOpen?: boolean | undefined
  readonly selectedTopUpUsd?: number | undefined
  readonly customTopUpDraft?: string | undefined
  readonly checkoutBusy?: boolean | undefined

  readonly redeemOpen?: boolean | undefined
  readonly redeemCodeDraft?: string | undefined
  readonly redeemBusy?: boolean | undefined

  readonly autoRechargeOpen?: boolean | undefined
  readonly autoRechargeThresholdDraft?: string | undefined
  readonly autoRechargeAmountDraft?: string | undefined
  readonly autoRechargeBusy?: boolean | undefined

  readonly editingEmail?: boolean | undefined
  readonly emailDraft?: string | undefined
  readonly savingEmail?: boolean | undefined

  readonly editingAddress?: boolean | undefined
  readonly addressLine1Draft?: string | undefined
  readonly addressLine2Draft?: string | undefined
  readonly addressCityDraft?: string | undefined
  readonly addressStateDraft?: string | undefined
  readonly addressPostalDraft?: string | undefined
  readonly addressCountryDraft?: string | undefined
  readonly savingAddress?: boolean | undefined

  readonly portalBusy?: boolean | undefined
  readonly notice?: string | null | undefined
  readonly error?: string | null | undefined
  readonly pricingHref?: string | undefined
  readonly testId?: string | undefined

  // Handlers
  readonly onToggleAddFunds?: ((open: boolean) => Msg) | undefined
  readonly onSelectTopUpUsd?: ((amountUsd: number) => Msg) | undefined
  readonly onChangeCustomTopUp?: ((value: string) => Msg) | undefined
  readonly onSubmitTopUp?: Msg | undefined

  readonly onToggleRedeem?: ((open: boolean) => Msg) | undefined
  readonly onChangeRedeemCode?: ((value: string) => Msg) | undefined
  readonly onSubmitRedeem?: Msg | undefined

  readonly onToggleAutoRecharge?: ((enabled: boolean) => Msg) | undefined
  readonly onToggleAutoRechargeConfig?: ((open: boolean) => Msg) | undefined
  readonly onChangeAutoRechargeThreshold?: ((value: string) => Msg) | undefined
  readonly onChangeAutoRechargeAmount?: ((value: string) => Msg) | undefined
  readonly onSaveAutoRecharge?: Msg | undefined

  readonly onManagePaymentMethod?: Msg | undefined

  readonly onToggleEditEmail?: ((open: boolean) => Msg) | undefined
  readonly onChangeEmailDraft?: ((value: string) => Msg) | undefined
  readonly onSaveEmail?: Msg | undefined

  readonly onToggleEditAddress?: ((open: boolean) => Msg) | undefined
  readonly onChangeAddressField?: (
    field: "line1" | "line2" | "city" | "state" | "postalCode" | "country",
    value: string
  ) => Msg
  readonly onSaveAddress?: Msg | undefined

  readonly onExportCsv?: Msg | undefined
  readonly onSelectHistoryRow?: ((id: string | null) => Msg) | undefined
}

const formatUtcDate = (ms: number | null | undefined): string => {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) return "—"
  const d = new Date(ms)
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric"
  }).format(d)
}

const formatUtcTime = (ms: number): string => {
  if (!Number.isFinite(ms) || ms <= 0) return ""
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    hour: "numeric",
    minute: "2-digit",
    hour12: true
  }).format(new Date(ms))
}

const statusToneForRow = (
  status: BillingHistoryRow["status"]
): { readonly label: string; readonly tone: "ok" | "alert" | "warn" | "idle" } => {
  switch (status) {
    case "paid":
      return { label: "Paid", tone: "ok" }
    case "active":
      return { label: "Active", tone: "ok" }
    case "settled":
      return { label: "Settled", tone: "ok" }
    case "failed":
      return { label: "Failed", tone: "alert" }
    case "expired":
      return { label: "Expired", tone: "warn" }
    case "draft":
      return { label: "Draft", tone: "idle" }
  }
}

export const ConsoleBillingPanel = <Msg>(
  h: Html.H<Msg>,
  options: ConsoleBillingPanelOptions<Msg>
) => {
  const presets = options.topUpPresetsUsd ?? [10, 25, 50, 100]
  const balanceText = formatUsdCredits(options.balanceUsdMicros)
  const expiryRemaining = formatCreditExpiryRemaining(options.nearestExpiryMs)
  const formattedAddress = formatBillingAddress(options.billingAddress)
  const selectedTopUp = options.selectedTopUpUsd ?? 25
  const customDraft = (options.customTopUpDraft ?? "").trim()
  const parsedCustom = customDraft.length > 0 ? Math.trunc(Number(customDraft)) : null
  const effectiveTopUpUsd =
    parsedCustom !== null && Number.isFinite(parsedCustom) && parsedCustom >= 5
      ? parsedCustom
      : selectedTopUp

  const selectedRow =
    options.selectedHistoryId !== null && options.selectedHistoryId !== undefined
      ? (options.history.find((r) => r.id === options.selectedHistoryId) ?? null)
      : null

  return h.div
    .class("oa-console-billing")
    .attrs({ "data-testid": options.testId ?? "console-billing-panel" })
    .children(
      options.error !== null && options.error !== undefined && options.error.trim().length > 0
        ? Alert(h, {
            color: "danger",
            title: options.error,
            attrs: { "data-testid": "billing-error-alert" }
          })
        : null,
      options.notice !== null && options.notice !== undefined && options.notice.trim().length > 0
        ? Alert(h, {
            color: "success",
            title: options.notice,
            attrs: { "data-testid": "billing-notice-alert" }
          })
        : null,

      h.div.class("oa-console-billing-grid").children(
        // Left card: Available credits + Add funds + Redeem code + Auto-recharge
        h.section
          .class("oa-console-card oa-console-credits-card")
          .attrs({ "data-testid": "billing-credits-card" })
          .children(
            h.div.class("oa-console-card-head").children(
              h.h2.class("oa-console-card-title").children("Available credits"),
              h.span.class("oa-console-muted-meta").children(
                `${options.planLabel} · ${options.billingModelLabel}`
              )
            ),
            h.div
              .class("oa-console-balance-figure")
              .attrs({ "data-testid": "billing-balance-amount" })
              .children(balanceText),
            options.hasExpiringCredits === true || expiryRemaining !== null
              ? h.div.class("oa-console-expiry-note").children(
                  h.span.class("oa-console-dotted").children("Includes expiring credits"),
                  expiryRemaining !== null
                    ? h.span.class("oa-console-muted-meta").children(expiryRemaining)
                    : null
                )
              : null,

            h.div.class("oa-console-card-actions-col").children(
              Button(h, {
                variant: "solid",
                color: "primary",
                size: "sm",
                block: true,
                attrs: { "data-testid": "billing-add-funds-btn" },
                ...(options.onToggleAddFunds !== undefined
                  ? { onClick: options.onToggleAddFunds(!(options.addFundsOpen === true)) }
                  : {}),
                children: [Icon(h, { name: "plus", size: 14 }), h.span("Add funds")]
              }),
              options.addFundsOpen === true
                ? h.div
                    .class("oa-console-inline-sheet")
                    .attrs({ "data-testid": "billing-add-funds-sheet" })
                    .children(
                      h.div.class("oa-console-preset-row").children(
                        ...presets.map((amt) =>
                          Button(h, {
                            key: `preset-${amt}`,
                            variant:
                              customDraft.length === 0 && selectedTopUp === amt
                                ? "solid"
                                : "outline",
                            color:
                              customDraft.length === 0 && selectedTopUp === amt
                                ? "primary"
                                : "secondary",
                            size: "xs",
                            attrs: { "data-testid": `billing-preset-${amt}` },
                            ...(options.onSelectTopUpUsd !== undefined
                              ? { onClick: options.onSelectTopUpUsd(amt) }
                              : {}),
                            children: `$${amt}`
                          })
                        )
                      ),
                      h.div.class("oa-console-inline-row").children(
                        Input(h, {
                          value: options.customTopUpDraft ?? "",
                          placeholder: "Custom USD ($5–$1000)",
                          ariaLabel: "Custom USD amount",
                          size: "sm",
                          testId: "billing-custom-amount-input",
                          ...(options.onChangeCustomTopUp !== undefined
                            ? { onInput: options.onChangeCustomTopUp }
                            : {})
                        }),
                        Button(h, {
                          variant: "solid",
                          color: "primary",
                          size: "sm",
                          loading: options.checkoutBusy === true,
                          disabled: options.checkoutBusy === true,
                          attrs: { "data-testid": "billing-checkout-submit" },
                          ...(options.onSubmitTopUp !== undefined
                            ? { onClick: options.onSubmitTopUp }
                            : {}),
                          children: `Pay $${effectiveTopUpUsd}`
                        })
                      )
                    )
                : null,

              Button(h, {
                variant: "outline",
                color: "secondary",
                size: "sm",
                block: true,
                attrs: { "data-testid": "billing-redeem-toggle" },
                ...(options.onToggleRedeem !== undefined
                  ? { onClick: options.onToggleRedeem(!(options.redeemOpen === true)) }
                  : {}),
                children: "Redeem code"
              }),
              options.redeemOpen === true
                ? h.div
                    .class("oa-console-inline-sheet")
                    .attrs({ "data-testid": "billing-redeem-sheet" })
                    .children(
                      h.div.class("oa-console-inline-row").children(
                        Input(h, {
                          value: options.redeemCodeDraft ?? "",
                          placeholder: "Enter code",
                          ariaLabel: "Credit code",
                          size: "sm",
                          testId: "billing-redeem-input",
                          ...(options.onChangeRedeemCode !== undefined
                            ? { onInput: options.onChangeRedeemCode }
                            : {})
                        }),
                        Button(h, {
                          variant: "solid",
                          color: "primary",
                          size: "sm",
                          loading: options.redeemBusy === true,
                          disabled:
                            options.redeemBusy === true ||
                            (options.redeemCodeDraft ?? "").trim().length === 0,
                          attrs: { "data-testid": "billing-redeem-submit" },
                          ...(options.onSubmitRedeem !== undefined
                            ? { onClick: options.onSubmitRedeem }
                            : {}),
                          children: "Redeem"
                        })
                      )
                    )
                : null
            ),

            h.div.class("oa-console-card-divider"),

            h.div.class("oa-console-autorecharge-row").children(
              h.div.class("oa-console-autorecharge-copy").children(
                h.span.class("oa-console-label").children("Auto-recharge"),
                h.span.class("oa-console-muted-meta").children(
                  options.autoRecharge.enabled
                    ? `+$${options.autoRecharge.rechargeAmountUsd} below $${options.autoRecharge.thresholdUsd}`
                    : "Off"
                )
              ),
              h.div.class("oa-console-inline-actions").children(
                options.onToggleAutoRechargeConfig !== undefined
                  ? Button(h, {
                      variant: "ghost",
                      color: "secondary",
                      size: "xs",
                      attrs: { "data-testid": "billing-autorecharge-edit" },
                      onClick: options.onToggleAutoRechargeConfig(!(options.autoRechargeOpen === true)),
                      children: options.autoRechargeOpen === true ? "Close" : "Configure"
                    })
                  : null,
                Switch(h, {
                  checked: options.autoRecharge.enabled,
                  disabled: options.onToggleAutoRecharge === undefined,
                  ariaLabel: "Auto-recharge",
                  testId: "billing-autorecharge-switch",
                  onCheckedChange:
                    options.onToggleAutoRecharge ?? (() => undefined as unknown as Msg)
                })
              )
            ),

            options.autoRechargeOpen === true
              ? h.div
                  .class("oa-console-inline-sheet")
                  .attrs({ "data-testid": "billing-autorecharge-sheet" })
                  .children(
                    h.div.class("oa-console-field-grid-2").children(
                      h.div.class("oa-console-field").children(
                        h.span.class("oa-console-field-label").children("Threshold ($)"),
                        Input(h, {
                          value:
                            options.autoRechargeThresholdDraft ??
                            String(options.autoRecharge.thresholdUsd),
                          placeholder: "10",
                          ariaLabel: "Threshold USD",
                          size: "sm",
                          testId: "billing-autorecharge-threshold",
                          ...(options.onChangeAutoRechargeThreshold !== undefined
                            ? { onInput: options.onChangeAutoRechargeThreshold }
                            : {})
                        })
                      ),
                      h.div.class("oa-console-field").children(
                        h.span.class("oa-console-field-label").children("Top-up ($)"),
                        Input(h, {
                          value:
                            options.autoRechargeAmountDraft ??
                            String(options.autoRecharge.rechargeAmountUsd),
                          placeholder: "25",
                          ariaLabel: "Top-up USD",
                          size: "sm",
                          testId: "billing-autorecharge-amount",
                          ...(options.onChangeAutoRechargeAmount !== undefined
                            ? { onInput: options.onChangeAutoRechargeAmount }
                            : {})
                        })
                      )
                    ),
                    h.div.class("oa-console-sheet-foot").children(
                      Button(h, {
                        variant: "solid",
                        color: "primary",
                        size: "xs",
                        loading: options.autoRechargeBusy === true,
                        disabled: options.autoRechargeBusy === true,
                        attrs: { "data-testid": "billing-autorecharge-save" },
                        ...(options.onSaveAutoRecharge !== undefined
                          ? { onClick: options.onSaveAutoRecharge }
                          : {}),
                        children: "Save"
                      })
                    )
                  )
              : null
          ),

        // Right column stack: Payment method, Billing email, Billing address
        h.div.class("oa-console-billing-side").children(
          // Payment method
          h.section
            .class("oa-console-card")
            .attrs({ "data-testid": "billing-payment-card" })
            .children(
              h.div.class("oa-console-card-head").children(
                h.h2.class("oa-console-card-title").children("Payment method"),
                Button(h, {
                  variant: "ghost",
                  color: "secondary",
                  size: "xs",
                  loading: options.portalBusy === true,
                  disabled: options.portalBusy === true,
                  attrs: {
                    "aria-label": "Manage payment method",
                    "data-testid": "billing-payment-manage"
                  },
                  ...(options.onManagePaymentMethod !== undefined
                    ? { onClick: options.onManagePaymentMethod }
                    : {}),
                  children: [Icon(h, { name: "pencil", size: 14 }), h.span("Manage")]
                })
              ),
              options.paymentMethod !== null && options.paymentMethod !== undefined
                ? h.div.class("oa-console-payment-row").children(
                    Icon(h, { name: "credit-card", size: 16 }),
                    h.span.class("oa-console-label").children(
                      `${options.paymentMethod.brand} •••• ${options.paymentMethod.last4}`
                    ),
                    h.span.class("oa-console-muted-meta").children(
                      `${String(options.paymentMethod.expMonth).padStart(2, "0")}/${String(options.paymentMethod.expYear).slice(-2)}`
                    )
                  )
                : h.div.class("oa-console-payment-row").children(
                    Icon(h, { name: "credit-card", size: 16 }),
                    h.span.class("oa-console-muted-meta").children("No card saved")
                  )
            ),

          // Billing email
          h.section
            .class("oa-console-card")
            .attrs({ "data-testid": "billing-email-card" })
            .children(
              h.div.class("oa-console-card-head").children(
                h.h2.class("oa-console-card-title").children("Billing email"),
                Button(h, {
                  variant: "ghost",
                  color: "secondary",
                  size: "xs",
                  attrs: { "data-testid": "billing-email-edit-btn" },
                  ...(options.onToggleEditEmail !== undefined
                    ? { onClick: options.onToggleEditEmail(!(options.editingEmail === true)) }
                    : {}),
                  children: options.editingEmail === true ? "Cancel" : "Edit"
                })
              ),
              options.editingEmail === true
                ? h.div.class("oa-console-inline-row").children(
                    Input(h, {
                      value: options.emailDraft ?? options.billingEmail ?? "",
                      placeholder: "billing@company.com",
                      ariaLabel: "Billing email",
                      size: "sm",
                      testId: "billing-email-input",
                      ...(options.onChangeEmailDraft !== undefined
                        ? { onInput: options.onChangeEmailDraft }
                        : {})
                    }),
                    Button(h, {
                      variant: "solid",
                      color: "primary",
                      size: "sm",
                      loading: options.savingEmail === true,
                      disabled: options.savingEmail === true,
                      attrs: { "data-testid": "billing-email-save-btn" },
                      ...(options.onSaveEmail !== undefined
                        ? { onClick: options.onSaveEmail }
                        : {}),
                      children: "Save"
                    })
                  )
                : h.span
                    .class("oa-console-value-line")
                    .attrs({ "data-testid": "billing-email-value" })
                    .children(options.billingEmail ?? "Not set")
            ),

          // Billing address
          h.section
            .class("oa-console-card")
            .attrs({ "data-testid": "billing-address-card" })
            .children(
              h.div.class("oa-console-card-head").children(
                h.h2.class("oa-console-card-title").children("Billing address"),
                formattedAddress.length > 0
                  ? Button(h, {
                      variant: "ghost",
                      color: "secondary",
                      size: "xs",
                      attrs: { "data-testid": "billing-address-edit-btn" },
                      ...(options.onToggleEditAddress !== undefined
                        ? { onClick: options.onToggleEditAddress(!(options.editingAddress === true)) }
                        : {}),
                      children: options.editingAddress === true ? "Cancel" : "Edit"
                    })
                  : null
              ),
              options.editingAddress === true
                ? h.div
                    .class("oa-console-address-form")
                    .attrs({ "data-testid": "billing-address-form" })
                    .children(
                      Input(h, {
                        value: options.addressLine1Draft ?? options.billingAddress?.line1 ?? "",
                        placeholder: "Street address",
                        ariaLabel: "Street address",
                        size: "sm",
                        testId: "billing-address-line1",
                        ...(options.onChangeAddressField !== undefined
                          ? { onInput: (v) => options.onChangeAddressField!("line1", v) }
                          : {})
                      }),
                      h.div.class("oa-console-field-grid-2").children(
                        Input(h, {
                          value: options.addressCityDraft ?? options.billingAddress?.city ?? "",
                          placeholder: "City",
                          ariaLabel: "City",
                          size: "sm",
                          testId: "billing-address-city",
                          ...(options.onChangeAddressField !== undefined
                            ? { onInput: (v) => options.onChangeAddressField!("city", v) }
                            : {})
                        }),
                        Input(h, {
                          value: options.addressStateDraft ?? options.billingAddress?.state ?? "",
                          placeholder: "State / Region",
                          ariaLabel: "State",
                          size: "sm",
                          testId: "billing-address-state",
                          ...(options.onChangeAddressField !== undefined
                            ? { onInput: (v) => options.onChangeAddressField!("state", v) }
                            : {})
                        })
                      ),
                      h.div.class("oa-console-field-grid-2").children(
                        Input(h, {
                          value:
                            options.addressPostalDraft ?? options.billingAddress?.postalCode ?? "",
                          placeholder: "Postal code",
                          ariaLabel: "Postal code",
                          size: "sm",
                          testId: "billing-address-postal",
                          ...(options.onChangeAddressField !== undefined
                            ? { onInput: (v) => options.onChangeAddressField!("postalCode", v) }
                            : {})
                        }),
                        Input(h, {
                          value:
                            options.addressCountryDraft ?? options.billingAddress?.country ?? "",
                          placeholder: "Country (US)",
                          ariaLabel: "Country",
                          size: "sm",
                          testId: "billing-address-country",
                          ...(options.onChangeAddressField !== undefined
                            ? { onInput: (v) => options.onChangeAddressField!("country", v) }
                            : {})
                        })
                      ),
                      h.div.class("oa-console-sheet-foot").children(
                        Button(h, {
                          variant: "ghost",
                          color: "secondary",
                          size: "xs",
                          ...(options.onToggleEditAddress !== undefined
                            ? { onClick: options.onToggleEditAddress(false) }
                            : {}),
                          children: "Cancel"
                        }),
                        Button(h, {
                          variant: "solid",
                          color: "primary",
                          size: "xs",
                          loading: options.savingAddress === true,
                          disabled: options.savingAddress === true,
                          attrs: { "data-testid": "billing-address-save-btn" },
                          ...(options.onSaveAddress !== undefined
                            ? { onClick: options.onSaveAddress }
                            : {}),
                          children: "Save"
                        })
                      )
                    )
                : formattedAddress.length > 0
                  ? h.span
                      .class("oa-console-value-line")
                      .attrs({ "data-testid": "billing-address-value" })
                      .children(formattedAddress)
                  : Button(h, {
                      variant: "outline",
                      color: "secondary",
                      size: "sm",
                      block: true,
                      attrs: { "data-testid": "billing-address-add-btn" },
                      ...(options.onToggleEditAddress !== undefined
                        ? { onClick: options.onToggleEditAddress(true) }
                        : {}),
                      children: "Add address"
                    })
            )
        )
      ),

      // Plan & monthly spend strip
      h.section.class("oa-console-plan-strip").attrs({ "data-testid": "billing-plan-strip" }).children(
        h.div.class("oa-console-plan-strip-left").children(
          RingGlyph(h, { state: "semantic", tone: "ok", size: 10, decorative: true }),
          h.span.class("oa-console-label").children(options.planLabel),
          h.span.class("oa-console-muted-meta").children(
            options.monthlyBudgetUsdMicros !== null && options.monthlyBudgetUsdMicros !== undefined
              ? `${formatUsdCredits(options.monthSpendUsdMicros ?? 0)} / ${formatUsdCredits(options.monthlyBudgetUsdMicros)} cap`
              : `${formatUsdCredits(options.monthSpendUsdMicros ?? 0)} this month`
          )
        ),
        h.div.class("oa-console-inline-actions").children(
          ButtonLink(h, {
            href: "/settings/rate-limits",
            variant: "ghost",
            color: "secondary",
            size: "xs",
            children: "Spend cap"
          }),
          ButtonLink(h, {
            href: options.pricingHref ?? "/pricing",
            native: true,
            variant: "outline",
            color: "secondary",
            size: "xs",
            children: "View plans"
          })
        )
      ),

      // Billing history table
      h.section
        .class("oa-console-history")
        .attrs({ "data-testid": "billing-history-section" })
        .children(
          h.div.class("oa-console-section-head").children(
            h.h2.class("oa-console-section-title").children("Billing history"),
            options.onExportCsv !== undefined
              ? Button(h, {
                  variant: "ghost",
                  color: "secondary",
                  size: "xs",
                  attrs: {
                    "aria-label": "Export billing history CSV",
                    "data-testid": "billing-history-export"
                  },
                  onClick: options.onExportCsv,
                  children: [Icon(h, { name: "download", size: 14 }), h.span("Export")]
                })
              : null
          ),

          selectedRow !== null
            ? h.div
                .class("oa-console-receipt-detail")
                .attrs({ "data-testid": "billing-receipt-detail" })
                .children(
                  h.div.class("oa-console-card-head").children(
                    h.span.class("oa-console-label").children(selectedRow.typeLabel),
                    Button(h, {
                      variant: "ghost",
                      color: "secondary",
                      size: "xs",
                      attrs: { "aria-label": "Close receipt" },
                      ...(options.onSelectHistoryRow !== undefined
                        ? { onClick: options.onSelectHistoryRow(null) }
                        : {}),
                      children: Icon(h, { name: "x", size: 14 })
                    })
                  ),
                  h.div.class("oa-console-receipt-meta").children(
                    h.span.class("oa-console-muted-meta").children(selectedRow.reason),
                    h.span.class("oa-console-label").children(formatUsdCredits(selectedRow.amountUsdMicros)),
                    selectedRow.model !== null
                      ? h.span.class("oa-console-muted-meta").children(selectedRow.model)
                      : null
                  )
                )
            : null,

          options.history.length === 0
            ? h.div
                .class("oa-console-empty")
                .attrs({ "data-testid": "billing-history-empty" })
                .children(
                  RingGlyph(h, { state: "idle", size: 10, decorative: true }),
                  h.span("No billing history")
                )
            : h.div.class("oa-console-table-wrap").children(
                h.table
                  .class("oa-console-table")
                  .attrs({ "data-testid": "billing-history-table" })
                  .children(
                    h.thead.children(
                      h.tr.children(
                        h.th.children("Type"),
                        h.th.class("oa-console-num").children("Amount"),
                        h.th.class("oa-console-num").children("Remaining"),
                        h.th.children("Expires"),
                        h.th.children("Date"),
                        h.th.children("Status"),
                        h.th.children("")
                      )
                    ),
                    h.tbody.children(
                      ...options.history.map((row) => {
                        const st = statusToneForRow(row.status)
                        return h.tr
                          .key(row.id)
                          .class("oa-console-table-row")
                          .attrs({ "data-testid": `billing-row-${row.id}` })
                          .children(
                            h.td.class("oa-console-cell-primary").children(row.typeLabel),
                            h.td.class("oa-console-num").children(
                              formatUsdCredits(row.amountUsdMicros)
                            ),
                            h.td.class("oa-console-num oa-console-cell-muted").children(
                              row.remainingUsdMicros !== null
                                ? formatUsdCredits(row.remainingUsdMicros)
                                : "—"
                            ),
                            h.td.class("oa-console-cell-muted").children(
                              formatUtcDate(row.expiresAtMs)
                            ),
                            h.td.class("oa-console-cell-muted").children(
                              h.span.class("oa-console-date-stack").children(
                                h.span(formatUtcDate(row.createdAtMs)),
                                h.span.class("oa-console-date-sub").children(
                                  formatUtcTime(row.createdAtMs)
                                )
                              )
                            ),
                            h.td.children(
                              h.span.class("oa-console-status-cell").children(
                                st.tone === "idle"
                                  ? RingGlyph(h, { state: "idle", size: 10, decorative: true })
                                  : RingGlyph(h, {
                                      state: "semantic",
                                      tone: st.tone,
                                      size: 10,
                                      decorative: true
                                    }),
                                h.span(st.label)
                              )
                            ),
                            h.td.class("oa-console-cell-actions").children(
                              options.onSelectHistoryRow !== undefined
                                ? Button(h, {
                                    variant: "ghost",
                                    color: "secondary",
                                    size: "xs",
                                    attrs: {
                                      "aria-label": `Inspect ${row.typeLabel}`,
                                      "data-testid": `billing-receipt-btn-${row.id}`
                                    },
                                    onClick: options.onSelectHistoryRow(
                                      options.selectedHistoryId === row.id ? null : row.id
                                    ),
                                    children: Icon(h, { name: "file-text", size: 14 })
                                  })
                                : null
                            )
                          )
                      })
                    )
                  )
              )
        )
    )
}
