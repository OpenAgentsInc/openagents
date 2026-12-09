import {
  formatSatsDual,
  type DevWalletBackupStatus,
  type DevWalletExitExport,
  type DevWalletP2mrSweepResult,
  type DevWalletPayResponse,
  type DevWalletQuoteResponse,
  type DevWalletRail,
  type DevWalletReceiptItem,
  type DevWalletReceiveResponse,
  type DevWalletStatus
} from "@openagentsinc/shared/wallet-bridge.ts"
import type { Html } from "effect/ui/html"
import { Alert } from "../Alert.ts"
import { Badge } from "../Badge.ts"
import { Button, CopyButton } from "../Button.ts"
import { ExecutionRail, type RailStep, type RailStepState } from "../ExecutionRail.ts"
import { Icon } from "../Icon.ts"
import { Input } from "../Input.ts"
import { RingGlyph } from "../RingGlyph.ts"
import { SegmentedControl } from "../SegmentedControl.ts"
import { SettingsAdvanced, SettingsRow, SettingsSection } from "../workbench/SettingsSection.ts"

export type MeshWalletBusyAction =
  | "refresh"
  | "receive"
  | "quote"
  | "pay"
  | "export-exit"
  | "p2mr"

export interface MeshWalletViewOptions<Msg> {
  readonly status: DevWalletStatus | null
  readonly loading?: boolean | undefined
  readonly busyAction?: MeshWalletBusyAction | null | undefined
  readonly notice?: string | null | undefined
  readonly error?: string | null | undefined

  readonly receiveRail: DevWalletRail
  readonly receiveAmountDraft: string
  readonly receiveResult: DevWalletReceiveResponse | null

  readonly sendDestDraft: string
  readonly sendAmountDraft: string
  readonly pendingQuote: DevWalletQuoteResponse | null
  readonly lastPay: DevWalletPayResponse | null

  readonly receipts: ReadonlyArray<DevWalletReceiptItem>
  readonly expandedReceiptId?: string | null | undefined

  readonly advancedOpen: boolean
  readonly backup: DevWalletBackupStatus | null
  readonly exitExport: DevWalletExitExport | null
  readonly p2mrDestDraft: string
  readonly p2mrResult: DevWalletP2mrSweepResult | null

  readonly onRefresh?: Msg | undefined
  readonly onCopySparkAddress?: Msg | undefined
  readonly onSelectReceiveRail?: ((rail: DevWalletRail) => Msg | undefined) | undefined
  readonly onChangeReceiveAmount?: ((value: string) => Msg | undefined) | undefined
  readonly onCreateReceive?: Msg | undefined
  readonly onCopyReceiveRequest?: Msg | undefined
  readonly onChangeSendDest?: ((value: string) => Msg | undefined) | undefined
  readonly onChangeSendAmount?: ((value: string) => Msg | undefined) | undefined
  readonly onRequestQuote?: Msg | undefined
  readonly onConfirmSend?: Msg | undefined
  readonly onCancelQuote?: Msg | undefined
  readonly onToggleReceipt?: ((id: string, expanded: boolean) => Msg) | undefined
  readonly onToggleAdvanced?: ((open: boolean) => Msg | undefined) | undefined
  readonly onExportExit?: Msg | undefined
  readonly onChangeP2mrDest?: ((value: string) => Msg | undefined) | undefined
  readonly onVerifyP2mr?: Msg | undefined
  readonly testId?: string | undefined
}

const formatSatsCompact = (sats: number): string => {
  const safe = Number.isFinite(sats) && sats >= 0 ? Math.trunc(sats) : 0
  return safe.toLocaleString("en-US")
}

const truncateMiddle = (value: string, head = 16, tail = 8): string => {
  const trimmed = value.trim()
  if (trimmed.length <= head + tail + 1) return trimmed
  return `${trimmed.slice(0, head)}…${trimmed.slice(-tail)}`
}

