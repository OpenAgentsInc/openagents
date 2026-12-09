import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import { afterEach, describe, expect, it, vi } from "vitest"
import { formatSatsDual } from "@openagentsinc/shared/wallet-bridge.ts"
import { isDevWalletUiEnabled, setDevWalletUiForTests } from "@openagentsinc/shared/workspace-flags.ts"
import { setMobileBridgeTestAdapter } from "../client/services/MobileBridge.ts"
import {
  DevWalletClient,
  DevWalletClientError,
  DevWalletClientLive,
  makeDevWalletClient,
  setDevWalletTransportForTests
} from "../client/services/WalletClient.ts"

const here = path.dirname(fileURLToPath(import.meta.url))

describe("Dev-only Spark Wallet feature flag, satoshi formatting & WalletClient (#14554, #14627)", () => {
  afterEach(() => {
    setDevWalletUiForTests(null)
    setDevWalletTransportForTests(null)
    setMobileBridgeTestAdapter(null)
    if (typeof window !== "undefined") {
      const win = window as unknown as Record<string, unknown>
      delete win["OpenAgentsDesktop"]
      delete win["oaDesktop"]
    }
  })

  it("hard-disables wallet UI in production/release builds even if env/storage flags are set", () => {
    expect(isDevWalletUiEnabled({ isDevBuild: false, envFlag: "1" })).toBe(false)
    expect(isDevWalletUiEnabled({ isDevBuild: false, storageFlag: "1" })).toBe(false)
    expect(isDevWalletUiEnabled({ isDevBuild: true, envFlag: "0" })).toBe(false)
    expect(isDevWalletUiEnabled({ isDevBuild: true, envFlag: "1" })).toBe(true)
    expect(isDevWalletUiEnabled({ isDevBuild: true, storageFlag: "1" })).toBe(true)
  })

  it("formats satoshis and BTC accurately", () => {
    expect(formatSatsDual(25_000)).toEqual({
      sats: "25,000 sats",
      btc: "0.00025000 BTC"
    })
    expect(formatSatsDual(-5)).toEqual({
      sats: "0 sats",
      btc: "0.00000000 BTC"
    })
  })

  it("keeps WalletClient.ts free of static .wasm imports (iOS WKWebView / build:mobile rule)", () => {
    const source = fs.readFileSync(
      path.resolve(here, "../client/services/WalletClient.ts"),
      "utf8"
    )
    const importSpecs = [
      ...source.matchAll(/(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g)
    ].map((m) => m[1] ?? "")
    expect(importSpecs.length).toBeGreaterThan(0)
    for (const spec of importSpecs) {
      expect(spec).not.toMatch(/\.wasm\b/i)
      expect(spec).not.toContain("@breeztech/breez-sdk-spark")
    }
  })

  it("fails closed across all 8 RPC methods when isDevWalletUiEnabled() is false without touching transports", async () => {
    setDevWalletUiForTests(false)
    const transportSpy = vi.fn(async () => ({ ok: true }))
    setDevWalletTransportForTests(transportSpy)

    const client = makeDevWalletClient()
    const calls: ReadonlyArray<Effect.Effect<unknown, DevWalletClientError>> = [
      client.status(),
      client.receive({ kind: "lightning", amountSats: 1_000 }),
      client.quote({ destination: "spark1dest", amountSats: 500 }),
      client.pay({ destination: "spark1dest", amountSats: 500, approved: true }),
      client.history(),
      client.backupStatus(),
      client.exportExit(),
      client.verifyP2mrSweep({ destAddress: "bc1ztest", balanceSat: 10_000, feeSat: 200 })
    ]

    for (const eff of calls) {
      const outcome = await Effect.runPromise(Effect.result(eff))
      expect(outcome._tag).toBe("Failure")
      if (outcome._tag === "Failure") {
        expect(outcome.failure._tag).toBe("DevWalletClientError")
        expect(outcome.failure.code).toBe("disabled")
      }
    }
    expect(transportSpy).not.toHaveBeenCalled()
  })

  it("routes all 8 RPC methods cleanly via transport adapter when enabled", async () => {
    setDevWalletUiForTests(true)
    const seen: Array<{
      readonly desktop: string
      readonly mobile: string
      readonly params?: Record<string, unknown> | undefined
    }> = []

    setDevWalletTransportForTests(async (desktopMethod, mobileMethod, params) => {
      seen.push({ desktop: desktopMethod, mobile: mobileMethod, params })
      switch (desktopMethod) {
        case "wallet:status":
          return {
            ok: true,
            status: "ready",
            network: "regtest",
            balanceSats: 25_000,
            sparkAddress: "spark1testaddr",
            dailyLimitSats: 20_000,
            dailySpentSats: 1_000,
            dailyRemainingSats: 19_000,
            transport: "desktop-ipc"
          }
        case "wallet:receive":
          return {
            ok: true,
            kind: "lightning",
            paymentRequest: "lnbcrt1000n1test",
            feeSats: 0
          }
        case "wallet:quote":
          return {
            ok: true,
            rail: "lightning",
            recipient: "lnbcrt500n1dest",
            amountSats: 500,
            feeSats: 5,
            expiresAtSec: 1_765_000_999,
            highFeeWarning: false
          }
        case "wallet:pay":
          return {
            ok: true,
            status: "sent",
            paymentId: "pay_123",
            idempotencyUuid: "uuid_123",
            amountSats: 500,
            feeSats: 5
          }
        case "wallet:history":
          return {
            ok: true,
            receipts: [
              {
                timestamp: 1_765_000_000,
                id: "pay_123",
                rail: "lightning",
                recipient: "lnbcrt500n1dest",
                amountSats: 500,
                feeSats: 5,
                outcome: "sent"
              }
            ]
          }
        case "wallet:backup-status":
          return {
            ok: true,
            hasSeed: true,
            custodyKind: "desktop-safe-storage-hkdf",
            hasExitBackup: true,
            lastExitSyncSec: 1_765_000_000
          }
        case "wallet:export-exit":
          return {
            ok: true,
            byteLength: 2048,
            sha256Hex: "aa".repeat(32),
            exportedAtSec: 1_765_000_010
          }
        case "wallet:verify-p2mr-sweep":
          return {
            ok: true,
            admitted: true,
            verdict: "wp_ok",
            message: "Admitted by Coax policy."
          }
      }
    })

    const results = await Effect.runPromise(
      Effect.gen(function* () {
        const wallet = yield* DevWalletClient
        const status = yield* wallet.status()
        const receive = yield* wallet.receive({ kind: "lightning", amountSats: 1_000 })
        const quote = yield* wallet.quote({ destination: "lnbcrt500n1dest", amountSats: 500 })
        const pay = yield* wallet.pay({
          destination: "lnbcrt500n1dest",
          amountSats: 500,
          approved: true,
          idempotencyKey: "key-1"
        })
        const history = yield* wallet.history()
        const backup = yield* wallet.backupStatus()
        const exitExport = yield* wallet.exportExit()
        const p2mr = yield* wallet.verifyP2mrSweep({
          destAddress: "bc1zqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq0l4v9q",
          balanceSat: 25_000,
          feeSat: 250
        })
        return { status, receive, quote, pay, history, backup, exitExport, p2mr }
      }).pipe(Effect.provide(DevWalletClientLive))
    )

    expect(results.status.balanceSats).toBe(25_000)
    expect(results.status.sparkAddress).toBe("spark1testaddr")
    expect(results.receive.paymentRequest).toBe("lnbcrt1000n1test")
    expect(results.quote.feeSats).toBe(5)
    expect(results.pay.status).toBe("sent")
    expect(results.pay.paymentId).toBe("pay_123")
    expect(results.history).toHaveLength(1)
    expect(results.backup.hasExitBackup).toBe(true)
    expect(results.exitExport.byteLength).toBe(2048)
    expect(results.p2mr.admitted).toBe(true)

    expect(seen.map((s) => [s.desktop, s.mobile])).toEqual([
      ["wallet:status", "wallet.status"],
      ["wallet:receive", "wallet.receive"],
      ["wallet:quote", "wallet.quote"],
      ["wallet:pay", "wallet.pay"],
      ["wallet:history", "wallet.history"],
      ["wallet:backup-status", "wallet.backupStatus"],
      ["wallet:export-exit", "wallet.exportExit"],
      ["wallet:verify-p2mr-sweep", "wallet.verifyP2mrSweep"]
    ])
  })

  it("routes directly to Electron Desktop window.OpenAgentsDesktop.ide.invoke when enabled", async () => {
    setDevWalletUiForTests(true)
    const invokeSpy = vi.fn(async (method: string) => ({
      ok: true,
      status: "ready",
      network: "signet",
      balanceSats: 12_345,
      dailyLimitSats: 20_000,
      dailySpentSats: 0,
      dailyRemainingSats: 20_000,
      calledMethod: method
    }))

    const prevWindow = globalThis.window
    const mockWindow = {
      OpenAgentsDesktop: {
        ide: { invoke: invokeSpy }
      }
    }
    vi.stubGlobal("window", mockWindow)
    try {
      const client = makeDevWalletClient()
      const status = await Effect.runPromise(client.status())
      expect(invokeSpy).toHaveBeenCalledWith("wallet:status", {})
      expect(status.ok).toBe(true)
      expect(status.network).toBe("signet")
      expect(status.balanceSats).toBe(12_345)
      expect(status.transport).toBe("desktop-ipc")
    } finally {
      vi.stubGlobal("window", prevWindow)
    }
  })

  it("routes to iOS and Android MobileBridge SparkBridgeHost RPCs when running on mobile", async () => {
    setDevWalletUiForTests(true)
    const mobileInvoke = vi.fn(async (method: string) => ({
      ok: true,
      status: "ready",
      network: "regtest",
      balanceSats: 8_800,
      dailyLimitSats: 20_000,
      dailySpentSats: 0,
      dailyRemainingSats: 20_000,
      method
    }))

    setMobileBridgeTestAdapter({
      initMeta: { os: "ios", appVersion: "1.0.0-dev", apiOrigin: "https://openagents.com" },
      invoke: mobileInvoke,
      subscribe: () => () => undefined
    })

    const client = makeDevWalletClient()
    const iosStatus = await Effect.runPromise(client.status())
    expect(mobileInvoke).toHaveBeenCalledWith("wallet.status", {})
    expect(iosStatus.transport).toBe("ios-bridge")
    expect(iosStatus.balanceSats).toBe(8_800)

    setMobileBridgeTestAdapter({
      initMeta: { os: "android", appVersion: "1.0.0-dev", apiOrigin: "https://openagents.com" },
      invoke: mobileInvoke,
      subscribe: () => () => undefined
    })
    const androidStatus = await Effect.runPromise(client.status())
    expect(androidStatus.transport).toBe("android-bridge")
  })

  it("fails cleanly with no_native_wallet_host when enabled without Desktop or Mobile host", async () => {
    setDevWalletUiForTests(true)
    const client = makeDevWalletClient()
    const res = await Effect.runPromise(Effect.result(client.status()))
    expect(res._tag).toBe("Failure")
    if (res._tag === "Failure") {
      expect(res.failure.code).toBe("no_native_wallet_host")
    }
  })
})
