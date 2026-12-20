import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { Effect, Exit } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  classifyWalletDestination,
  createSparkWalletClient,
  DEFAULT_WALLET_SPEND_POLICY,
  deriveNip06AgentIdentity,
  evaluateSpendPolicy,
  formatSatsAsBtc,
  formatSatsNumber,
  formatWalletRailBadge,
  generateBip39Mnemonic12,
  importWalletSeed,
  loadOrCreateWalletSeed,
  readExistingWalletSeed,
  readWalletPolicyFileSync,
  recordWalletSpendSync,
  saveWalletSpendPolicySync,
  validateBip39Mnemonic
} from "../src/index.ts"

const tempDirs: string[] = []

function makeTempDir(prefix = "oa-wallet-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function createStubBreezModule(initialBalanceSats = 50_000) {
  let balanceSats = initialBalanceSats
  const payments: Array<{
    id: string
    paymentType: string
    status: string
    amount: bigint
    fees: bigint
    timestamp: number
    method: string
    details?: Record<string, unknown>
  }> = [
    {
      id: "pay-init-1",
      paymentType: "receive",
      status: "completed",
      amount: BigInt(initialBalanceSats),
      fees: 0n,
      timestamp: Math.floor(Date.now() / 1000) - 300,
      method: "spark",
      details: { description: "Initial funding" }
    }
  ]

  const deposits = [
    {
      txid: "a".repeat(64),
      vout: 0,
      amountSats: 12_000
    }
  ]

  return {
    defaultConfig: (_network: "mainnet" | "regtest") => ({}),
    connect: async () => ({
      getInfo: async () => ({ balanceSats }),
      syncWallet: async () => ({}),
      receivePayment: async (req: { paymentMethod: { type: string; amountSats?: number } }) => {
        if (req.paymentMethod.type === "bolt11Invoice") {
          return { paymentRequest: "lnbc100n1pstestinvoice", fee: 0n }
        }
        if (req.paymentMethod.type === "bitcoinAddress") {
          return { paymentRequest: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh", fee: 0n }
        }
        if (req.paymentMethod.type === "sparkInvoice") {
          return { paymentRequest: "spark1qtestinvoice", fee: 0n }
        }
        return { paymentRequest: "sp1pgss88testsparkaddress", fee: 0n }
      },
      parse: async (input: string) => {
        if (input.includes("@")) {
          return { type: "lightningAddress", payRequest: { callback: "https://example.com/lnurl" } }
        }
        if (input.startsWith("bc1") || input.startsWith("tb1")) {
          return { type: "bitcoinAddress", address: input }
        }
        if (input.startsWith("sp1")) {
          return { type: "sparkAddress", address: input }
        }
        return { type: "bolt11Invoice", invoice: input }
      },
      prepareSendPayment: async (req: { paymentRequest: string; amount?: bigint }) => {
        if (req.paymentRequest.startsWith("bc1")) {
          return {
            paymentMethod: {
              type: "bitcoinAddress",
              feeQuote: {
                speedFast: { userFeeSat: 500, l1BroadcastFeeSat: 1200 },
                speedMedium: { userFeeSat: 300, l1BroadcastFeeSat: 600 },
                speedSlow: { userFeeSat: 150, l1BroadcastFeeSat: 250 }
              }
            },
            amount: req.amount ?? 10_000n
          }
        }
        if (req.paymentRequest.startsWith("sp1")) {
          return {
            paymentMethod: { type: "sparkAddress", fee: 0 },
            amount: req.amount ?? 5_000n
          }
        }
        return {
          paymentMethod: { type: "bolt11Invoice", lightningFeeSats: 12 },
          amount: req.amount ?? 2_500n
        }
      },
      sendPayment: async (req: {
        prepareResponse: {
          amount: bigint
          paymentMethod: { type: string; lightningFeeSats?: number }
        }
        options?: { confirmationSpeed?: string }
      }) => {
        const amt = Number(req.prepareResponse.amount)
        const fee =
          req.prepareResponse.paymentMethod.type === "bitcoinAddress"
            ? req.options?.confirmationSpeed === "fast"
              ? 1700
              : req.options?.confirmationSpeed === "slow"
                ? 400
                : 900
            : req.prepareResponse.paymentMethod.type === "bolt11Invoice"
              ? 12
              : 0
        balanceSats = Math.max(0, balanceSats - amt - fee)
        const id = `pay-send-${payments.length + 1}`
        const method =
          req.prepareResponse.paymentMethod.type === "bitcoinAddress"
            ? "withdraw"
            : req.prepareResponse.paymentMethod.type === "sparkAddress"
              ? "spark"
              : "lightning"
        payments.unshift({
          id,
          paymentType: "send",
          status: "completed",
          amount: BigInt(amt),
          fees: BigInt(fee),
          timestamp: Math.floor(Date.now() / 1000),
          method,
          ...(method === "withdraw" ? { details: { txId: "f".repeat(64) } } : {})
        })
        return {
          payment: {
            id,
            status: "completed",
            amount: BigInt(amt),
            fees: BigInt(fee),
            ...(method === "withdraw" ? { details: { txId: "f".repeat(64) } } : {})
          }
        }
      },
      prepareLnurlPay: async (req: { amountSats: number }) => ({
        amountSats: req.amountSats,
        feeSats: 5
      }),
      lnurlPay: async (req: { prepareResponse: { amountSats: number; feeSats: number } }) => {
        balanceSats = Math.max(0, balanceSats - req.prepareResponse.amountSats - req.prepareResponse.feeSats)
        const id = `pay-lnurl-${payments.length + 1}`
        return {
          payment: {
            id,
            status: "completed",
            amount: BigInt(req.prepareResponse.amountSats),
            fees: BigInt(req.prepareResponse.feeSats)
          }
        }
      },
      listPayments: async () => ({ payments }),
      listUnclaimedDeposits: async () => ({ deposits }),
      claimDeposit: async (req: { txid: string; vout: number }) => {
        balanceSats += 12_000
        return {
          payment: {
            id: `claim-${req.txid.slice(0, 8)}:${req.vout}`,
            amount: 12_000n,
            fees: 250n,
            status: "completed"
          }
        }
      },
      disconnect: async () => {}
    })
  }
}

describe("@openagentsinc/wallet formatting & classification", () => {
  it("formats rail badges and BTC values cleanly", () => {
    expect(formatSatsNumber(12500)).toBe("12,500")
    expect(formatWalletRailBadge({ balanceSats: 12500, initialized: true })).toBe("₿ 12,500 sats")
    expect(formatWalletRailBadge({ balanceSats: 0, initialized: false })).toBe("₿ 0 sats")
    expect(formatWalletRailBadge({ balanceSats: 500, initialized: true, syncing: true })).toBe(
      "₿ 500 sats · sync"
    )
    expect(formatSatsAsBtc(100_000)).toBe("0.00100000 BTC")
  })

  it("classifies Lightning, Spark, LNURL, and on-chain Bitcoin destinations", () => {
    expect(classifyWalletDestination("lnbc10u1p0test")).toBe("bolt11")
    expect(classifyWalletDestination("lightning:lnbc10u1p0test")).toBe("bolt11")
    expect(classifyWalletDestination("satoshi@openagents.com")).toBe("lightning_address")
    expect(classifyWalletDestination("lnurl1dp68gurn8ghj7")).toBe("lnurl")
    expect(classifyWalletDestination("sp1pgss88testspark")).toBe("spark_address")
    expect(classifyWalletDestination("bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh")).toBe(
      "bitcoin_onchain"
    )
    expect(classifyWalletDestination("bitcoin:bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh?amount=0.001")).toBe(
      "bip21"
    )
  })
})

describe("@openagentsinc/wallet BIP-39 / NIP-06 custody", () => {
  it("generates, validates, persists (0600), and imports mnemonics deterministically", async () => {
    const dir = makeTempDir()
    const mnemonic = generateBip39Mnemonic12()
    expect(validateBip39Mnemonic(mnemonic)).toBe(true)
    expect(validateBip39Mnemonic("invalid words here")).toBe(false)

    const kp = deriveNip06AgentIdentity(mnemonic)
    expect(kp.npub.startsWith("npub1")).toBe(true)
    expect(kp.pubkeyHex).toHaveLength(64)

    // Initially empty
    const none = await Effect.runPromise(readExistingWalletSeed({ walletDir: dir, allowKeychain: false }))
    expect(none).toBeNull()

    // Create
    const created = await Effect.runPromise(loadOrCreateWalletSeed({ walletDir: dir, allowKeychain: false }))
    expect(created.newlyCreated).toBe(true)
    expect(created.storageBackend).toBe("file")
    const mode = fs.statSync(created.seedPath).mode & 0o777
    expect(mode).toBe(0o600)

    // Reload returns identical seed
    const reloaded = await Effect.runPromise(loadOrCreateWalletSeed({ walletDir: dir, allowKeychain: false }))
    expect(reloaded.newlyCreated).toBe(false)
    expect(reloaded.mnemonic).toBe(created.mnemonic)
    expect(reloaded.npub).toBe(created.npub)

    // Import refuses overwrite without force
    const overwriteErr = await Effect.runPromise(
      Effect.exit(importWalletSeed(mnemonic, { walletDir: dir, allowKeychain: false }))
    )
    expect(Exit.isFailure(overwriteErr)).toBe(true)

    // Import succeeds with force
    const imported = await Effect.runPromise(
      importWalletSeed(mnemonic, { walletDir: dir, allowKeychain: false, force: true })
    )
    expect(imported.npub).toBe(kp.npub)
  })
})

describe("@openagentsinc/wallet SpendPolicy", () => {
  it("enforces auto-approve threshold, single-send cap, daily rolling cap, and on-chain toggle", async () => {
    const dir = makeTempDir()
    const policyPath = path.join(dir, "policy.json")

    expect(readWalletPolicyFileSync(policyPath).policy).toEqual(DEFAULT_WALLET_SPEND_POLICY)

    saveWalletSpendPolicySync(policyPath, {
      autoApproveMaxSats: 1_000,
      maxSingleSendSats: 5_000,
      dailySpendLimitSats: 8_000,
      allowOnchainWithdraw: false
    })

    const file1 = readWalletPolicyFileSync(policyPath)

    // Under auto-approve -> no interactive approval needed
    const evalSmall = await Effect.runPromise(
      evaluateSpendPolicy({ policyFile: file1, amountSats: 500, isOnchain: false, source: "agent_tool" })
    )
    expect(evalSmall.requiresInteractiveApproval).toBe(false)

    // Over auto-approve, under maxSingle -> requires interactive approval
    const evalMed = await Effect.runPromise(
      evaluateSpendPolicy({ policyFile: file1, amountSats: 3_000, isOnchain: false, source: "agent_tool" })
    )
    expect(evalMed.requiresInteractiveApproval).toBe(true)

    // Over maxSingle -> rejected
    const evalTooBig = await Effect.runPromise(
      Effect.exit(
        evaluateSpendPolicy({ policyFile: file1, amountSats: 6_000, isOnchain: false, source: "agent_tool" })
      )
    )
    expect(Exit.isFailure(evalTooBig)).toBe(true)

    // On-chain disabled for agent -> rejected, but user_tui allowed!
    const evalOnchainAgent = await Effect.runPromise(
      Effect.exit(
        evaluateSpendPolicy({ policyFile: file1, amountSats: 1_000, isOnchain: true, source: "agent_tool" })
      )
    )
    expect(Exit.isFailure(evalOnchainAgent)).toBe(true)

    const evalOnchainUser = await Effect.runPromise(
      evaluateSpendPolicy({ policyFile: file1, amountSats: 50_000, isOnchain: true, source: "user_tui" })
    )
    expect(evalOnchainUser.allowed).toBe(true)
    expect(evalOnchainUser.requiresInteractiveApproval).toBe(false)

    // Record 5,000 agent spend -> next 4,000 exceeds 8,000 daily cap
    recordWalletSpendSync(policyPath, {
      idempotencyUuid: "idemp-1",
      amountSats: 5_000,
      feeSats: 10,
      kind: "lightning",
      destinationPreview: "lnbc...",
      timestampMs: Date.now(),
      source: "agent_tool"
    })
    const file2 = readWalletPolicyFileSync(policyPath)
    const evalDailyExceeded = await Effect.runPromise(
      Effect.exit(
        evaluateSpendPolicy({ policyFile: file2, amountSats: 4_000, isOnchain: false, source: "agent_tool" })
      )
    )
    expect(Exit.isFailure(evalDailyExceeded)).toBe(true)
  })
})

describe("@openagentsinc/wallet SparkWallet client lifecycle", () => {
  it("supports init, receive (lightning/spark/onchain), quote + send (lightning/lnurl/onchain), history, and deposit claiming", async () => {
    const dir = makeTempDir()
    const client = createSparkWalletClient({
      walletDir: dir,
      allowKeychain: false,
      loadSdkModule: async () => createStubBreezModule(50_000)
    })

    // Uninitialized cached status
    expect(client.getCachedStatus().initialized).toBe(false)

    // Init
    const init = await Effect.runPromise(client.initWallet())
    expect(init.newlyCreated).toBe(true)
    expect(init.status.balanceSats).toBe(50_000)
    expect(init.status.sparkAddress).toBe("sp1pgss88testsparkaddress")
    expect(init.status.npub?.startsWith("npub1")).toBe(true)

    // Receive across all 3 rails
    const ln = await Effect.runPromise(
      client.receive({ method: "lightning", amountSats: 1_000, description: "coffee" })
    )
    expect(ln.paymentRequest.startsWith("lnbc")).toBe(true)

    const spark = await Effect.runPromise(client.receive({ method: "spark" }))
    expect(spark.paymentRequest.startsWith("sp1")).toBe(true)

    const onchain = await Effect.runPromise(client.receive({ method: "onchain" }))
    expect(onchain.paymentRequest.startsWith("bc1")).toBe(true)

    // Prepare + Send on-chain withdrawal with speed quote
    const quote = await Effect.runPromise(
      client.prepareSend({
        destination: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
        amountSats: 10_000,
        confirmationSpeed: "fast",
        source: "user_tui"
      })
    )
    expect(quote.isOnchain).toBe(true)
    expect(quote.feeSats).toBe(1_700)
    expect(quote.onchainFeeQuote).toEqual({
      fastSats: 1_700,
      mediumSats: 900,
      slowSats: 400
    })

    const withdraw = await Effect.runPromise(
      client.send({
        destination: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
        amountSats: 10_000,
        confirmationSpeed: "fast",
        source: "user_tui"
      })
    )
    expect(withdraw.status).toBe("completed")
    expect(withdraw.feeSats).toBe(1_700)
    expect(withdraw.balanceAfterSats).toBe(38_300)
    expect(withdraw.txId).toBe("f".repeat(64))

    // Lightning Address / LNURL-Pay send
    const lnurlSend = await Effect.runPromise(
      client.send({
        destination: "alice@openagents.com",
        amountSats: 1_000,
        source: "agent_tool"
      })
    )
    expect(lnurlSend.destinationKind).toBe("lightning_address")
    expect(lnurlSend.balanceAfterSats).toBe(37_295)

    // History & unclaimed deposit claim
    const payments = await Effect.runPromise(client.listPayments())
    expect(payments.length).toBeGreaterThanOrEqual(2)

    const deposits = await Effect.runPromise(client.listUnclaimedDeposits())
    expect(deposits).toHaveLength(1)

    const claimed = await Effect.runPromise(
      client.claimDeposit({ txid: deposits[0]!.txid, vout: deposits[0]!.vout })
    )
    expect(claimed.amountSats).toBe(12_000)

    await Effect.runPromise(client.disconnect())
  })
})
