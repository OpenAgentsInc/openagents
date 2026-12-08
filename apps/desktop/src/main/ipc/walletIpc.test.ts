import { Layer } from "effect"
import { describe, expect, it } from "vitest"
import {
  makeFakeSparkDriver,
  makeInMemoryWalletLedgerLayer,
  makeWalletServiceLayer,
  WalletPolicyWasmLive
} from "@openagentsinc/wallet"
import { handleWalletIdeInvoke, isDevWalletMainEnabled } from "./walletIpc.ts"

describe("Desktop Dev Wallet IDE IPC (#14554)", () => {
  it("hard-disables wallet IPC in packaged/production builds regardless of env flag", async () => {
    expect(isDevWalletMainEnabled({ isPackaged: true, env: { OA_DEV_WALLET: "1" } })).toBe(false)
    expect(
      isDevWalletMainEnabled({ isPackaged: false, env: { NODE_ENV: "production", OA_DEV_WALLET: "1" } })
    ).toBe(false)
    expect(isDevWalletMainEnabled({ isPackaged: false, env: {} })).toBe(false)
    expect(isDevWalletMainEnabled({ isPackaged: false, env: { OA_DEV_WALLET: "1" } })).toBe(true)

    const blocked = await handleWalletIdeInvoke("wallet:status", {}, {
      isPackaged: true,
      env: { OA_DEV_WALLET: "1" }
    })
    expect(blocked["ok"]).toBe(false)
    expect(blocked["status"]).toBe("disabled")
  })

  it("handles all 8 wallet:* IDE methods through Coax wallet-policy.wasm in dev mode", async () => {
    const fake = makeFakeSparkDriver({ network: "regtest", initialBalanceSats: 15_000, feeSats: 2 })
    const walletLayer = makeWalletServiceLayer().pipe(
      Layer.provideMerge(
        Layer.mergeAll(WalletPolicyWasmLive, fake.layer, makeInMemoryWalletLedgerLayer())
      )
    )
    const opts = { isPackaged: false, env: { OA_DEV_WALLET: "1" }, walletLayer }

    const st = await handleWalletIdeInvoke("wallet:status", {}, opts)
    expect(st["ok"]).toBe(true)
    expect(st["balanceSats"]).toBe(15_000)
    expect(st["transport"]).toBe("desktop-ipc")

    const recv = await handleWalletIdeInvoke("wallet:receive", { kind: "spark" }, opts)
    expect(recv["ok"]).toBe(true)
    expect(String(recv["paymentRequest"])).toMatch(/^spark1/)

    const dest = "spark1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk"
    const quote = await handleWalletIdeInvoke("wallet:quote", { destination: dest, amountSats: 250 }, opts)
    expect(quote["ok"]).toBe(true)
    expect(quote["amountSats"]).toBe(250)
    expect(quote["feeSats"]).toBe(2)

    const denied = await handleWalletIdeInvoke(
      "wallet:pay",
      { destination: dest, amountSats: 250, approved: false },
      opts
    )
    expect(denied["ok"]).toBe(false)
    expect(denied["status"]).toBe("refused_by_user")

    const paid = await handleWalletIdeInvoke(
      "wallet:pay",
      { destination: dest, amountSats: 250, approved: true, idempotencyKey: "ipc-pay-1" },
      opts
    )
    expect(paid["ok"]).toBe(true)
    expect(paid["status"]).toBe("sent")
    expect(fake.controller.currentBalanceSats()).toBe(15_000 - 252)

    const hist = await handleWalletIdeInvoke("wallet:history", {}, opts)
    expect(hist["ok"]).toBe(true)
    expect((hist["receipts"] as ReadonlyArray<unknown>).length).toBeGreaterThanOrEqual(1)

    const bkp = await handleWalletIdeInvoke("wallet:backup-status", {}, opts)
    expect(bkp["ok"]).toBe(true)
    expect(bkp["hasSeed"]).toBe(true)

    const exitRes = await handleWalletIdeInvoke("wallet:export-exit", {}, opts)
    expect(exitRes["ok"]).toBe(true)
    expect(String(exitRes["sha256Hex"])).toMatch(/^[0-9a-f]{64}$/)

    const p2mrGood = await handleWalletIdeInvoke(
      "wallet:verify-p2mr-sweep",
      {
        destAddress: "bc1zqypqxpq9qcrsszg2pvxq6rs0zqg3yyc5z5tpwxqergd3c8g7rusqxtka2c",
        balanceSat: 100_000,
        feeSat: 1000,
        maxFeeBps: 500
      },
      opts
    )
    expect(p2mrGood["admitted"]).toBe(true)

    const p2mrBad = await handleWalletIdeInvoke(
      "wallet:verify-p2mr-sweep",
      {
        destAddress: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
        balanceSat: 100_000,
        feeSat: 1000,
        maxFeeBps: 500
      },
      opts
    )
    expect(p2mrBad["admitted"]).toBe(false)
  })
})
