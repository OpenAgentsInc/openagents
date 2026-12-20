/**
 * Vitest DST suite (`vitest.tear.config.ts`, `tearVitestPlugin({ failOnLeakedTimers: true })`)
 * for `@openagentsinc/wallet` rolling 24h SpendPolicy window, concurrent send serialization,
 * ambiguous reservation reconciliation, and disconnect timer hygiene (#14939).
 */
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import type * as BreezSdkTypes from "@breeztech/breez-sdk-spark"
import { dst } from "@anomaly/tear/vitest"
import { Effect, Exit } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  computeSpentLast24hSats,
  createSparkWalletClient,
  readWalletPolicyFileSync,
  type BreezSdkModule
} from "../src/index.ts"

const FIXED_MNEMONIC =
  "leader monkey parrot ring guide accident before fence cannon height naive bean"

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-wallet-dst-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve()
  }
}

function makeDstStubSdk(opts?: {
  readonly sendDelayMs?: number
  readonly connectDelayMs?: number
}): {
  readonly module: BreezSdkModule
  setFailNextWithNetworkError: (v: boolean) => void
  getBroadcastCount: () => number
  getDisconnectCount: () => number
} {
  let balanceSats = 100_000
  let failNextNetwork = false
  let broadcasts = 0
  let disconnects = 0

  const dummyBolt11Details = (bolt11: string): BreezSdkTypes.Bolt11InvoiceDetails => ({
    description: "dst invoice",
    expiry: 3600,
    invoice: { bolt11, source: {} },
    minFinalCltvExpiryDelta: 18,
    network: "bitcoin",
    payeePubkey: "02" + "1".repeat(64),
    paymentHash: "b".repeat(64),
    paymentSecret: "c".repeat(64),
    routingHints: [],
    timestamp: Math.floor(Date.now() / 1000)
  })

  const module: BreezSdkModule = {
    defaultConfig: (network) => ({
      network,
      syncIntervalSecs: 60,
      preferSparkOverLightning: false,
      exitChainAutoFetchEnabled: false,
      useDefaultExternalInputParsers: false,
      privateEnabledDefault: false,
      leafOptimizationConfig: { autoEnabled: true, multiplicity: 1 },
      tokenOptimizationConfig: { autoEnabled: false, targetOutputCount: 1, minOutputsThreshold: 10 },
      maxConcurrentClaims: 4,
      backgroundTasksEnabled: false
    }),
    connect: async () => {
      if (opts?.connectDelayMs) {
        await new Promise<void>((resolve) => setTimeout(resolve, opts.connectDelayMs))
      }
      return {
        getInfo: async () => ({
          identityPubkey: "02" + "a".repeat(64),
          balanceSats,
          tokenBalances: new Map(),
          recoverableFundsSats: 0
        }),
        syncWallet: async () => ({}),
        receivePayment: async () => ({ paymentRequest: "sp1dsttest", fee: 0n }),
        parse: async (input) => ({ type: "bolt11Invoice", ...dummyBolt11Details(input) }),
        prepareSendPayment: async (req) => ({
          paymentMethod: {
            type: "bolt11Invoice",
            invoiceDetails: dummyBolt11Details(
              req.paymentRequest.type === "input" ? req.paymentRequest.input : ""
            ),
            lightningFeeSats: 100
          },
          amount: req.amount ?? 1_000n,
          feePolicy: "feesExcluded"
        }),
        sendPayment: async (req) => {
          if (opts?.sendDelayMs) {
            await new Promise<void>((resolve) => setTimeout(resolve, opts.sendDelayMs))
          }
          broadcasts += 1
          if (failNextNetwork) {
            failNextNetwork = false
            throw Object.assign(new Error("DST transport timeout"), { kind: "networkError" })
          }
          const amt = Number(req.prepareResponse.amount)
          balanceSats = Math.max(0, balanceSats - amt - 100)
          return {
            payment: {
              id: `pay_dst_${broadcasts}`,
              paymentType: "send",
              status: "completed",
              amount: BigInt(amt),
              fees: 100n,
              timestamp: Math.floor(Date.now() / 1000),
              method: "lightning"
            }
          }
        },
        prepareLnurlPay: async () => {
          throw new Error("unused")
        },
        lnurlPay: async () => {
          throw new Error("unused")
        },
        listPayments: async () => ({ payments: [] }),
        listUnclaimedDeposits: async () => ({ deposits: [] }),
        claimDeposit: async () => ({ outcome: { type: "submitted" } }),
        disconnect: async () => {
          disconnects += 1
        }
      }
    }
  }

  return {
    module,
    setFailNextWithNetworkError: (v) => {
      failNextNetwork = v
    },
    getBroadcastCount: () => broadcasts,
    getDisconnectCount: () => disconnects
  }
}

