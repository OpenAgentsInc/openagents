import { execFile } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import {
  makeFakeSparkDriver,
  makeFileWalletLedgerLayer,
  makeWalletServiceLayer,
  SeedCustody,
  WALLET_RPC_SCHEMA_VERSION,
  WalletPolicyWasmLive
} from "@openagentsinc/wallet"
import { DesktopLocalKeyManager } from "../localEncryptionKeyManager.ts"
import { makeDesktopWalletCustodyLayer } from "./desktopWalletCustody.ts"
import {
  makeDesktopWalletRpcServerLayer,
  DesktopWalletRpcServerService,
  startDesktopWalletRpcServer
} from "./desktopWalletRpcServer.ts"

const execFileAsync = promisify(execFile)
const HERE = path.dirname(fileURLToPath(import.meta.url))
const OPENAGENTS_CLI_BIN = path.resolve(HERE, "../../../../../apps/cli/build/openagents")

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"

describe("Phase 3: Electron Desktop Wallet Custody & Loopback /v1/wallet/* RPC (#14553)", () => {
  it("wraps BIP-39 wallet seeds via DesktopLocalKeyManager HKDF subkey (read/add-only)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-wallet-custody-"))
    const keyManager = new DesktopLocalKeyManager({
      testKey: crypto.randomBytes(32),
      homeDir: tmpDir
    })
    try {
      const custodyLayer = makeDesktopWalletCustodyLayer({
        keyManager,
        filePath: path.join(tmpDir, "wallet-seed.enc")
      })

      const prog = Effect.gen(function* () {
        const custody = yield* SeedCustody
        const firstWrite = yield* custody.storeMnemonicIfMissing(TEST_MNEMONIC)
        const secondWrite = yield* custody.storeMnemonicIfMissing(
          "zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong"
        )
        const loaded = yield* custody.loadMnemonic()
        return { firstWrite, secondWrite, loaded }
      })

      const res = await Effect.runPromise(prog.pipe(Effect.provide(custodyLayer)))
      expect(res.firstWrite).toBe(true)
      expect(res.secondWrite).toBe(false)
      expect(res.loaded).toBe(TEST_MNEMONIC)
    } finally {
      keyManager.dispose()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("serves authenticated loopback /v1/wallet/{status,receive,quote,pay} with non-bypassable approval & JSONL receipts", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-wallet-rpc-"))
    const controlFilePath = path.join(tmpDir, "foreman-control.json")
    const ledgerDir = path.join(tmpDir, "wallet-ledger")
    const fake = makeFakeSparkDriver({
      network: "bitcoin",
      initialBalanceSats: 25_000,
      feeSats: 5
    })
    const walletLayer = makeWalletServiceLayer({ defaultDailyLimitSats: 20_000 }).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          WalletPolicyWasmLive,
          fake.layer,
          makeFileWalletLedgerLayer({ dir: ledgerDir })
        )
      )
    )

    let nextApproval = false
    const handle = await startDesktopWalletRpcServer({
      walletLayer,
      controlFilePath,
      dailyLimitSats: 20_000,
      defaultFeeCapSats: 500,
      requestUserApproval: async () => nextApproval
    })

    try {
      // Control descriptor matches apps/cli/wallet.coax expectations
      const descriptor = JSON.parse(fs.readFileSync(controlFilePath, "utf8")) as {
        url: string
        token: string
      }
      expect(descriptor.url).toBe(handle.url)
      expect(descriptor.token).toBe(handle.token)

      const authHeaders = {
        Authorization: `Bearer ${handle.token}`,
        "Content-Type": "application/json"
      }

      // 1. Unauthorized call rejected with 401
      const unauth = await fetch(`${handle.url}/v1/wallet/status`)
      expect(unauth.status).toBe(401)

      // 2. GET /v1/wallet/status
      const stRes = await fetch(`${handle.url}/v1/wallet/status`, { headers: authHeaders })
      expect(stRes.status).toBe(200)
      const stBody = (await stRes.json()) as Record<string, unknown>
      expect(stBody["schema_version"]).toBe(WALLET_RPC_SCHEMA_VERSION)
      expect(stBody["ok"]).toBe(true)
      expect(stBody["status"]).toBe("ready")
      expect(stBody["balance_sats"]).toBe(25_000)

      // 3. POST /v1/wallet/receive
      const recvRes = await fetch(`${handle.url}/v1/wallet/receive`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ kind: "spark", description: "test" })
      })
      expect(recvRes.status).toBe(200)
      const recvBody = (await recvRes.json()) as Record<string, unknown>
      expect(String(recvBody["payment_request"])).toMatch(/^spark1/)

      // 4. POST /v1/wallet/quote
      const dest = "spark1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk"
      const quoteRes = await fetch(`${handle.url}/v1/wallet/quote`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ destination: dest, amount_sats: 300 })
      })
      expect(quoteRes.status).toBe(200)
      const quoteBody = (await quoteRes.json()) as Record<string, unknown>
      expect(quoteBody["status"]).toBe("quoted")
      expect(quoteBody["amount_sats"]).toBe(300)
      expect(quoteBody["fee_sats"]).toBe(5)

      // 5. POST /v1/wallet/pay with user denial -> 403 refused_by_user + mandatory JSONL receipt
      nextApproval = false
      const deniedRes = await fetch(`${handle.url}/v1/wallet/pay`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          destination: dest,
          amount_sats: 300,
          reason: "agent-test-denied"
        })
      })
      expect(deniedRes.status).toBe(403)
      const deniedBody = (await deniedRes.json()) as Record<string, unknown>
      expect(deniedBody["status"]).toBe("refused_by_user")
      expect(fake.controller.currentBalanceSats()).toBe(25_000)

      // 6. POST /v1/wallet/pay with interactive approval -> 200 sent + balance debited + receipt persisted
      nextApproval = true
      const paidRes = await fetch(`${handle.url}/v1/wallet/pay`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          destination: dest,
          amount_sats: 300,
          reason: "agent-test-approved",
          idempotency_key: "desktop-rpc-pay-1"
        })
      })
      expect(paidRes.status).toBe(200)
      const paidBody = (await paidRes.json()) as Record<string, unknown>
      expect(paidBody["ok"]).toBe(true)
      expect(paidBody["status"]).toBe("sent")
      expect(fake.controller.currentBalanceSats()).toBe(25_000 - 305)

      // Verify both refusal and settled receipts landed in receipts.jsonl
      const lines = fs
        .readFileSync(path.join(ledgerDir, "receipts.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as Record<string, unknown>)
      expect(lines).toHaveLength(2)
      expect(lines[0]?.["outcome"]).toBe("refused_by_user")
      expect(lines[1]?.["outcome"]).toBe("sent")

      // 7. Real compiled Coax `openagents wallet` CLI interop over CODER_FOREMAN_CONTROL_FILE
      if (fs.existsSync(OPENAGENTS_CLI_BIN)) {
        const cliEnv = { ...process.env, CODER_FOREMAN_CONTROL_FILE: controlFilePath }
        const cliStatus = await execFileAsync(OPENAGENTS_CLI_BIN, ["wallet", "status"], {
          env: cliEnv,
          timeout: 15_000
        })
        const cliStatusJson = JSON.parse(cliStatus.stdout) as Record<string, unknown>
        expect(cliStatusJson["schema_version"]).toBe(WALLET_RPC_SCHEMA_VERSION)
        expect(cliStatusJson["ok"]).toBe(true)
        expect(cliStatusJson["balance_sats"]).toBe(25_000 - 305)

        const cliRecv = await execFileAsync(
          OPENAGENTS_CLI_BIN,
          ["wallet", "receive", "--spark", "--note", "cli-e2e"],
          { env: cliEnv, timeout: 15_000 }
        )
        const cliRecvJson = JSON.parse(cliRecv.stdout) as Record<string, unknown>
        expect(String(cliRecvJson["payment_request"])).toMatch(/^spark1/)

        nextApproval = true
        const cliPay = await execFileAsync(
          OPENAGENTS_CLI_BIN,
          ["wallet", "pay", dest, "--amount", "100", "--reason", "cli-live-e2e"],
          { env: cliEnv, timeout: 15_000 }
        )
        const cliPayJson = JSON.parse(cliPay.stdout) as Record<string, unknown>
        expect(cliPayJson["ok"]).toBe(true)
        expect(cliPayJson["status"]).toBe("sent")
        expect(fake.controller.currentBalanceSats()).toBe(25_000 - 305 - 105)
      }
    } finally {
      await handle.close()
      expect(fs.existsSync(controlFilePath)).toBe(false)
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("manages server lifecycle cleanly via DesktopWalletRpcServerService Effect Layer", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-desktop-wallet-layer-"))
    const controlFilePath = path.join(tmpDir, "foreman-control.json")
    const fake = makeFakeSparkDriver({ network: "bitcoin", initialBalanceSats: 1000 })
    const walletLayer = makeWalletServiceLayer().pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          WalletPolicyWasmLive,
          fake.layer,
          makeFileWalletLedgerLayer({ dir: path.join(tmpDir, "ledger") })
        )
      )
    )
    const rpcLayer = makeDesktopWalletRpcServerLayer({ walletLayer, controlFilePath })

    try {
      const url = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* DesktopWalletRpcServerService
            expect(fs.existsSync(handle.controlFilePath)).toBe(true)
            return handle.url
          }).pipe(Effect.provide(rpcLayer))
        )
      )
      expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
      // AcquireRelease finalizer closed server & cleaned control file
      expect(fs.existsSync(controlFilePath)).toBe(false)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
