import { describe, expect, it, vi } from "vitest"
import type {
  DevWalletBackupStatus,
  DevWalletExitExport,
  DevWalletP2mrSweepResult,
  DevWalletQuoteResponse,
  DevWalletReceiptItem,
  DevWalletReceiveResponse,
  DevWalletStatus
} from "@openagentsinc/shared/wallet-bridge.ts"
import { MeshWalletView, type MeshWalletViewOptions } from "../src/desktop-kit/MeshWalletView.ts"
import { renderView } from "./darklit-helpers.ts"

const baseStatus: DevWalletStatus = {
  ok: true,
  status: "ready",
  network: "regtest",
  balanceSats: 25_000,
  sparkAddress: "spark1pgss8u4kq9m8v2x7e5n0r3t6y9w2a4c7f1h3j5k8m2p4",
  dailyLimitSats: 20_000,
  dailySpentSats: 5_000,
  dailyRemainingSats: 15_000,
  transport: "desktop-ipc"
}

const baseBackup: DevWalletBackupStatus = {
  ok: true,
  hasSeed: true,
  custodyKind: "desktop-safe-storage-hkdf",
  hasExitBackup: true,
  lastExitSyncSec: 1_765_000_000
}

const baseReceipts: ReadonlyArray<DevWalletReceiptItem> = [
  {
    timestamp: 1_765_000_120,
    id: "rcpt-pylon",
    rail: "spark",
    recipient: "spark1worker1234",
    amountSats: 1_500,
    feeSats: 0,
    outcome: "received",
    reason: "pylon-settle WORKER split"
  },
  {
    timestamp: 1_765_000_060,
    id: "rcpt-ln",
    rail: "lightning",
    recipient: "lnbcrt2000n1...",
    amountSats: 2_000,
    feeSats: 10,
    outcome: "sent"
  }
]

const makeOptions = (
  overrides: Partial<MeshWalletViewOptions<string>> = {}
): MeshWalletViewOptions<string> => ({
  status: baseStatus,
  loading: false,
  busyAction: null,
  notice: null,
  error: null,
  receiveRail: "lightning",
  receiveAmountDraft: "",
  receiveResult: null,
  sendDestDraft: "",
  sendAmountDraft: "",
  pendingQuote: null,
  lastPay: null,
  receipts: baseReceipts,
  expandedReceiptId: null,
  advancedOpen: false,
  backup: baseBackup,
  exitExport: null,
  p2mrDestDraft: "",
  p2mrResult: null,
  ...overrides
})

