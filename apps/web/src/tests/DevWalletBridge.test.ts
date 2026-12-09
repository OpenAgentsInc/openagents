import { afterEach, describe, expect, it } from "vitest"
import { formatSatsDual } from "@openagentsinc/shared/wallet-bridge.ts"
import { isDevWalletUiEnabled, setDevWalletUiForTests } from "@openagentsinc/shared/workspace-flags.ts"

describe("Dev-only Spark Wallet feature flag & satoshi formatting (#14554)", () => {
  afterEach(() => {
    setDevWalletUiForTests(null)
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
})
