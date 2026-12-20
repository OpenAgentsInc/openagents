import { describe, expect, it } from "vitest"
import { Effect } from "effect"
import {
  DEFAULT_WALLET_SPEND_POLICY,
  evaluateSpendPolicy,
  formatWalletRailBadge,
  type WalletPaymentItem,
  type WalletReceiveResult,
  type WalletSendQuote,
  type WalletSendResult,
  type WalletSpendPolicy,
  type WalletUnclaimedDeposit
} from "@openagentsinc/wallet"
import {
  ALL_WALLET_TOOL_NAMES,
  createWalletWorkspaceTools,
  type WalletSendApprovalRequest
} from "../src/tools/walletTools.ts"
import type {
  ClaimAllDepositsSummary,
  PsionicWalletRuntime,
  WalletRuntimeSnapshot
} from "../src/wallet/walletRuntime.ts"
import { BUILTIN_COMMANDS } from "../src/contracts/command.ts"
import { handleClientSlashInput } from "../src/tui/clientSession.ts"
import { formatFooterRight } from "../src/tui/layout.ts"
import {
  createWalletModalState,
  reduceWalletModalKey
} from "../src/tui/modals/walletModal.ts"

function createStubWalletRuntime(overrides?: {
  balanceSats?: number
  initialized?: boolean
  policy?: Partial<WalletSpendPolicy>
}): {
  runtime: PsionicWalletRuntime
  sentCalls: Array<{ destination: string; amountSats?: number }>
} {
  let balanceSats = overrides?.balanceSats ?? 25_000
  let initialized = overrides?.initialized ?? true
  let policy: WalletSpendPolicy = {
    ...DEFAULT_WALLET_SPEND_POLICY,
    ...(overrides?.policy ?? {})
  }
  const sentCalls: Array<{ destination: string; amountSats?: number }> = []
  const listeners = new Set<(snap: WalletRuntimeSnapshot) => void>()

  const getSnapshot = (): WalletRuntimeSnapshot => ({
    initialized,
    connected: initialized,
    network: "mainnet",
    balanceSats,
    sparkAddress: initialized ? "spark1pgss9hf302s89vg4ntwrtestaddress" : null,
    npub: initialized ? "npub1fhccvl4axeuvxj7testnpub" : null,
    pubkeyHex: initialized ? "00".repeat(32) : null,
    storageBackend: initialized ? "file" : null,
    lastSyncedAtMs: initialized ? 1_700_000_000_000 : null,
    policy,
    spentLast24hSats: 0,
    remainingDailySats: policy.dailySpendLimitSats,
    loading: false,
    storageDir: "/tmp/psionic-wallet-test"
  })

  const runtime: PsionicWalletRuntime = {
    getSnapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getBadgeText: () => `₿ ${balanceSats.toLocaleString("en-US")} sats`,
    refresh: async () => getSnapshot(),
    createWallet: async () => {
      initialized = true
      return {
        snapshot: getSnapshot(),
        mnemonic: "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
        newlyCreated: true
      }
    },
    importWallet: async () => {
      initialized = true
      return getSnapshot()
    },
    revealMnemonic: async () =>
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
    receive: async (request): Promise<WalletReceiveResult> => ({
      method: request.method,
      paymentRequest:
        request.method === "lightning"
          ? "lnbc10u1p0testinvoice"
          : request.method === "spark"
            ? "spark1pgss9hf302s89vg4ntwrtestaddress"
            : "bc1ptestdepositaddress000000000000000",
      feeSats: 0,
      amountSats: request.amountSats
    }),
    prepareSend: async (options): Promise<WalletSendQuote> => {
      const amount = options.amountSats ?? 1_500
      const isOnchain = options.destination.startsWith("bc1")
      const destinationKind = isOnchain ? "bitcoin_onchain" : "bolt11"
      const policyEvaluation = await Effect.runPromise(
        evaluateSpendPolicy({
          policyFile: { schemaVersion: 1, policy, ledger: [] },
          amountSats: amount,
          isOnchain,
          source: options.source ?? "agent_tool"
        })
      )
      return {
        destination: options.destination,
        destinationKind,
        amountSats: amount,
        feeSats: 5,
        totalSats: amount + 5,
        isOnchain,
        policyEvaluation
      }
    },
    send: async (options): Promise<WalletSendResult> => {
      const amount = options.amountSats ?? 1_500
      if (amount > policy.maxSingleSendSats) {
        throw new Error(`Exceeds per-transaction limit (${policy.maxSingleSendSats} sats)`)
      }
      sentCalls.push({ destination: options.destination, amountSats: amount })
      balanceSats = Math.max(0, balanceSats - amount - 5)
      return {
        paymentId: "pay_test_001",
        destinationKind: options.destination.startsWith("bc1") ? "bitcoin_onchain" : "bolt11",
        amountSats: amount,
        feeSats: 5,
        status: "completed",
        idempotencyKey: options.idempotencyKey ?? "idem_test_001",
        balanceAfterSats: balanceSats
      }
    },
    listPayments: async (): Promise<ReadonlyArray<WalletPaymentItem>> => [
      {
        id: "pay_in_001",
        direction: "receive",
        status: "completed",
        method: "lightning",
        amountSats: 10_000,
        feeSats: 0,
        timestamp: 1_700_000_000
      }
    ],
    listUnclaimedDeposits: async (): Promise<ReadonlyArray<WalletUnclaimedDeposit>> => [],
    claimDeposits: async (): Promise<ClaimAllDepositsSummary> => ({
      claimed: [
        {
          txid: "aa".repeat(32),
          vout: 0,
          paymentId: "claim_001",
          amountSats: 5_000,
          feeSats: 100
        }
      ],
      failed: [],
      claimedSats: 5_000
    }),
    getPolicy: () => policy,
    updatePolicy: (patch) => {
      policy = { ...policy, ...patch }
      return policy
    },
    disconnect: async () => {}
  }

  return { runtime, sentCalls }
}

