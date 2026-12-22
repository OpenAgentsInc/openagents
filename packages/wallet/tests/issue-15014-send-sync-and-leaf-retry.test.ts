import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  buildBitcoinOnlySparkConfig,
  createSparkWalletClient,
  type BreezSdkInstance,
  type BreezSdkModule
} from "../src/sparkWallet.ts"

const tmpDirs: Array<string> = []

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-wallet-15014-"))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Issue #15014: Spark wallet send syncs leaf tree & retries leaf selection safely", () => {
  it("disables background leafOptimizationConfig.autoEnabled so short-lived CLI processes never orphan Swap reservations", () => {
    const cfg = buildBitcoinOnlySparkConfig(
      (network) => ({
        network,
        leafOptimizationConfig: { autoEnabled: true, multiplicity: 1 },
        tokenOptimizationConfig: { autoEnabled: true, targetOutputCount: 5, minOutputsThreshold: 50 }
      }),
      { network: "mainnet" }
    )
    expect(cfg.leafOptimizationConfig.autoEnabled).toBe(false)
    expect(cfg.leafOptimizationConfig.multiplicity).toBe(1)
    expect(cfg.tokenOptimizationConfig.autoEnabled).toBe(false)
  })

  it("calls syncWallet before prepareSendPayment and retries once on leaf-selection error", async () => {
    const homeDir = makeTmpDir()
    const walletDir = path.join(homeDir, ".openagents", "wallet")
    const events: Array<string> = []
    let sendCalls = 0
    let balance = 2n

    const fakeSdk: BreezSdkInstance = {
      getInfo: async () => ({ identityPubkey: "02" + "2".repeat(64), balanceSats: Number(balance), tokenBalances: new Map(), recoverableFundsSats: 0 }),
      syncWallet: async () => {
        events.push("sync")
        return {}
      },
      receivePayment: async () => ({ paymentRequest: "spark1pgss8sender15014", fee: 0n }),
      parse: async () => ({ type: "sparkAddress" }) as never,
      prepareSendPayment: async () => {
        events.push("prepare")
        return {
          amount: 1n,
          paymentMethod: { type: "sparkAddress", fee: 0n }
        } as never
      },
      sendPayment: async () => {
        sendCalls += 1
        events.push(`send:${sendCalls}`)
        if (sendCalls === 1) {
          throw new Error("SparkSdkError: Tree service error: generic error: Failed to select leaves after all retries")
        }
        balance = 1n
        return {
          payment: {
            id: "spark-p2p-15014",
            paymentType: "send",
            status: "completed",
            amount: 1n,
            fees: 0n,
            timestamp: BigInt(Math.floor(Date.now() / 1000)),
            method: "spark"
          }
        } as never
      },
      prepareLnurlPay: async () => {
        throw new Error("unused")
      },
      lnurlPay: async () => {
        throw new Error("unused")
      },
      listPayments: async () => ({ payments: [] }),
      listUnclaimedDeposits: async () => ({ deposits: [] }),
      claimDeposit: async () => {
        throw new Error("unused")
      },
      disconnect: async () => {}
    }

    const client = createSparkWalletClient({
      homeDir,
      walletDir,
      allowKeychain: false,
      loadSdkModule: async (): Promise<BreezSdkModule> => ({
        defaultConfig: (network) => ({ network }) as never,
        connect: async () => fakeSdk
      })
    })

    await Effect.runPromise(client.initWallet())
    events.length = 0

    const res = await Effect.runPromise(
      client.send({
        destination: "spark1pgss8receiver15014",
        amountSats: 1,
        source: "cli"
      })
    )

    expect(res.paymentId).toBe("spark-p2p-15014")
    expect(res.amountSats).toBe(1)
    expect(res.balanceAfterSats).toBe(1)
    // Verify sync occurred BEFORE first prepare, and re-synced + re-prepared before retry send
    expect(events).toEqual(["sync", "prepare", "send:1", "sync", "prepare", "send:2"])

    await Effect.runPromise(client.disconnect())
  })

  it("never retries ambiguous transport errors (double-spend safety)", async () => {
    const homeDir = makeTmpDir()
    const walletDir = path.join(homeDir, ".openagents", "wallet")
    let sendCalls = 0

    const fakeSdk: BreezSdkInstance = {
      getInfo: async () => ({ identityPubkey: "02" + "3".repeat(64), balanceSats: 10, tokenBalances: new Map(), recoverableFundsSats: 0 }),
      syncWallet: async () => ({}),
      receivePayment: async () => ({ paymentRequest: "spark1pgss8sender2", fee: 0n }),
      parse: async () => ({ type: "sparkAddress" }) as never,
      prepareSendPayment: async () =>
        ({ amount: 2n, paymentMethod: { type: "sparkAddress", fee: 0n } }) as never,
      sendPayment: async () => {
        sendCalls += 1
        throw new Error("socket hang up ECONNRESET during broadcast")
      },
      prepareLnurlPay: async () => {
        throw new Error("unused")
      },
      lnurlPay: async () => {
        throw new Error("unused")
      },
      listPayments: async () => ({ payments: [] }),
      listUnclaimedDeposits: async () => ({ deposits: [] }),
      claimDeposit: async () => {
        throw new Error("unused")
      },
      disconnect: async () => {}
    }

    const client = createSparkWalletClient({
      homeDir,
      walletDir,
      allowKeychain: false,
      loadSdkModule: async (): Promise<BreezSdkModule> => ({
        defaultConfig: (network) => ({ network }) as never,
        connect: async () => fakeSdk
      })
    })

    await Effect.runPromise(client.initWallet())
    const exit = await Effect.runPromiseExit(
      client.send({
        destination: "spark1pgss8receiver2",
        amountSats: 2,
        source: "cli"
      })
    )

    expect(exit._tag).toBe("Failure")
    expect(String(exit)).toContain("WalletOutcomeUnknownError")
    expect(sendCalls).toBe(1)

    await Effect.runPromise(client.disconnect())
  })
})
