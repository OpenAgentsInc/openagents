import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import {
  DevWalletBackupStatus,
  DevWalletExitExport,
  DevWalletP2mrSweepResult,
  DevWalletPayResponse,
  DevWalletQuoteResponse,
  DevWalletRail,
  DevWalletReceiptItem,
  DevWalletReceiveResponse,
  DevWalletStatus,
  formatSatsDual
} from "@openagentsinc/shared/wallet-bridge.ts"
import { isDevWalletUiEnabled } from "@openagentsinc/shared/workspace-flags.ts"
import { Alert, Button, Input, SegmentedControl } from "@openagentsinc/ui/primitives"
import { SettingsAdvanced, SettingsRow, SettingsSection } from "@openagentsinc/ui/workbench"
import { makeDevWalletClient } from "../services/WalletClient.ts"

export const DevWalletSettingsPanelProps = Schema.Struct({})
export type DevWalletSettingsPanelProps = typeof DevWalletSettingsPanelProps.Type

const DevWalletPanelModel = Schema.Struct({
  loaded: Schema.Boolean,
  loading: Schema.Boolean,
  status: Schema.NullOr(DevWalletStatus),
  receiveRail: DevWalletRail,
  receiveAmountDraft: Schema.String,
  receiveResult: Schema.NullOr(DevWalletReceiveResponse),
  sendDestDraft: Schema.String,
  sendAmountDraft: Schema.String,
  pendingQuote: Schema.NullOr(DevWalletQuoteResponse),
  lastPay: Schema.NullOr(DevWalletPayResponse),
  receipts: Schema.Array(DevWalletReceiptItem),
  backup: Schema.NullOr(DevWalletBackupStatus),
  exitExport: Schema.NullOr(DevWalletExitExport),
  p2mrDestDraft: Schema.String,
  p2mrResult: Schema.NullOr(DevWalletP2mrSweepResult),
  advancedOpen: Schema.Boolean,
  error: Schema.NullOr(Schema.String)
})

const DevWalletPanelMessage = UiSchema.TaggedEnum({
  ClickedRefresh: {},
  LoadedSnapshot: {
    status: Schema.NullOr(DevWalletStatus),
    receipts: Schema.Array(DevWalletReceiptItem),
    backup: Schema.NullOr(DevWalletBackupStatus),
    error: Schema.NullOr(Schema.String)
  },
  SelectedReceiveRail: { rail: DevWalletRail },
  UpdatedReceiveAmount: { value: Schema.String },
  ClickedReceive: {},
  SettledReceive: {
    result: Schema.NullOr(DevWalletReceiveResponse),
    error: Schema.NullOr(Schema.String)
  },
  UpdatedSendDest: { value: Schema.String },
  UpdatedSendAmount: { value: Schema.String },
  ClickedQuote: {},
  SettledQuote: {
    quote: Schema.NullOr(DevWalletQuoteResponse),
    error: Schema.NullOr(Schema.String)
  },
  ClickedConfirmSend: {},
  ClickedCancelQuote: {},
  SettledPay: {
    result: Schema.NullOr(DevWalletPayResponse),
    error: Schema.NullOr(Schema.String)
  },
  ToggledAdvanced: {},
  ClickedExportExit: {},
  SettledExportExit: {
    result: Schema.NullOr(DevWalletExitExport),
    error: Schema.NullOr(Schema.String)
  },
  UpdatedP2mrDest: { value: Schema.String },
  ClickedCheckP2mr: {},
  SettledP2mr: {
    result: Schema.NullOr(DevWalletP2mrSweepResult),
    error: Schema.NullOr(Schema.String)
  }
})

const client = makeDevWalletClient()

const FetchWalletSnapshotCommand = Command.make(
  "openagents/DevWalletFetchSnapshot",
  { args: {}, mode: "switch" },
  () =>
    Effect.gen(function* () {
      const stRes = yield* Effect.result(client.status())
      if (stRes._tag === "Failure") {
        return DevWalletPanelMessage.LoadedSnapshot({
          status: null,
          receipts: [],
          backup: null,
          error: stRes.failure.message
        })
      }
      const histRes = yield* Effect.result(client.history())
      const bkpRes = yield* Effect.result(client.backupStatus())
      return DevWalletPanelMessage.LoadedSnapshot({
        status: stRes.success,
        receipts: histRes._tag === "Success" ? [...histRes.success] : [],
        backup: bkpRes._tag === "Success" ? bkpRes.success : null,
        error: stRes.success.error ?? null
      })
    })
)