describe("MeshWalletView Darklit contract & Spark Wallet flows (#14627)", () => {
  it("renders centered 640px stack, dual balance header, daily cap, Spark address copy, and closed Advanced fold at rest", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    try {
      const html = await renderView((h) => MeshWalletView(h, makeOptions()))

      expect(html).toContain("oa-swarm-rewards-stack")
      expect(html).toContain("mesh-wallet-kpi-strip")
      expect(html).toContain("25,000 sats")
      expect(html).toContain("0.00025000 BTC")
      expect(html).toContain("15,000 sats")
      expect(html).toContain("Daily cap · 20,000 sats")
      expect(html).toContain("mesh-wallet-network-badge")
      expect(html).toContain("regtest")
      expect(html).toContain("mesh-wallet-spark-address-row")
      expect(html).toContain("mesh-wallet-copy-spark-btn")

      // Receive rail switcher includes all 3 Bitcoin-only rails:
      expect(html).toContain("Lightning")
      expect(html).toContain("Spark")
      expect(html).toContain("Bitcoin")

      // History rail renders both Pylon payout and Lightning payment:
      expect(html).toContain("mesh-wallet-history-rail")
      expect(html).toContain("Pylon payout")
      expect(html).toContain("Lightning sent")

      // Layer 1 Advanced fold is closed at rest:
      expect(html).toContain('data-testid="mesh-wallet-advanced"')
      expect(html).toContain("data-closed")
      expect(html).toContain('aria-expanded="false"')

      // Exactly 1 inverted primary CTA button across the entire view:
      const solidButtons = html.match(/data-variant="solid"/g) ?? []
      expect(solidButtons).toHaveLength(1)

      // Zero Darklit word-budget warnings:
      expect(warnSpy).not.toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
    }
  })

  it("renders copyable Receive payment request when receiveResult succeeds", async () => {
    const receiveResult: DevWalletReceiveResponse = {
      ok: true,
      kind: "spark",
      paymentRequest: "spark1qreceive9x8y7z6w5v4u3t2s1r0p",
      feeSats: 0
    }
    const html = await renderView((h) =>
      MeshWalletView(
        h,
        makeOptions({
          receiveRail: "spark",
          receiveAmountDraft: "5000",
          receiveResult
        })
      )
    )

    expect(html).toContain("mesh-wallet-receive-result")
    expect(html).toContain("mesh-wallet-copy-receive-btn")
    expect(html).toContain('data-payment-request="spark1qreceive9x8y7z6w5v4u3t2s1r0p"')
  })

  it("moves the single inverted CTA to Confirm send during two-step Quote review and shows high-fee warning", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    try {
      const pendingQuote: DevWalletQuoteResponse = {
        ok: true,
        rail: "lightning",
        recipient: "lnbcrt5000n1p0test",
        amountSats: 5_000,
        feeSats: 620,
        expiresAtSec: 1_765_000_600,
        highFeeWarning: true
      }

      const html = await renderView((h) =>
        MeshWalletView(
          h,
          makeOptions({
            sendDestDraft: "lnbcrt5000n1p0test",
            sendAmountDraft: "5000",
            pendingQuote
          })
        )
      )

      expect(html).toContain("mesh-wallet-quote-confirm")
      expect(html).toContain("mesh-wallet-confirm-send")
      expect(html).toContain("Confirm send")
      expect(html).toContain("mesh-wallet-cancel-quote")
      expect(html).toContain("Cancel")
      expect(html).toContain("mesh-wallet-high-fee-warning")
      expect(html).toContain("5,000 sats")
      expect(html).toContain("Lightning · 620 fee")

      // Still strictly 1 inverted solid CTA (now Confirm send, while Quote demoted to outline):
      const solidButtons = html.match(/data-variant="solid"/g) ?? []
      expect(solidButtons).toHaveLength(1)
      expect(warnSpy).not.toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
    }
  })

  it("reveals Custody, Unilateral Exit Export, and BIP-360 P2MR sweep verification when Advanced fold is open", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    try {
      const exitExport: DevWalletExitExport = {
        ok: true,
        byteLength: 4096,
        sha256Hex: "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
        exportedAtSec: 1_765_000_050
      }
      const p2mrResult: DevWalletP2mrSweepResult = {
        ok: true,
        admitted: true,
        verdict: "wp_ok",
        message: "BIP-360 bc1z P2MR emergency sweep admitted by Coax policy."
      }

      const html = await renderView((h) =>
        MeshWalletView(
          h,
          makeOptions({
            advancedOpen: true,
            exitExport,
            p2mrDestDraft: "bc1zqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq0l4v9q",
            p2mrResult
          })
        )
      )

      expect(html).toContain("data-open")
      expect(html).toContain('aria-expanded="true"')
      expect(html).toContain("Safe storage · Exit synced")
      expect(html).toContain("mesh-wallet-export-exit")
      expect(html).toContain("4096 B")
      expect(html).toContain("abcdef0123456789")
      expect(html).toContain("mesh-wallet-p2mr-dest")
      expect(html).toContain("mesh-wallet-p2mr-check")
      expect(html).toContain("Sweep admitted")

      // No word-budget warnings even with verbose policy messages (clamped safely):
      expect(warnSpy).not.toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
    }
  })

  it("enforces max 1 mid-dot per visible text span and renders quiet empty history state", async () => {
    const html = await renderView((h) =>
      MeshWalletView(
        h,
        makeOptions({
          status: null,
          receipts: [],
          error: "Wallet host unavailable."
        })
      )
    )

    expect(html).toContain("mesh-wallet-history-empty")
    expect(html).toContain("No payments")
    expect(html).toContain("mesh-wallet-error")

    // Check every text segment between tags has at most 1 mid-dot:
    const textSegments = html
      .replace(/<[^>]+>/g, "\n")
      .split("\n")
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
    for (const seg of textSegments) {
      const dotCount = (seg.match(/·/g) ?? []).length
      expect(dotCount, `Segment "${seg}" must contain at most 1 mid-dot`).toBeLessThanOrEqual(1)
    }
  })
})
