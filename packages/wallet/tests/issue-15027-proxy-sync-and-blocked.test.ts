import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { Cause, Effect } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  createSparkWalletClient,
  isProxyBlockedTransportError,
  type BreezSdkInstance,
  type BreezSdkModule
} from "../src/sparkWallet.ts"

const tmpDirs: Array<string> = []

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-wallet-15027-"))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe("Issue #15027 / #15028 — SparkWallet proxy-blocked vs upstream-down sync & send diagnostics", () => {
  it("distinguishes proxy-blocked (403 / 407 / pre-TLS drop) vs upstream-down errors in SparkWallet sync and send", async () => {
    const homeDir = makeTmpDir()
    const walletDir = path.join(homeDir, ".openagents", "wallet")

    let syncErrorMsg: string | null = null
    let syncAttempts = 0
    const fakeSdk: BreezSdkInstance = {
      getInfo: async () => ({
        identityPubkey: "02" + "a".repeat(64),
        balanceSats: 2,
        tokenBalances: new Map(),
        recoverableFundsSats: 0
      }),
      syncWallet: async () => {
        syncAttempts += 1
        if (syncErrorMsg) {
          return {
            lastSyncError: {
              type: "network",
              message: syncErrorMsg
            }
          } as never
        }
        return {}
      },
      receivePayment: async () => ({ paymentRequest: "spark1pgss8proxytest", fee: 0n }),
      parse: async () => ({ type: "sparkAddress" }) as never,
      prepareSendPayment: async () =>
        ({
          amount: 2n,
          paymentMethod: { type: "sparkAddress", fee: 0n }
        }) as never,
      sendPayment: async () =>
        ({
          payment: {
            id: "spark-refund-ok",
            paymentType: "send",
            status: "completed",
            amount: 2n,
            fees: 0n,
            timestamp: BigInt(Math.floor(Date.now() / 1000)),
            method: "spark"
          }
        }) as never,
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

    // 1. Proxy-blocked (403 / pre-TLS tunnel close) -> code === "proxy_blocked" without wasted retries
    syncAttempts = 0
    syncErrorMsg =
      "Tree service error: HTTP proxy blocked CONNECT tunnel (status 403 Forbidden) to 0.spark.lightspark.com:443 via http://127.0.0.1:18080 — host 0.spark.lightspark.com is not allowlisted by proxy"
    expect(isProxyBlockedTransportError(syncErrorMsg)).toBe(true)

    const blockedExit = await Effect.runPromiseExit(client.getStatus({ sync: true }))
    expect(blockedExit._tag).toBe("Failure")
    expect(syncAttempts).toBe(1)
    const blockedErr = blockedExit._tag === "Failure" ? (Cause.squash(blockedExit.cause) as { code?: string; message?: string }) : undefined
    expect(blockedErr?.code).toBe("proxy_blocked")
    expect(blockedErr?.message).toContain("blocked by HTTPS_PROXY")
    expect(blockedErr?.message).toContain("0.spark.lightspark.com")

    // Also verify send() surfaces proxy_blocked clearly before prepareSendPayment
    const sendBlockedExit = await Effect.runPromiseExit(
      client.send({
        destination: "spark1pgss8dave",
        amountSats: 2,
        source: "cli"
      })
    )
    expect(sendBlockedExit._tag).toBe("Failure")
    const sendBlockedErr = sendBlockedExit._tag === "Failure" ? (Cause.squash(sendBlockedExit.cause) as { code?: string }) : undefined
    expect(sendBlockedErr?.code).toBe("proxy_blocked")

    // 2. Pre-TLS proxy socket drop -> also classified as proxy_blocked
    const dropMsg =
      "Tree service error: HTTP proxy tunnel to 0.spark.lightspark.com:443 via http://127.0.0.1:18080 closed before TLS handshake completed (socket hang up) — proxy blocked or dropped egress to 0.spark.lightspark.com"
    expect(isProxyBlockedTransportError(dropMsg)).toBe(true)

    // 3. Upstream-down error -> code === "breez_sync_failed" (after 1 transient retry)
    syncAttempts = 0
    syncErrorMsg =
      "Tree service error: Upstream HTTPS request to 0.spark.lightspark.com:443 failed after proxy tunnel established: socket hang up"
    expect(isProxyBlockedTransportError(syncErrorMsg)).toBe(false)

    const upstreamExit = await Effect.runPromiseExit(client.getStatus({ sync: true }))
    expect(upstreamExit._tag).toBe("Failure")
    expect(syncAttempts).toBe(2)
    const upstreamErr = upstreamExit._tag === "Failure" ? (Cause.squash(upstreamExit.cause) as { code?: string; message?: string }) : undefined
    expect(upstreamErr?.code).toBe("breez_sync_failed")
    expect(upstreamErr?.message).not.toContain("blocked by HTTPS_PROXY")

    // 4. Recovery: sync + send succeed cleanly once proxy allows tunnel
    syncErrorMsg = null
    const sent = await Effect.runPromise(
      client.send({
        destination: "spark1pgss8dave",
        amountSats: 2,
        source: "cli"
      })
    )
    expect(sent.status).toBe("completed")
    expect(sent.amountSats).toBe(2)

    await Effect.runPromise(client.disconnect())
  })
})