const CreateWalletReceiveCommand = Command.make(
  "openagents/DevWalletReceive",
  { args: { rail: DevWalletRail, amountSats: Schema.NullOr(Schema.Number) }, mode: "switch" },
  ({ rail, amountSats }) =>
    Effect.result(
      client.receive({
        kind: rail,
        ...(amountSats !== null ? { amountSats } : {})
      })
    ).pipe(
      Effect.map((r) =>
        r._tag === "Success"
          ? DevWalletPanelMessage.SettledReceive({
              result: r.success,
              error: r.success.error ?? null
            })
          : DevWalletPanelMessage.SettledReceive({
              result: null,
              error: r.failure.message
            })
      )
    )
)

const QuoteWalletSendCommand = Command.make(
  "openagents/DevWalletQuote",
  { args: { destination: Schema.String, amountSats: Schema.NullOr(Schema.Number) }, mode: "switch" },
  ({ destination, amountSats }) =>
    Effect.result(
      client.quote({
        destination,
        ...(amountSats !== null ? { amountSats } : {})
      })
    ).pipe(
      Effect.map((r) =>
        r._tag === "Success"
          ? DevWalletPanelMessage.SettledQuote({
              quote: r.success.ok ? r.success : null,
              error: r.success.ok ? null : (r.success.error ?? "Quote failed")
            })
          : DevWalletPanelMessage.SettledQuote({
              quote: null,
              error: r.failure.message
            })
      )
    )
)

const ConfirmWalletPayCommand = Command.make(
  "openagents/DevWalletPay",
  { args: { destination: Schema.String, amountSats: Schema.Number }, mode: "queue" },
  ({ destination, amountSats }) =>
    Effect.result(
      client.pay({
        destination,
        amountSats,
        approved: true,
        reason: "dev-wallet-ui"
      })
    ).pipe(
      Effect.map((r) =>
        r._tag === "Success"
          ? DevWalletPanelMessage.SettledPay({
              result: r.success,
              error: r.success.ok ? null : (r.success.error ?? r.success.status)
            })
          : DevWalletPanelMessage.SettledPay({
              result: null,
              error: r.failure.message
            })
      )
    )
)

const ExportWalletExitCommand = Command.make(
  "openagents/DevWalletExportExit",
  { args: {}, mode: "switch" },
  () =>
    Effect.result(client.exportExit()).pipe(
      Effect.map((r) =>
        r._tag === "Success"
          ? DevWalletPanelMessage.SettledExportExit({
              result: r.success,
              error: r.success.ok ? null : (r.success.error ?? "Export failed")
            })
          : DevWalletPanelMessage.SettledExportExit({
              result: null,
              error: r.failure.message
            })
      )
    )
)

const VerifyWalletP2mrCommand = Command.make(
  "openagents/DevWalletVerifyP2mr",
  { args: { destAddress: Schema.String, balanceSat: Schema.Number }, mode: "switch" },
  ({ destAddress, balanceSat }) =>
    Effect.result(
      client.verifyP2mrSweep({
        destAddress,
        balanceSat,
        feeSat: 1000,
        maxFeeBps: 500
      })
    ).pipe(
      Effect.map((r) =>
        r._tag === "Success"
          ? DevWalletPanelMessage.SettledP2mr({ result: r.success, error: null })
          : DevWalletPanelMessage.SettledP2mr({ result: null, error: r.failure.message })
      )
    )
)

/**
 * Dev-only feature-flagged Spark Wallet panel (`#14554`).
 * Renders nothing when `isDevWalletUiEnabled()` is false (all release builds).
 */
