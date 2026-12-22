import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { EarnConciergeSession } from "../src/earn/earnConciergeAgent.ts"
import { recordEarnReceiptSync } from "../src/earn/earnState.ts"
import { runEarnCli } from "../src/modes/earnCli.ts"
import type { PsionicWalletRuntime, WalletRuntimeSnapshot } from "../src/wallet/walletRuntime.ts"
import type { DiscoveredDaveAgent } from "@openagentsinc/trace-seller"

const tmpDirs: Array<string> = []

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-earn-15016-"))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeFakeDave(): DiscoveredDaveAgent {
  return {
    davePubkeyHex: "a".repeat(64),
    daveNpub: "npub15eg9g6vzzgew594zwjusnct63ykjg3sj6vwej55dxg7kt5uhekgqwqta2p",
    name: "Dave",
    about: "Sovereign Agent #4",
    taprootAddress: "bc1pyve4hr6j3jrp3uvkacp7rm2d92s6axuhx4w8xw46ulw9g4yun45q6uuh56",
    sparkAddress: "spark1pgssy8dave15016treasuryaddress",
    verifiedBalanceSats: 440,
    nip65Relays: ["wss://relay.openagents.com"],
    activeDemandTags: [],
    respondingRelays: ["wss://relay.openagents.com"],
    profileEventId: "1".repeat(64),
    treasuryEventId: "2".repeat(64)
  }
}

function makeFakeWalletRuntime(initialBalanceSats: number): {
  readonly runtime: PsionicWalletRuntime
  readonly getSendCalls: () => Array<{ destination: string; amountSats?: number | undefined }>
} {
  let balanceSats = initialBalanceSats
  const sendCalls: Array<{ destination: string; amountSats?: number | undefined }> = []
  const makeSnap = (): WalletRuntimeSnapshot => ({
    initialized: true,
    connected: true,
    network: "mainnet",
    balanceSats,
    sparkAddress: "spark1pgss8user15016",
    npub: "npub1user15016",
    pubkeyHex: "b".repeat(64),
    storageBackend: "file",
    lastSyncedAtMs: Date.now(),
    policy: {
      autoApproveMaxSats: 0,
      maxSingleSendSats: 100_000,
      dailySpendLimitSats: 250_000,
      allowOnchainWithdraw: true
    },
    spentLast24hSats: 0,
    remainingDailySats: 250_000,
    loading: false,
    storageDir: "/tmp/fake-wallet"
  })
  return {
    getSendCalls: () => sendCalls,
    runtime: {
      getSnapshot: () => makeSnap(),
      subscribe: () => () => {},
      getBadgeText: () => `₿ ${balanceSats} sats`,
      refresh: async () => makeSnap(),
      createWallet: async () => {
        throw new Error("unused")
      },
      importWallet: async () => {
        throw new Error("unused")
      },
      revealMnemonic: async () => {
        throw new Error("unused")
      },
      receive: async () => {
        throw new Error("unused")
      },
      prepareSend: async (req) => ({
        destination: req.destination,
        destinationKind: "spark_address",
        amountSats: req.amountSats ?? 0,
        feeSats: 0,
        totalSats: req.amountSats ?? 0,
        isOnchain: false,
        policyEvaluation: {
          allowed: true,
          requiresInteractiveApproval: true,
          reason: "ok",
          spentLast24hSats: 0,
          remainingDailySats: 250_000,
          policy: makeSnap().policy
        }
      }),
      send: async (req) => {
        sendCalls.push({ destination: req.destination, amountSats: req.amountSats })
        balanceSats = Math.max(0, balanceSats - (req.amountSats ?? 0))
        return {
          paymentId: "spark-refund-tx-15016",
          idempotencyKey: "idem-15016",
          destinationKind: "spark_address",
          amountSats: req.amountSats ?? 0,
          feeSats: 0,
          totalSats: req.amountSats ?? 0,
          balanceAfterSats: balanceSats,
          status: "completed"
        }
      },
      listPayments: async () => [],
      listUnclaimedDeposits: async () => [],
      claimDeposits: async () => ({ claimed: [], failed: [], claimedSats: 0 }),
      getPolicy: () => makeSnap().policy,
      updatePolicy: () => makeSnap().policy,
      disconnect: async () => {}
    }
  }
}