describe("@openagentsinc/wallet Tear DST (failOnLeakedTimers: true)", () => {
  it("enforces rolling 24h fee-inclusive spend cap and expires entries cleanly after 24h virtual time", async () => {
    const dir = makeTempDir()
    const stub = makeDstStubSdk({ sendDelayMs: 50 })
    const client = createSparkWalletClient({
      walletDir: dir,
      allowKeychain: false,
      env: { OA_WALLET_MNEMONIC: FIXED_MNEMONIC },
      loadSdkModule: async () => stub.module
    })

    client.updatePolicy({
      autoApproveMaxSats: 5_000,
      maxSingleSendSats: 5_000,
      dailySpendLimitSats: 4_000,
      allowOnchainWithdraw: true
    })

    // Fire 2 concurrent sends of 2,000 + 100 fee = 2,100 each (4,200 > 4,000 cap)
    const p1 = Effect.runPromise(
      Effect.exit(
        client.send({
          destination: "lnbc20u1p0dst1",
          amountSats: 2_000,
          idempotencyKey: "dst-key-1",
          source: "agent_tool"
        })
      )
    )
    const p2 = Effect.runPromise(
      Effect.exit(
        client.send({
          destination: "lnbc20u1p0dst2",
          amountSats: 2_000,
          idempotencyKey: "dst-key-2",
          source: "agent_tool"
        })
      )
    )

    await flushMicrotasks()
    await dst.advanceMs(50)
    await flushMicrotasks()
    await dst.runAllTimers()

    const [e1, e2] = await Promise.all([p1, p2])
    expect([e1, e2].filter((e) => Exit.isSuccess(e))).toHaveLength(1)
    expect([e1, e2].filter((e) => Exit.isFailure(e))).toHaveLength(1)
    expect(stub.getBroadcastCount()).toBe(1)

    // Ambiguous failure reserves 1,500 + 100 = 1,600 (total 3,700 <= 4,000)
    stub.setFailNextWithNetworkError(true)
    const pAmbig = Effect.runPromise(
      Effect.exit(
        client.send({
          destination: "lnbc15u1p0dstambig",
          amountSats: 1_500,
          idempotencyKey: "dst-key-ambig",
          source: "agent_tool"
        })
      )
    )
    await flushMicrotasks()
    await dst.advanceMs(50)
    const eAmbig = await pAmbig
    expect(Exit.isFailure(eAmbig)).toBe(true)

    const pf = readWalletPolicyFileSync(client.paths.policyPath)
    expect(computeSpentLast24hSats(pf.ledger, Date.now(), "agent_tool")).toBe(3_700)

    // Advance virtual clock past 24 hours -> window resets to 0 spent
    await dst.advanceMs(24 * 60 * 60 * 1000 + 1)
    const pAfterWindow = Effect.runPromise(
      Effect.exit(
        client.send({
          destination: "lnbc20u1p0dst3",
          amountSats: 2_000,
          idempotencyKey: "dst-key-3",
          source: "agent_tool"
        })
      )
    )
    await flushMicrotasks()
    await dst.advanceMs(50)
    const eAfterWindow = await pAfterWindow
    expect(Exit.isSuccess(eAfterWindow)).toBe(true)

    await Effect.runPromise(client.disconnect())
    expect(dst.pendingTimerCount()).toBe(0)
  })

  it("cancels in-flight connect on disconnect with zero leaked timers", async () => {
    const dir = makeTempDir()
    const stub = makeDstStubSdk({ connectDelayMs: 500 })
    const client = createSparkWalletClient({
      walletDir: dir,
      allowKeychain: false,
      env: { OA_WALLET_MNEMONIC: FIXED_MNEMONIC },
      loadSdkModule: async () => stub.module
    })

    const connectP = Effect.runPromise(Effect.exit(client.getStatus({ sync: true })))
    await flushMicrotasks()
    await dst.advanceMs(100)
    const disconnectP = Effect.runPromise(client.disconnect())
    await flushMicrotasks()
    await dst.advanceMs(500)

    const [connectExit] = await Promise.all([connectP, disconnectP])
    expect(Exit.isFailure(connectExit)).toBe(true)
    expect(stub.getDisconnectCount()).toBe(1)
    expect(dst.pendingTimerCount()).toBe(0)
  })
})
