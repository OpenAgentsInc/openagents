import { Effect } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import { formatSatsDual } from "@openagentsinc/shared/wallet-bridge.ts"
import { isDevWalletUiEnabled, setDevWalletUiForTests } from "@openagentsinc/shared/workspace-flags.ts"
import { makeDevWalletClient, setDevWalletTransportForTests } from "../client/services/WalletClient.ts"

describe("Dev-only Spark Wallet feature flag & WalletClient (#14554)", () => {
  afterEach(() => {
    setDevWalletUiForTests(null)
    setDevWalletTransportForTests(null)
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

  it("routes DevWalletClient methods through platform transport when dev flag is active", async () => {
    const calls: Array<{ desktop: string; mobile: string }> = []
    setDevWalletUiForTests(true)
    setDevWalletTransportForTests(async (desktopMethod, mobileMethod) => {
      calls.push({ desktop: desktopMethod, mobile: mobileMethod })
      if (mobileMethod === "wallet.status") {
        return {
          ok: true,
          status: "ready",
          network: "regtest",
          balanceSats: 4200,
          sparkAddress: "spark1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk",
          dailyLimitSats: 20_000,
          dailySpentSats: 0,
          dailyRemainingSats: 20_000,
          transport: "ios-bridge"
        }
      }
      if (mobileMethod === "wallet.verifyP2mrSweep") {
        return { ok: true, admitted: true, verdict: "wp_ok", message: "Admitted" }
      }
      return { ok: true }
    })

    const client = makeDevWalletClient()
    const st = await Effect.runPromise(client.status())
    expect(st.balanceSats).toBe(4200)
    expect(st.transport).toBe("ios-bridge")

    const sweep = await Effect.runPromise(
      client.verifyP2mrSweep({
        destAddress: "bc1zqypqxpq9qcrsszg2pvxq6rs0zqg3yyc5z5tpwxqergd3c8g7rusqxtka2c",
        balanceSat: 4200,
        feeSat: 200
      })
    )
    expect(sweep.admitted).toBe(true)
    expect(calls).toEqual([
      { desktop: "wallet:status", mobile: "wallet.status" },
      { desktop: "wallet:verify-p2mr-sweep", mobile: "wallet.verifyP2mrSweep" }
    ])

    // Fails closed when flag is off
    setDevWalletUiForTests(false)
    const disabledRes = await Effect.runPromise(Effect.result(client.status()))
    expect(disabledRes._tag).toBe("Failure")
  })
})
