import { describe, expect, it } from "vitest"
import { summarizeEarnToolResult } from "../src/earn/earnConciergeAgent.ts"

describe("Issue #15013: Earn TUI tool summaries report actual quoted & settled sats", () => {
  it("formats earn_negotiate_dave flat response with actual payout sats and visibility", () => {
    const res = summarizeEarnToolResult(
      "earn_negotiate_dave",
      JSON.stringify({
        ok: true,
        awaitingHumanApproval: true,
        quoteId: "daveq_test_15013",
        totalPayoutSats: 2,
        visibility: "private",
        termsVersion: "2026-12-v1"
      })
    )
    expect(res.ok).toBe(true)
    expect(res.preview).toBe("Dave quoted +₿ 2 sats (private · Spark L2 reserve verified)")
  })

  it("formats earn_confirm_trace_sale flat response with actual settled sats and Spark transfer ID", () => {
    const res = summarizeEarnToolResult(
      "earn_confirm_trace_sale",
      JSON.stringify({
        ok: true,
        settledSats: 2,
        purchaseId: "spark-xfer-15013",
        sparkTransferId: "5a7b6967-69d1-5c00-9aac-957816ea0712",
        agreementEventId: "7dc14b09",
        visibility: "private",
        walletBalanceSats: 2
      })
    )
    expect(res.ok).toBe(true)
    expect(res.preview).toBe(
      "Settled +₿ 2 sats via Spark L2 (5a7b6967-69d1-5c00-9aac-957816ea0712)"
    )
  })

  it("remains backward-compatible with nested quote/receipt payloads", () => {
    const q = summarizeEarnToolResult(
      "earn_negotiate_dave",
      JSON.stringify({ ok: true, quote: { totalPayoutSats: 7, visibility: "public" } })
    )
    expect(q.preview).toBe("Dave quoted +₿ 7 sats (public · Spark L2 reserve verified)")

    const r = summarizeEarnToolResult(
      "earn_confirm_trace_sale",
      JSON.stringify({ ok: true, receipt: { settledSats: 7, sparkTransferId: "tx-nested" } })
    )
    expect(r.preview).toBe("Settled +₿ 7 sats via Spark L2 (tx-nested)")
  })
})
