import type {
  DevWalletBackupStatus,
  DevWalletExitExport,
  DevWalletP2mrSweepResult,
  DevWalletPayResponse,
  DevWalletQuoteResponse,
  DevWalletReceiptItem,
  DevWalletReceiveResponse,
  DevWalletStatus
} from "@openagentsinc/shared/wallet-bridge.ts"
import { control, defineStories } from "../library/story.ts"
import { MeshWalletView } from "./MeshWalletView.ts"

const readyStatus: DevWalletStatus = {
  ok: true,
  status: "ready",
  network: "regtest",
  balanceSats: 42_500,
  sparkAddress: "spark1pgss8u4kq9m8v2x7e5n0r3t6y9w2a4c7f1h3j5k8m2p4q6s9u0v2w4",
  dailyLimitSats: 20_000,
  dailySpentSats: 3_500,
  dailyRemainingSats: 16_500,
  transport: "desktop-ipc"
}

const sampleReceive: DevWalletReceiveResponse = {
  ok: true,
  kind: "lightning",
  paymentRequest: "lnbcrt25000n1pj9x7m0pp5q2r8s4t6u9v1w3x5y7z9a2b4c6d8e0f2g4h6j8k0",
  feeSats: 0
}

const sampleQuote = (highFeeWarning: boolean): DevWalletQuoteResponse => ({
  ok: true,
  rail: "lightning",
  recipient: "lnbcrt5000n1p0testquote",
  amountSats: 5_000,
  feeSats: highFeeWarning ? 620 : 12,
  expiresAtSec: 1_765_000_600,
  highFeeWarning
})

const samplePay: DevWalletPayResponse = {
  ok: true,
  status: "sent",
  paymentId: "pay_01JFX9K2M4",
  amountSats: 2_500,
  feeSats: 8
}

const sampleReceipts: ReadonlyArray<DevWalletReceiptItem> = [
  {
    timestamp: 1_765_000_100,
    id: "rcpt-pylon-1",
    rail: "spark",
    recipient: "spark1worker9a8b7c",
    amountSats: 1_200,
    feeSats: 0,
    outcome: "received",
    reason: "pylon-settle WORKER split"
  },
  {
    timestamp: 1_765_000_020,
    id: "rcpt-ln-2",
    rail: "lightning",
    recipient: "lnbcrt2500n1...",
    amountSats: 2_500,
    feeSats: 8,
    outcome: "sent"
  }
]

const sampleBackup: DevWalletBackupStatus = {
  ok: true,
  hasSeed: true,
  custodyKind: "desktop-safe-storage-hkdf",
  hasExitBackup: true,
  lastExitSyncSec: 1_765_000_000
}

const sampleExitExport: DevWalletExitExport = {
  ok: true,
  byteLength: 4096,
  sha256Hex: "9a4f8c1e2b7d0356a1c8e4f9b2d6a0c3e5f7b9d1a3c5e7f9b1d3a5c7e9f1b3d5",
  exportedAtSec: 1_765_000_050
}

const sampleP2mr: DevWalletP2mrSweepResult = {
  ok: true,
  admitted: true,
  verdict: "wp_ok",
  message: "P2MR emergency sweep admitted by policy."
}

export default defineStories({
  group: "Patterns",
  title: "MeshWalletView",
  covers: ["MeshWalletView"],
  spec: "DESIGN-BIBLE.md#part-5-screens",
  status: "stable",
  layout: "fill",
  tokens: [
    "--oa-void",
    "--oa-surface-1",
    "--oa-hairline",
    "--oa-hairline-subtle",
    "--oa-ink-primary",
    "--oa-ink-muted",
    "--oa-sem-ok",
    "--oa-sem-warn",
    "--oa-sem-alert"
  ],
  args: {
    state: control.select(
      ["ready", "receive", "quote", "high-fee", "advanced", "offline"],
      "ready"
    ),
    loading: control.boolean(false)
  },
  render: (h, args, ctx) => {
    const isOffline = args.state === "offline"
    const isQuote = args.state === "quote" || args.state === "high-fee"
    const isHighFee = args.state === "high-fee"
    const isAdvanced = args.state === "advanced"
    const isReceive = args.state === "receive"

    return h.div.style({ padding: "24px 16px" }).children(
      MeshWalletView(h, {
        status: isOffline ? null : readyStatus,
        loading: args.loading,
        notice: isReceive ? "Payment request ready to share." : null,
        error: isOffline ? "Wallet host unavailable in this browser." : null,
        receiveRail: "lightning",
        receiveAmountDraft: isReceive ? "2500" : "",
        receiveResult: isReceive ? sampleReceive : null,
        sendDestDraft: isQuote ? "lnbcrt5000n1p0testquote" : "",
        sendAmountDraft: isQuote ? "5000" : "",
        pendingQuote: isQuote ? sampleQuote(isHighFee) : null,
        lastPay: args.state === "ready" ? samplePay : null,
        receipts: isOffline ? [] : sampleReceipts,
        expandedReceiptId: null,
        advancedOpen: isAdvanced,
        backup: isOffline ? null : sampleBackup,
        exitExport: isAdvanced ? sampleExitExport : null,
        p2mrDestDraft: isAdvanced ? "bc1zqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq0l4v9q" : "",
        p2mrResult: isAdvanced ? sampleP2mr : null,
        onRefresh: ctx.action("Refresh"),
        onSelectReceiveRail: (rail) => ctx.action(`Rail:${rail}`),
        onChangeReceiveAmount: (value) => ctx.action(`ReceiveAmount:${value}`),
        onCreateReceive: ctx.set("state", "receive"),
        onChangeSendDest: (value) => ctx.action(`SendDest:${value}`),
        onChangeSendAmount: (value) => ctx.action(`SendAmount:${value}`),
        onRequestQuote: ctx.set("state", "quote"),
        onConfirmSend: ctx.set("state", "ready"),
        onCancelQuote: ctx.set("state", "ready"),
        onToggleReceipt: (id, expanded) => ctx.action(`Receipt:${id}:${expanded}`),
        onToggleAdvanced: (open) => ctx.set("state", open ? "advanced" : "ready"),
        onExportExit: ctx.action("ExportExit"),
        onChangeP2mrDest: (value) => ctx.action(`P2mrDest:${value}`),
        onVerifyP2mr: ctx.action("VerifyP2mr")
      })
    )
  },
  stories: {
    Ready: {
      args: { state: "ready" },
      play: ({ play, Locator }) => play.expect(Locator.testId("mesh-wallet-kpi-strip")).toExist()
    },
    ReceiveReady: {
      args: { state: "receive" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("mesh-wallet-receive-result")).toExist()
    },
    QuoteConfirm: {
      args: { state: "quote" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("mesh-wallet-confirm-send")).toExist()
    },
    HighFeeWarning: {
      args: { state: "high-fee" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("mesh-wallet-high-fee-warning")).toExist()
    },
    AdvancedOpen: {
      args: { state: "advanced" },
      play: ({ play, Locator }) =>
        play.expect(Locator.testId("mesh-wallet-p2mr-result")).toExist()
    },
    Offline: {
      args: { state: "offline" },
      play: ({ play, Locator }) => play.expect(Locator.testId("mesh-wallet-error")).toExist()
    }
  }
})