const clampWords = (text: string, maxWords: number): string => {
  const cleaned = text.replaceAll("·", "-").trim()
  if (cleaned.length === 0) return ""
  const words = cleaned.split(/\s+/).filter((w) => w.length > 0)
  if (words.length <= maxWords) return words.join(" ")
  return `${words.slice(0, maxWords).join(" ")}…`
}

const railDisplayName = (rail: string): string => {
  switch (rail.toLowerCase()) {
    case "lightning":
      return "Lightning"
    case "bitcoin":
      return "Bitcoin"
    default:
      return "Spark"
  }
}

const formatStatusLabel = (status: DevWalletStatus | null, loading: boolean): string => {
  if (status === null) return loading ? "Syncing" : "Offline"
  switch (status.status) {
    case "ready":
      return "Ready"
    case "disabled":
      return "Disabled"
    default:
      return "Not ready"
  }
}

const formatTransportLabel = (transport: DevWalletStatus["transport"] | undefined): string => {
  switch (transport) {
    case "desktop-ipc":
      return "Desktop"
    case "ios-bridge":
      return "iOS"
    case "android-bridge":
      return "Android"
    case "web-dev":
      return "Web dev"
    default:
      return "No host"
  }
}

const formatPayStatusPrimary = (status: DevWalletPayResponse["status"]): string => {
  switch (status) {
    case "sent":
      return "Payment sent"
    case "pending":
      return "Payment pending"
    case "refused_by_user":
      return "Send cancelled"
    case "refused_by_policy":
      return "Policy blocked"
    default:
      return "Send failed"
  }
}

const formatCustodyLabel = (backup: DevWalletBackupStatus | null): string => {
  if (!backup) return "Unchecked"
  const kind = backup.custodyKind.toLowerCase()
  if (kind.includes("keychain")) return "Keychain"
  if (kind.includes("keystore")) return "Keystore"
  if (kind.includes("safe-storage") || kind.includes("safe_storage")) return "Safe storage"
  if (kind.includes("env")) return "Dev seed"
  return clampWords(backup.custodyKind, 2) || "Custody"
}

const receiptStepState = (outcome: string): RailStepState => {
  const norm = outcome.toLowerCase()
  if (
    norm === "sent" ||
    norm === "completed" ||
    norm === "received" ||
    norm === "settled" ||
    norm === "ok"
  ) {
    return "done"
  }
  if (norm === "pending") return "waiting"
  return "failed"
}

const receiptStepTitle = (receipt: DevWalletReceiptItem): string => {
  const reason = (receipt.reason ?? "").toLowerCase()
  if (reason.includes("pylon") || reason.includes("payout") || reason.includes("split")) {
    return "Pylon payout"
  }
  const rail = railDisplayName(receipt.rail)
  const norm = receipt.outcome.toLowerCase()
  if (norm === "received" || norm === "settled") return `${rail} received`
  if (norm === "sent" || norm === "completed" || norm === "ok") return `${rail} sent`
  if (norm === "pending") return `${rail} pending`
  if (norm.includes("refused")) return `${rail} blocked`
  return `${rail} failed`
}

const receiptStepSummary = (receipt: DevWalletReceiptItem): string =>
  `${formatSatsCompact(receipt.amountSats)} sats · ${formatSatsCompact(receipt.feeSats)} fee`

const formatTimestampShort = (timestamp: number): string => {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "—"
  const ms = timestamp < 10_000_000_000 ? timestamp * 1000 : timestamp
  try {
    return new Date(ms).toISOString().replace("T", " ").slice(0, 16)
  } catch {
    return String(timestamp)
  }
}

const renderCopyControl = <Msg>(
  h: Html.H<Msg>,
  value: string,
  testId: string,
  ariaLabel: string,
  disabled: boolean,
  onCopy?: Msg | undefined
) =>
  onCopy !== undefined
    ? Button(h, {
        color: "secondary",
        variant: "ghost",
        size: "xs",
        disabled,
        attrs: { "data-testid": testId, "aria-label": ariaLabel },
        onClick: onCopy,
        children: [Icon(h, { name: "copy", size: 14 }), h.span("Copy")]
      })
    : CopyButton(h, {
        key: testId,
        props: {
          copyValue: value,
          label: "Copy",
          copiedLabel: "Copied",
          color: "secondary",
          variant: "ghost",
          size: "xs",
          disabled,
          ariaLabel,
          testId
        }
      })