describe("Psionic Code Bitcoin/Spark wallet integration", () => {
  it("registers /wallet slash command and routes /wallet input to the wallet modal", () => {
    const cmd = BUILTIN_COMMANDS.find((c) => c.name === "wallet")
    expect(cmd).toBeDefined()
    expect(cmd?.description.toLowerCase()).toContain("bitcoin")

    const result = handleClientSlashInput("/wallet receive", {
      commands: BUILTIN_COMMANDS
    } as unknown as Parameters<typeof handleClientSlashInput>[1])
    expect(result).toEqual({
      kind: "output",
      text: "",
      openModal: "wallet",
      modalArgs: "receive"
    })
  })

  it("removes duplicate steer/queue hints from the right footer to make room for the under-rail wallet balance badge", () => {
    const idleFooter = formatFooterRight(false)
    expect(idleFooter).toBe("ctrl+c ×2 exit")
    expect(idleFooter).not.toContain("enter steer")
    expect(idleFooter).not.toContain("option+enter queue")

    const streamingFooter = formatFooterRight(true)
    expect(streamingFooter).toBe("esc interrupt")
    expect(streamingFooter).not.toContain("enter steer")
    expect(streamingFooter).not.toContain("option+enter queue")

    expect(formatWalletRailBadge({ initialized: false, balanceSats: 0 })).toBe("₿ 0 sats")
    expect(formatWalletRailBadge({ initialized: true, balanceSats: 1_250 })).toBe("₿ 1,250 sats")
    expect(formatWalletRailBadge({ initialized: true, balanceSats: 2_500_000 })).toBe("₿ 2,500,000 sats")
  })

  it("executes all 5 agentic wallet tools with spend-policy enforcement and approval gating", async () => {
    const { runtime, sentCalls } = createStubWalletRuntime({
      balanceSats: 25_000,
      policy: {
        autoApproveMaxSats: 1_000,
        maxSingleSendSats: 10_000,
        dailySpendLimitSats: 50_000
      }
    })
    const approvalRequests: WalletSendApprovalRequest[] = []
    let approveNext = true

    const tools = createWalletWorkspaceTools({
      getRuntime: () => runtime,
      requestSpendApproval: async (req) => {
        approvalRequests.push(req)
        return approveNext
      }
    })
    expect(tools.map((t) => t.name)).toEqual([...ALL_WALLET_TOOL_NAMES])

    const byName = new Map(tools.map((t) => [t.name, t]))
    const toolCtx = { cwd: "/tmp", sessionId: "wallet-test" } as Parameters<
      (typeof tools)[number]["executeRaw"]
    >[1]

    // 1. wallet_balance
    const balOut = await Effect.runPromise(byName.get("wallet_balance")!.executeRaw("{}", toolCtx))
    expect(balOut.ok).toBe(true)
    expect(balOut.content).toContain("25000")
    expect(balOut.content).toContain("spark1pgss")

    // 2. wallet_receive (lightning & onchain)
    const lnOut = await Effect.runPromise(
      byName.get("wallet_receive")!.executeRaw(
        JSON.stringify({ method: "lightning", amount_sats: 500, description: "coffee" }),
        toolCtx
      )
    )
    expect(lnOut.ok).toBe(true)
    expect(lnOut.content).toContain("lnbc10u1p0testinvoice")

    const btcOut = await Effect.runPromise(
      byName.get("wallet_receive")!.executeRaw(JSON.stringify({ method: "onchain" }), toolCtx)
    )
    expect(btcOut.ok).toBe(true)
    expect(btcOut.content).toContain("bc1ptestdepositaddress")

    // 3. wallet_send dry_run quotes without broadcasting
    const quoteOut = await Effect.runPromise(
      byName.get("wallet_send")!.executeRaw(
        JSON.stringify({ destination: "lnbc10u1p0testinvoice", amount_sats: 500, dry_run: true }),
        toolCtx
      )
    )
    expect(quoteOut.ok).toBe(true)
    expect(sentCalls).toHaveLength(0)

    // 4. wallet_send below autoApproveMaxSats sends without prompting
    const autoOut = await Effect.runPromise(
      byName.get("wallet_send")!.executeRaw(
        JSON.stringify({ destination: "lnbc10u1p0testinvoice", amount_sats: 500 }),
        toolCtx
      )
    )
    expect(autoOut.ok).toBe(true)
    expect(sentCalls).toHaveLength(1)
    expect(approvalRequests).toHaveLength(0)

    // 5. wallet_send above autoApproveMaxSats invokes approval callback (denied -> blocked)
    approveNext = false
    const deniedOut = await Effect.runPromise(
      byName.get("wallet_send")!.executeRaw(
        JSON.stringify({ destination: "lnbc50u1p0testinvoice", amount_sats: 5_000 }),
        toolCtx
      )
    )
    expect(deniedOut.ok).toBe(false)
    expect(approvalRequests).toHaveLength(1)
    expect(sentCalls).toHaveLength(1)

    // 6. wallet_send above autoApproveMaxSats approved -> broadcasts
    approveNext = true
    const approvedOut = await Effect.runPromise(
      byName.get("wallet_send")!.executeRaw(
        JSON.stringify({ destination: "lnbc50u1p0testinvoice", amount_sats: 5_000 }),
        toolCtx
      )
    )
    expect(approvedOut.ok).toBe(true)
    expect(approvalRequests).toHaveLength(2)
    expect(sentCalls).toHaveLength(2)

    // 7. wallet_history
    const histOut = await Effect.runPromise(byName.get("wallet_history")!.executeRaw("{}", toolCtx))
    expect(histOut.ok).toBe(true)
    expect(histOut.content).toContain("pay_in_001")

    // 8. wallet_claim_deposits
    const claimOut = await Effect.runPromise(
      byName.get("wallet_claim_deposits")!.executeRaw("{}", toolCtx)
    )
    expect(claimOut.ok).toBe(true)
    expect(claimOut.content).toContain("claim_001")
  })

  it("cycles /wallet modal tabs and handles escape cleanly", () => {
    const { runtime } = createStubWalletRuntime({ balanceSats: 42_000 })
    const initial = createWalletModalState(runtime.getSnapshot(), "overview")
    expect(initial.activeTab).toBe("overview")

    const afterTab = reduceWalletModalKey(initial, {
      name: "tab",
      sequence: "\t",
      ctrl: false,
      meta: false,
      shift: false
    })
    expect(afterTab.state.activeTab).toBe("receive")

    const afterEsc = reduceWalletModalKey(afterTab.state, {
      name: "escape",
      sequence: "\u001b",
      ctrl: false,
      meta: false,
      shift: false
    })
    expect(afterEsc.result).toEqual({ handled: true, close: true })
  })
})