export const DevWalletSettingsPanel = Html.component({
  name: "DevWalletSettingsPanel",
  props: DevWalletSettingsPanelProps,
  model: DevWalletPanelModel,
  message: DevWalletPanelMessage,
  restore: (model) => ({
    ...model,
    loading: false,
    pendingQuote: null,
    error: null
  })
}).make({
  init: () => ({
    loaded: false,
    loading: false,
    status: null,
    receiveRail: "spark",
    receiveAmountDraft: "",
    receiveResult: null,
    sendDestDraft: "",
    sendAmountDraft: "",
    pendingQuote: null,
    lastPay: null,
    receipts: [],
    backup: null,
    exitExport: null,
    p2mrDestDraft: "",
    p2mrResult: null,
    advancedOpen: false,
    error: null
  }),

  update: {
    ClickedRefresh: ($) =>
      $.evolve({ loading: true, error: null }).run(FetchWalletSnapshotCommand.make({})),

    LoadedSnapshot: ($, { status, receipts, backup, error }) =>
      $.evolve({
        loaded: true,
        loading: false,
        status,
        receipts,
        backup,
        error
      }),

    SelectedReceiveRail: ($, { rail }) =>
      $.evolve({
        receiveRail: rail,
        receiveResult: null
      }),

    UpdatedReceiveAmount: ($, { value }) =>
      $.evolve({ receiveAmountDraft: value }),

    ClickedReceive: ($) => {
      const parsedAmt = Number($.model.receiveAmountDraft.trim())
      const amountSats =
        $.model.receiveAmountDraft.trim().length > 0 &&
        Number.isSafeInteger(parsedAmt) &&
        parsedAmt > 0
          ? parsedAmt
          : null
      return $.evolve({ loading: true, error: null }).run(
        CreateWalletReceiveCommand.make({ rail: $.model.receiveRail, amountSats })
      )
    },

    SettledReceive: ($, { result, error }) =>
      $.evolve({
        loading: false,
        receiveResult: result,
        error
      }),

    UpdatedSendDest: ($, { value }) =>
      $.evolve({
        sendDestDraft: value,
        pendingQuote: null
      }),

    UpdatedSendAmount: ($, { value }) =>
      $.evolve({
        sendAmountDraft: value,
        pendingQuote: null
      }),

    ClickedQuote: ($) => {
      const destination = $.model.sendDestDraft.trim()
      if (!destination) {
        return $.evolve({ error: "Destination required." })
      }
      const parsedAmt = Number($.model.sendAmountDraft.trim())
      const amountSats =
        $.model.sendAmountDraft.trim().length > 0 &&
        Number.isSafeInteger(parsedAmt) &&
        parsedAmt > 0
          ? parsedAmt
          : null
      return $.evolve({
        loading: true,
        error: null,
        pendingQuote: null,
        lastPay: null
      }).run(QuoteWalletSendCommand.make({ destination, amountSats }))
    },

    SettledQuote: ($, { quote, error }) =>
      $.evolve({
        loading: false,
        pendingQuote: quote,
        error
      }),

    ClickedCancelQuote: ($) => $.evolve({ pendingQuote: null }),

    ClickedConfirmSend: ($) => {
      const q = $.model.pendingQuote
      if (!q) return $.model
      return $.evolve({ loading: true, error: null }).run(
        ConfirmWalletPayCommand.make({
          destination: $.model.sendDestDraft.trim(),
          amountSats: q.amountSats
        })
      )
    },

    SettledPay: ($, { result, error }) =>
      $.evolve({
        loading: false,
        pendingQuote: null,
        lastPay: result,
        error
      }).run(FetchWalletSnapshotCommand.make({})),

    ToggledAdvanced: ($) => $.evolve({ advancedOpen: !$.model.advancedOpen }),

    ClickedExportExit: ($) =>
      $.evolve({ loading: true, error: null }).run(ExportWalletExitCommand.make({})),

    SettledExportExit: ($, { result, error }) =>
      $.evolve({
        loading: false,
        exitExport: result,
        error
      }),

    UpdatedP2mrDest: ($, { value }) =>
      $.evolve({
        p2mrDestDraft: value,
        p2mrResult: null
      }),

    ClickedCheckP2mr: ($) => {
      const bal = $.model.status?.balanceSats ?? 100_000
      return $.evolve({ loading: true, error: null }).run(
        VerifyWalletP2mrCommand.make({
          destAddress: $.model.p2mrDestDraft.trim(),
          balanceSat: bal > 0 ? bal : 100_000
        })
      )
    },

    SettledP2mr: ($, { result, error }) =>
      $.evolve({
        loading: false,
        p2mrResult: result,
        error
      })
  },

  view: (h, model) => {
    if (!isDevWalletUiEnabled()) {
      return h.span.attrs({ "data-testid": "dev-wallet-disabled" }).children()
    }

    const dual = formatSatsDual(model.status?.balanceSats ?? 0)
    return h.div.attrs({ "data-testid": "dev-wallet-panel" }).children(
      SettingsSection(h, {
        key: "dev-wallet-overview",
        title: "Spark Wallet (Dev)",
        rows: [
          SettingsRow(h, {
            key: "dev-wallet-balance",
            icon: "shield",
            pair: {
              primary: dual.sats,
              muted: `${dual.btc} · ${model.status?.network ?? "regtest"}`
            },
            control: Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "xs",
              disabled: model.loading,
              attrs: { "data-testid": "dev-wallet-refresh" },
              onClick: DevWalletPanelMessage.ClickedRefresh(),
              children: "Refresh"
            })
          }),
          model.status?.sparkAddress
            ? SettingsRow(h, {
                key: "dev-wallet-address",
                icon: "key",
                pair: {
                  primary: "Spark address",
                  muted: model.status.sparkAddress
                }
              })
            : null,
          SettingsRow(h, {
            key: "dev-wallet-limit",
            icon: "activity",
            pair: {
              primary: "Daily limit",
              muted: `${(model.status?.dailyRemainingSats ?? 20_000).toLocaleString("en-US")} / ${(model.status?.dailyLimitSats ?? 20_000).toLocaleString("en-US")} sats`
            }
          })
        ],
        after: [
          model.error !== null
            ? Alert(h, { color: "danger", description: model.error })
            : null
        ]
      }),
      SettingsSection(h, {
        key: "dev-wallet-receive",
        title: "Receive",
        rows: [
          SettingsRow(h, {
            key: "dev-wallet-receive-rail",
            icon: "download",
            label: "Rail",
            control: SegmentedControl(h, {
              size: "sm",
              ariaLabel: "Receive rail",
              value: model.receiveRail,
              options: [
                { value: "spark", label: "Spark" },
                { value: "lightning", label: "Lightning" },
                { value: "bitcoin", label: "On-chain" }
              ],
              onChange: (value) =>
                DevWalletPanelMessage.SelectedReceiveRail({
                  rail: value === "lightning" || value === "bitcoin" ? value : "spark"
                })
            })
          }),
          SettingsRow(h, {
            key: "dev-wallet-receive-amt",
            icon: "sliders",
            label: "Amount (sats)",
            control: h.div.class("oa-settings-value").children(
              Input(h, {
                size: "xs",
                value: model.receiveAmountDraft,
                placeholder: "Optional",
                attrs: { "data-testid": "dev-wallet-receive-amount" },
                onInput: (value) => DevWalletPanelMessage.UpdatedReceiveAmount({ value })
              }),
              Button(h, {
                color: "primary",
                size: "xs",
                disabled: model.loading,
                loading: model.loading,
                attrs: { "data-testid": "dev-wallet-receive-btn" },
                onClick: DevWalletPanelMessage.ClickedReceive(),
                children: "Create"
              })
            )
          }),
          model.receiveResult !== null
            ? SettingsRow(h, {
                key: "dev-wallet-receive-out",
                icon: "check",
                pair: {
                  primary: model.receiveResult.kind,
                  muted: model.receiveResult.paymentRequest
                },
                testId: "dev-wallet-receive-result"
              })
            : null
        ]
      }),
      SettingsSection(h, {
        key: "dev-wallet-send",
        title: "Send",
        rows: [
          SettingsRow(h, {
            key: "dev-wallet-send-dest",
            icon: "send",
            label: "Destination",
            control: Input(h, {
              size: "xs",
              value: model.sendDestDraft,
              placeholder: "spark1... or lnbc...",
              attrs: { "data-testid": "dev-wallet-send-dest" },
              onInput: (value) => DevWalletPanelMessage.UpdatedSendDest({ value })
            })
          }),
          SettingsRow(h, {
            key: "dev-wallet-send-amt",
            icon: "sliders",
            label: "Sats",
            control: h.div.class("oa-settings-value").children(
              Input(h, {
                size: "xs",
                value: model.sendAmountDraft,
                placeholder: "100",
                attrs: { "data-testid": "dev-wallet-send-amount" },
                onInput: (value) => DevWalletPanelMessage.UpdatedSendAmount({ value })
              }),
              Button(h, {
                color: "secondary",
                size: "xs",
                disabled: model.loading,
                attrs: { "data-testid": "dev-wallet-quote-btn" },
                onClick: DevWalletPanelMessage.ClickedQuote(),
                children: "Quote"
              })
            )
          }),
          model.pendingQuote !== null
            ? SettingsRow(h, {
                key: "dev-wallet-quote-confirm",
                icon: "check",
                pair: {
                  primary: `${model.pendingQuote.amountSats} sats (+${model.pendingQuote.feeSats} fee)`,
                  muted: model.pendingQuote.rail
                },
                control: h.div.class("oa-settings-value").children(
                  Button(h, {
                    color: "primary",
                    size: "xs",
                    disabled: model.loading,
                    loading: model.loading,
                    attrs: { "data-testid": "dev-wallet-confirm-send" },
                    onClick: DevWalletPanelMessage.ClickedConfirmSend(),
                    children: "Confirm"
                  }),
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    onClick: DevWalletPanelMessage.ClickedCancelQuote(),
                    children: "Cancel"
                  })
                )
              })
            : null,
          model.lastPay !== null
            ? SettingsRow(h, {
                key: "dev-wallet-last-pay",
                icon: "activity",
                pair: {
                  primary: model.lastPay.status,
                  muted: model.lastPay.paymentId ?? model.lastPay.error ?? ""
                },
                testId: "dev-wallet-pay-result"
              })
            : null
        ],
        after: [
          SettingsAdvanced(h, {
            id: "dev-wallet-advanced",
            label: "Custody",
            openIds: model.advancedOpen ? ["dev-wallet-advanced"] : [],
            onToggle: () => DevWalletPanelMessage.ToggledAdvanced(),
            rows: [
              SettingsRow(h, {
                key: "dev-wallet-backup",
                icon: "lock",
                pair: {
                  primary: model.backup?.custodyKind ?? "Custody",
                  muted: model.backup?.hasExitBackup ? "Exit state synced" : "No exit state"
                },
                control: Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  disabled: model.loading,
                  attrs: { "data-testid": "dev-wallet-export-exit" },
                  onClick: DevWalletPanelMessage.ClickedExportExit(),
                  children: "Export exit"
                })
              }),
              model.exitExport !== null
                ? SettingsRow(h, {
                    key: "dev-wallet-exit-sha",
                    icon: "check",
                    pair: {
                      primary: `${model.exitExport.byteLength} B`,
                      muted: model.exitExport.sha256Hex.slice(0, 16)
                    }
                  })
                : null,
              SettingsRow(h, {
                key: "dev-wallet-p2mr",
                icon: "shield",
                label: "BIP-360 bc1z",
                control: h.div.class("oa-settings-value").children(
                  Input(h, {
                    size: "xs",
                    value: model.p2mrDestDraft,
                    placeholder: "bc1z...",
                    attrs: { "data-testid": "dev-wallet-p2mr-dest" },
                    onInput: (value) => DevWalletPanelMessage.UpdatedP2mrDest({ value })
                  }),
                  Button(h, {
                    color: "secondary",
                    size: "xs",
                    disabled: model.loading,
                    attrs: { "data-testid": "dev-wallet-p2mr-check" },
                    onClick: DevWalletPanelMessage.ClickedCheckP2mr(),
                    children: "Verify"
                  })
                )
              }),
              model.p2mrResult !== null
                ? SettingsRow(h, {
                    key: "dev-wallet-p2mr-out",
                    icon: model.p2mrResult.admitted ? "check" : "shield",
                    pair: {
                      primary: model.p2mrResult.admitted ? "Admitted" : "Refused",
                      muted: model.p2mrResult.message
                    },
                    testId: "dev-wallet-p2mr-result"
                  })
                : null
            ]
          })
        ]
      })
    )
  }
})
