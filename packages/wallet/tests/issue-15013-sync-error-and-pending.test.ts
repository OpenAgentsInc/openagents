import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import * as Effect from "effect/Effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  createSparkWalletClient,
  type BreezSdkInstance,
  type BreezSdkModule
} from "../src/sparkWallet.ts"

const tmpDirs: Array<string> = []

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-wallet-15013-"))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Issue #15013: Spark wallet sync error surfacing & pending inbound sats", () => {
  it("fails loudly when sdk.syncWallet returns lastSyncError instead of reporting connected balanceSats=0", async () => {
    const homeDir = makeTmpDir()
    const walletDir = path.join(homeDir, ".openagents", "wallet")
    let failSync = false
    const fakeSdk: BreezSdkInstance = {
      getInfo: async () => ({ identityPubkey: "02" + "1".repeat(64), balanceSats: 0, tokenBalances: new Map(), recoverableFundsSats: 0 }),
      syncWallet: async () =>
        failSync
          ? ({
              lastSyncError: {
                type: "network",
                message: "Transport error: connect ECONNREFUSED 127.0.0.1:1"
              }
            } as unknown as Record<string, never>)
          : ({} as Record<string, never>),
      receivePayment: async () => ({ paymentRequest: "spark1pgss8test15013", fee: 0n }),
      parse: async () => {
        throw new Error("unused")
      },
      prepareSendPayment: async () => {
        throw new Error("unused")
      },
      sendPayment: async () => {
        throw new Error("unused")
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

    const loadSdkModule = async (): Promise<BreezSdkModule> => ({
      defaultConfig: (network) => ({ network }) as never,
      connect: async () => fakeSdk
    })

    const client = createSparkWalletClient({
      homeDir,
      walletDir,
      allowKeychain: false,
      loadSdkModule
    })

    // Initialize wallet cleanly first
    const init = await Effect.runPromise(client.initWallet())
    expect(init.status.initialized).toBe(true)
    expect(init.status.balanceSats).toBe(0)

    // Now simulate Breez SDK returning lastSyncError on syncWallet (proxy/network failure)
    failSync = true
    const exit = await Effect.runPromiseExit(client.getStatus({ sync: true }))
    expect(exit._tag).toBe("Failure")
    const errStr = String(exit)
    expect(errStr).toContain("WalletSdkError")
    expect(errStr).toContain("Spark wallet sync failed")
    expect(errStr).toContain("ECONNREFUSED")

    await Effect.runPromise(client.disconnect())
  })

  it("reports pendingReceiveSats when inbound Spark payments are still pending", async () => {
    const homeDir = makeTmpDir()
    const walletDir = path.join(homeDir, ".openagents", "wallet")
    const fakeSdk: BreezSdkInstance = {
      getInfo: async () => ({ identityPubkey: "02" + "1".repeat(64), balanceSats: 0, tokenBalances: new Map(), recoverableFundsSats: 0 }),
      syncWallet: async () => ({}),
      receivePayment: async () => ({ paymentRequest: "spark1pgss8pending15013", fee: 0n }),
      parse: async () => {
        throw new Error("unused")
      },
      prepareSendPayment: async () => {
        throw new Error("unused")
      },
      sendPayment: async () => {
        throw new Error("unused")
      },
      prepareLnurlPay: async () => {
        throw new Error("unused")
      },
      lnurlPay: async () => {
        throw new Error("unused")
      },
      listPayments: async () => ({
        payments: [
          {
            id: "spark-pending-2sat",
            paymentType: "receive",
            status: "pending",
            amount: 2n,
            fees: 0n,
            timestamp: BigInt(Math.floor(Date.now() / 1000)),
            method: "spark"
          } as never
        ]
      }),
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

    const init = await Effect.runPromise(client.initWallet())
    expect(init.status.balanceSats).toBe(0)
    expect(init.status.pendingReceiveSats).toBe(2)

    await Effect.runPromise(client.disconnect())
  })
})