describe("Issue #15016: earn refund CLI + Concierge return-to-Dave flow", () => {
  it("previews refund without sending by default, sends on --yes, and updates earn history & status", async () => {
    const homeDir = makeTmpDir()
    const traceSellerDir = path.join(homeDir, ".openagents", "trace-seller")
    recordEarnReceiptSync(
      {
        purchaseId: "spark-xfer-sale-1",
        quoteId: "daveq-1",
        lane: "traces",
        visibility: "private",
        acceptedCount: 1,
        settledSats: 4,
        agreementEventId: "a".repeat(64),
        sparkTransferId: "tx-sale-1",
        buyerLabel: "Dave (npub15eg9g6vzzge…)",
        settledAtMs: Date.now() - 10_000
      },
      homeDir
    )

    const { runtime, getSendCalls } = makeFakeWalletRuntime(4)
    const discoverDave = async () => makeFakeDave()

    // 1. Dry-run preview (no --yes) must NOT send
    let dryOut = ""
    const dryCode = await runEarnCli(["refund", "--json"], {
      homeDir,
      traceSellerDir,
      walletRuntime: runtime,
      discoverDave,
      stdout: (c) => (dryOut += c)
    })
    expect(dryCode).toBe(0)
    const dry = JSON.parse(dryOut) as Record<string, unknown>
    expect(dry["ok"]).toBe(true)
    expect(dry["sent"]).toBe(false)
    expect(dry["amountSats"]).toBe(4)
    expect(dry["feeSats"]).toBe(0)
    expect(dry["daveSparkAddress"]).toBe("spark1pgssy8dave15016treasuryaddress")
    expect(getSendCalls()).toHaveLength(0)

    // 2. Explicit --yes sends 4 sats and records refund receipt
    let yesOut = ""
    const yesCode = await runEarnCli(["refund", "--yes", "--json"], {
      homeDir,
      traceSellerDir,
      walletRuntime: runtime,
      discoverDave,
      stdout: (c) => (yesOut += c)
    })
    expect(yesCode).toBe(0)
    const yes = JSON.parse(yesOut) as Record<string, unknown>
    expect(yes["ok"]).toBe(true)
    expect(yes["sent"]).toBe(true)
    expect(yes["amountSats"]).toBe(4)
    expect(yes["paymentId"]).toBe("spark-refund-tx-15016")
    expect(yes["walletBalanceAfterSats"]).toBe(0)
    expect(yes["totalRefundedSats"]).toBe(4)
    expect(getSendCalls()).toHaveLength(1)

    // 3. History reflects both the sale and the refund distinctly
    let histOut = ""
    const histCode = await runEarnCli(["history", "--json"], {
      homeDir,
      traceSellerDir,
      stdout: (c) => (histOut += c)
    })
    expect(histCode).toBe(0)
    const hist = JSON.parse(histOut) as {
      stats: { totalEarnedSats: number; totalRefundedSats: number; refundCount: number }
      receipts: ReadonlyArray<{ kind?: string; settledSats: number }>
    }
    expect(hist.stats.totalEarnedSats).toBe(4)
    expect(hist.stats.totalRefundedSats).toBe(4)
    expect(hist.stats.refundCount).toBe(1)
    expect(hist.receipts.some((r) => r.kind === "refund" && r.settledSats === 4)).toBe(true)
  })

  it("errors clearly when wallet balance is 0", async () => {
    const homeDir = makeTmpDir()
    const traceSellerDir = path.join(homeDir, ".openagents", "trace-seller")
    const { runtime } = makeFakeWalletRuntime(0)
    let errOut = ""
    const code = await runEarnCli(["refund", "--yes"], {
      homeDir,
      traceSellerDir,
      walletRuntime: runtime,
      discoverDave: async () => makeFakeDave(),
      stderr: (c) => (errOut += c)
    })
    expect(code).toBe(1)
    expect(errOut).toContain("0 sats")
  })

  it("supports Concierge 'return my test sats to Dave' with explicit yes confirmation", async () => {
    const homeDir = makeTmpDir()
    const traceSellerDir = path.join(homeDir, ".openagents", "trace-seller")
    const { runtime, getSendCalls } = makeFakeWalletRuntime(2)
    const session = new EarnConciergeSession({
      homeDir,
      traceSellerDir,
      walletRuntime: runtime,
      discoverDave: async () => makeFakeDave()
    })

    const stagedReply = await session.sendUserMessage("return my test sats to Dave")
    expect(stagedReply).toContain("spark1pgssy8dave15016treasuryaddress")
    expect(stagedReply).toContain("2 sats")
    expect(session.getPendingRefund()?.amountSats).toBe(2)
    expect(getSendCalls()).toHaveLength(0)

    const sentReply = await session.sendUserMessage("yes")
    expect(sentReply).toContain("spark-refund-tx-15016")
    expect(sentReply).toContain("Returned **₿ 2 sats**")
    expect(session.getPendingRefund()).toBeNull()
    expect(getSendCalls()).toHaveLength(1)
  })
})