/**
 * Pure, stateless Darklit Spark Wallet surface (`#000000` void, centered 640 px
 * measure, zero resting prose, max 1 mid-dot per line, max 1 inverted CTA per
 * view, Layer 1 `Advanced` fold closed by default).
 *
 * Mounted strictly behind `isDevWalletUiEnabled()` by callers (never visible in
 * default v1.0 production screens).
 */
export const MeshWalletView = <Msg>(
  h: Html.H<Msg>,
  options: MeshWalletViewOptions<Msg>
) => {
  const status = options.status
  const loading = options.loading === true
  const busy = loading || (options.busyAction !== undefined && options.busyAction !== null)
  const statusReady = status?.status === "ready"
  const hasPendingQuote = options.pendingQuote !== null

  const balanceDual = formatSatsDual(status?.balanceSats ?? 0)
  const dailyLimitSats = status?.dailyLimitSats ?? 20_000
  const dailySpentSats = status?.dailySpentSats ?? 0
  const dailyRemainingSats =
    status?.dailyRemainingSats ?? Math.max(0, dailyLimitSats - dailySpentSats)
  const spentPct =
    dailyLimitSats > 0
      ? Math.max(0, Math.min(100, Math.round((dailySpentSats / dailyLimitSats) * 100)))
      : 0

  const sparkAddress = status?.sparkAddress?.trim() ?? ""
  const hasSparkAddress = sparkAddress.length > 0

  const historyItems: ReadonlyArray<RailStep<Msg>> = options.receipts.map((receipt, index) => {
    const id = receipt.id ?? `receipt-${index}-${receipt.timestamp}`
    const expanded = options.expandedReceiptId === id
    const detailLines = [
      `Rail: ${railDisplayName(receipt.rail)}`,
      `Outcome: ${receipt.outcome}`,
      `Amount: ${formatSatsCompact(receipt.amountSats)} sats (fee ${formatSatsCompact(receipt.feeSats)} sats)`,
      receipt.recipient ? `Recipient: ${receipt.recipient}` : null,
      receipt.id ? `ID: ${receipt.id}` : null,
      receipt.reason ? `Reason: ${receipt.reason}` : null,
      `Time: ${formatTimestampShort(receipt.timestamp)}`
    ].filter((line): line is string => line !== null)

    return {
      id,
      state: receiptStepState(receipt.outcome),
      title: receiptStepTitle(receipt),
      summary: receiptStepSummary(receipt),
      expanded,
      details: h.code.children(detailLines.join("\n"))
    }
  })

  return h.div
    .class("oa-swarm-rewards-stack")
    .attrs({ "data-testid": options.testId ?? "mesh-wallet-view" })
    .children(
      h.header.class("oa-swarm-rewards-header").children(
        h.div.class("oa-swarm-rewards-heading").children(
          h.h2.class("oa-swarm-rewards-title").children("Wallet"),
          Badge(h, {
            color: statusReady ? "success" : "secondary",
            size: "sm",
            pill: true,
            attrs: { "data-testid": "mesh-wallet-network-badge" },
            children: status ? status.network : "offline"
          })
        ),
        h.div.class("oa-swarm-rewards-actions").children(
          Button(h, {
            color: "secondary",
            variant: "ghost",
            size: "sm",
            loading: options.busyAction === "refresh",
            disabled: busy,
            attrs: { "data-testid": "mesh-wallet-refresh-btn" },
            ...(options.onRefresh !== undefined ? { onClick: options.onRefresh } : {}),
            children: "Refresh"
          })
        )
      ),
      h.div
        .class("oa-swarm-kpi-card")
        .attrs({ "data-testid": "mesh-wallet-kpi-strip" })
        .children(
          h.div
            .class("oa-swarm-kpi-cell")
            .attrs({ "data-testid": "mesh-wallet-balance-cell" })
            .children(
              h.div.class("oa-swarm-kpi-value-row").children(
                RingGlyph(h, {
                  size: 12,
                  ...(loading && status === null
                    ? { state: "working" }
                    : statusReady
                      ? { state: "semantic", tone: "ok" }
                      : { state: "idle" })
                }),
                h.span.class("oa-swarm-kpi-value").children(balanceDual.sats)
              ),
              h.span.class("oa-swarm-kpi-label").children(balanceDual.btc)
            ),
          h.div
            .class("oa-swarm-kpi-cell")
            .attrs({ "data-testid": "mesh-wallet-policy-cell" })
            .children(
              h.div.class("oa-swarm-kpi-value-row").children(
                RingGlyph(h, {
                  size: 12,
                  ...(dailyRemainingSats === 0 && dailyLimitSats > 0
                    ? { state: "semantic", tone: "warn" }
                    : statusReady
                      ? { state: "semantic", tone: "ok" }
                      : { state: "idle" })
                }),
                h.span
                  .class("oa-swarm-kpi-value")
                  .children(`${formatSatsCompact(dailyRemainingSats)} sats`)
              ),
              h.span
                .class("oa-swarm-kpi-label")
                .children(`Daily cap · ${formatSatsCompact(dailyLimitSats)} sats`),
              h.div.class("oa-swarm-kpi-meter").children(
                h.div.class("oa-swarm-kpi-meter-fill").attr("style", `width: ${spentPct}%`)
              )
            ),
          h.div
            .class("oa-swarm-kpi-cell")
            .attrs({ "data-testid": "mesh-wallet-transport-cell" })
            .children(
              h.div.class("oa-swarm-kpi-value-row").children(
                RingGlyph(h, {
                  size: 12,
                  ...(statusReady
                    ? { state: "semantic", tone: "ok" }
                    : status?.status === "disabled"
                      ? { state: "semantic", tone: "alert" }
                      : { state: "idle" })
                }),
                h.span
                  .class("oa-swarm-kpi-value")
                  .children(formatStatusLabel(status, loading))
              ),
              h.span
                .class("oa-swarm-kpi-label")
                .children(formatTransportLabel(status?.transport))
            )
        ),
      options.notice
        ? Alert(h, {
            color: "primary",
            attrs: { "data-testid": "mesh-wallet-notice" },
            description: options.notice
          })
        : null,
      options.error
        ? Alert(h, {
            color: "danger",
            attrs: { "data-testid": "mesh-wallet-error" },
            description: options.error
          })
        : null,
      hasSparkAddress
        ? SettingsSection(h, {
            key: "mesh-wallet-address-section",
            title: "Address",
            hideTitle: true,
            testId: "mesh-wallet-address-section",
            rows: [
              SettingsRow(h, {
                key: "mesh-wallet-spark-address-row",
                ring: { state: "semantic", tone: "ok" },
                pair: {
                  primary: "Spark address",
                  muted: truncateMiddle(sparkAddress, 18, 10)
                },
                hint: {
                  id: "mesh-wallet-hint-spark-address",
                  name: "Spark address",
                  sentence: "Share this address to receive instant Spark payments."
                },
                attrs: { "data-spark-address": sparkAddress },
                testId: "mesh-wallet-spark-address-row",
                control: renderCopyControl(
                  h,
                  sparkAddress,
                  "mesh-wallet-copy-spark-btn",
                  "Copy Spark address",
                  busy,
                  options.onCopySparkAddress
                )
              })
            ]
          })
        : null,
      SettingsSection(h, {
        key: "mesh-wallet-receive-section",
        title: "Receive",
        testId: "mesh-wallet-receive-section",
        rows: [
          SettingsRow(h, {
            key: "mesh-wallet-receive-rail-row",
            icon: "arrow-down",
            label: "Rail",
            hint: {
              id: "mesh-wallet-hint-receive-rail",
              name: "Rail",
              sentence: "Choose Lightning, Spark, or Bitcoin to receive."
            },
            testId: "mesh-wallet-receive-rail-row",
            control: SegmentedControl(h, {
              key: "mesh-wallet-receive-rail",
              value: options.receiveRail,
              size: "sm",
              disabled: busy,
              ariaLabel: "Receive rail",
              testId: "mesh-wallet-receive-rail",
              options: [
                { value: "lightning", label: "Lightning" },
                { value: "spark", label: "Spark" },
                { value: "bitcoin", label: "Bitcoin" }
              ],
              onChange: (value) => {
                if (value === "lightning" || value === "spark" || value === "bitcoin") {
                  return options.onSelectReceiveRail?.(value)
                }
                return undefined
              }
            })
          }),
          SettingsRow(h, {
            key: "mesh-wallet-receive-amount-row",
            icon: "zap",
            label: "Amount",
            hint: {
              id: "mesh-wallet-hint-receive-amount",
              name: "Amount",
              sentence: "Optional satoshi amount for the payment request."
            },
            testId: "mesh-wallet-receive-amount-row",
            control: [
              Input(h, {
                size: "xs",
                value: options.receiveAmountDraft,
                placeholder: "Optional sats",
                ariaLabel: "Receive amount in sats",
                disabled: busy,
                testId: "mesh-wallet-receive-amount",
                ...(options.onChangeReceiveAmount !== undefined
                  ? { onInput: options.onChangeReceiveAmount }
                  : {})
              }),
              Button(h, {
                color: "secondary",
                variant: "outline",
                size: "xs",
                loading: options.busyAction === "receive",
                disabled: busy,
                attrs: { "data-testid": "mesh-wallet-receive-btn" },
                ...(options.onCreateReceive !== undefined
                  ? { onClick: options.onCreateReceive }
                  : {}),
                children: "Create"
              })
            ]
          }),
          options.receiveResult !== null
            ? SettingsRow(h, {
                key: "mesh-wallet-receive-result",
                ring: options.receiveResult.ok
                  ? { state: "semantic", tone: "ok" }
                  : { state: "semantic", tone: "alert" },
                pair: {
                  primary: railDisplayName(options.receiveResult.kind),
                  muted: options.receiveResult.ok
                    ? truncateMiddle(options.receiveResult.paymentRequest, 20, 10)
                    : clampWords(options.receiveResult.error ?? "Request failed", 6)
                },
                attrs: {
                  "data-payment-request": options.receiveResult.paymentRequest
                },
                testId: "mesh-wallet-receive-result",
                control:
                  options.receiveResult.ok && options.receiveResult.paymentRequest.length > 0
                    ? renderCopyControl(
                        h,
                        options.receiveResult.paymentRequest,
                        "mesh-wallet-copy-receive-btn",
                        "Copy payment request",
                        busy,
                        options.onCopyReceiveRequest
                      )
                    : undefined
              })
            : null
        ]
      }),
      SettingsSection(h, {
        key: "mesh-wallet-send-section",
        title: "Send",
        testId: "mesh-wallet-send-section",
        rows: [
          SettingsRow(h, {
            key: "mesh-wallet-send-dest-row",
            icon: "send",
            label: "Destination",
            hint: {
              id: "mesh-wallet-hint-send-dest",
              name: "Destination",
              sentence: "Paste a Lightning invoice, Spark address, or Bitcoin address."
            },
            testId: "mesh-wallet-send-dest-row",
            control: Input(h, {
              size: "xs",
              value: options.sendDestDraft,
              placeholder: "lnbc... or spark1...",
              ariaLabel: "Payment destination",
              disabled: busy,
              testId: "mesh-wallet-send-dest",
              ...(options.onChangeSendDest !== undefined
                ? { onInput: options.onChangeSendDest }
                : {})
            })
          }),
          SettingsRow(h, {
            key: "mesh-wallet-send-amount-row",
            icon: "sliders",
            label: "Amount",
            hint: {
              id: "mesh-wallet-hint-send-amount",
              name: "Amount",
              sentence: "Quote checks fees and policy before you confirm."
            },
            testId: "mesh-wallet-send-amount-row",
            control: [
              Input(h, {
                size: "xs",
                value: options.sendAmountDraft,
                placeholder: "Sats",
                ariaLabel: "Send amount in sats",
                disabled: busy,
                testId: "mesh-wallet-send-amount",
                ...(options.onChangeSendAmount !== undefined
                  ? { onInput: options.onChangeSendAmount }
                  : {})
              }),
              Button(h, {
                color: hasPendingQuote ? "secondary" : "primary",
                variant: hasPendingQuote ? "outline" : "solid",
                size: "xs",
                loading: options.busyAction === "quote",
                disabled: busy,
                attrs: { "data-testid": "mesh-wallet-quote-btn" },
                ...(options.onRequestQuote !== undefined
                  ? { onClick: options.onRequestQuote }
                  : {}),
                children: "Quote"
              })
            ]
          }),
          options.pendingQuote !== null
            ? SettingsRow(h, {
                key: "mesh-wallet-quote-confirm",
                ring: options.pendingQuote.highFeeWarning
                  ? { state: "semantic", tone: "warn" }
                  : { state: "active", activeForm: "ring" },
                pair: {
                  primary: `${formatSatsCompact(options.pendingQuote.amountSats)} sats`,
                  muted: `${railDisplayName(options.pendingQuote.rail)} · ${formatSatsCompact(options.pendingQuote.feeSats)} fee`
                },
                hint: {
                  id: "mesh-wallet-hint-quote-confirm",
                  name: "Quote",
                  sentence: "Verified by local policy before sending funds."
                },
                testId: "mesh-wallet-quote-confirm",
                control: [
                  Button(h, {
                    color: "primary",
                    variant: "solid",
                    size: "xs",
                    loading: options.busyAction === "pay",
                    disabled: busy,
                    attrs: { "data-testid": "mesh-wallet-confirm-send" },
                    ...(options.onConfirmSend !== undefined
                      ? { onClick: options.onConfirmSend }
                      : {}),
                    children: "Confirm send"
                  }),
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "xs",
                    disabled: busy,
                    attrs: { "data-testid": "mesh-wallet-cancel-quote" },
                    ...(options.onCancelQuote !== undefined
                      ? { onClick: options.onCancelQuote }
                      : {}),
                    children: "Cancel"
                  })
                ]
              })
            : null,
          options.lastPay !== null
            ? SettingsRow(h, {
                key: "mesh-wallet-pay-result",
                ring:
                  options.lastPay.status === "sent"
                    ? { state: "semantic", tone: "ok" }
                    : options.lastPay.status === "pending"
                      ? { state: "semantic", tone: "warn" }
                      : { state: "semantic", tone: "alert" },
                pair: {
                  primary: formatPayStatusPrimary(options.lastPay.status),
                  muted:
                    options.lastPay.amountSats !== undefined && options.lastPay.status === "sent"
                      ? `${formatSatsCompact(options.lastPay.amountSats)} sats`
                      : clampWords(
                          options.lastPay.paymentId ?? options.lastPay.error ?? "",
                          5
                        ) || undefined
                },
                testId: "mesh-wallet-pay-result"
              })
            : null
        ],
        after: [
          options.pendingQuote?.highFeeWarning === true
            ? Alert(h, {
                color: "warning",
                attrs: { "data-testid": "mesh-wallet-high-fee-warning" },
                description: "Fee exceeds normal threshold for this payment."
              })
            : null
        ]
      }),
      SettingsSection(h, {
        key: "mesh-wallet-history-section",
        title: "History",
        testId: "mesh-wallet-history-section",
        rows:
          historyItems.length === 0
            ? [
                SettingsRow(h, {
                  key: "mesh-wallet-history-empty",
                  ring: { state: "idle" },
                  label: "No payments",
                  testId: "mesh-wallet-history-empty"
                })
              ]
            : [],
        after: [
          historyItems.length > 0
            ? ExecutionRail(h, {
                label: "Wallet history",
                form: "linear",
                items: historyItems,
                testId: "mesh-wallet-history-rail",
                ...(options.onToggleReceipt !== undefined
                  ? { onToggle: options.onToggleReceipt }
                  : {})
              })
            : null,
          SettingsAdvanced(h, {
            id: "mesh-wallet-advanced",
            label: "Advanced",
            openIds: options.advancedOpen ? ["mesh-wallet-advanced"] : [],
            onToggle: (_id, open) => options.onToggleAdvanced?.(open),
            testId: "mesh-wallet-advanced",
            rows: [
              SettingsRow(h, {
                key: "mesh-wallet-backup-row",
                ring:
                  options.backup?.hasSeed && options.backup?.hasExitBackup
                    ? { state: "semantic", tone: "ok" }
                    : options.backup?.hasSeed
                      ? { state: "semantic", tone: "warn" }
                      : { state: "idle" },
                pair: {
                  primary: "Custody",
                  muted: `${formatCustodyLabel(options.backup)} · ${
                    options.backup?.hasExitBackup ? "Exit synced" : "No backup"
                  }`
                },
                hint: {
                  id: "mesh-wallet-hint-custody",
                  name: "Custody",
                  sentence: "Hardware-backed seed custody and unilateral exit state."
                },
                testId: "mesh-wallet-backup-row",
                control: Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  loading: options.busyAction === "export-exit",
                  disabled: busy,
                  attrs: { "data-testid": "mesh-wallet-export-exit" },
                  ...(options.onExportExit !== undefined
                    ? { onClick: options.onExportExit }
                    : {}),
                  children: "Export exit"
                })
              }),
              options.exitExport !== null
                ? SettingsRow(h, {
                    key: "mesh-wallet-exit-export-row",
                    ring: options.exitExport.ok
                      ? { state: "semantic", tone: "ok" }
                      : { state: "semantic", tone: "alert" },
                    pair: {
                      primary: options.exitExport.ok
                        ? `${options.exitExport.byteLength} B`
                        : "Export failed",
                      muted: options.exitExport.ok
                        ? options.exitExport.sha256Hex.slice(0, 16)
                        : clampWords(options.exitExport.error ?? "Unavailable", 5)
                    },
                    testId: "mesh-wallet-exit-export-row"
                  })
                : null,
              SettingsRow(h, {
                key: "mesh-wallet-p2mr-row",
                icon: "shield",
                label: "P2MR sweep",
                hint: {
                  id: "mesh-wallet-hint-p2mr",
                  name: "P2MR sweep",
                  sentence: "Dry-run emergency sweep to a BIP-360 bc1z address."
                },
                testId: "mesh-wallet-p2mr-row",
                control: [
                  Input(h, {
                    size: "xs",
                    value: options.p2mrDestDraft,
                    placeholder: "bc1z...",
                    ariaLabel: "BIP-360 P2MR sweep address",
                    disabled: busy,
                    testId: "mesh-wallet-p2mr-dest",
                    ...(options.onChangeP2mrDest !== undefined
                      ? { onInput: options.onChangeP2mrDest }
                      : {})
                  }),
                  Button(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "xs",
                    loading: options.busyAction === "p2mr",
                    disabled: busy,
                    attrs: { "data-testid": "mesh-wallet-p2mr-check" },
                    ...(options.onVerifyP2mr !== undefined
                      ? { onClick: options.onVerifyP2mr }
                      : {}),
                    children: "Verify"
                  })
                ]
              }),
              options.p2mrResult !== null
                ? SettingsRow(h, {
                    key: "mesh-wallet-p2mr-result",
                    ring: options.p2mrResult.admitted
                      ? { state: "semantic", tone: "ok" }
                      : { state: "semantic", tone: "alert" },
                    pair: {
                      primary: options.p2mrResult.admitted ? "Sweep admitted" : "Sweep refused",
                      muted: clampWords(
                        options.p2mrResult.message || options.p2mrResult.verdict,
                        6
                      )
                    },
                    testId: "mesh-wallet-p2mr-result"
                  })
                : null
            ]
          })
        ]
      })
    )
}
