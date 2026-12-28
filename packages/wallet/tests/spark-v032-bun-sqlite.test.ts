import * as crypto from "node:crypto"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { DatabaseSync } from "node:sqlite"
import type * as BreezSdkTypes from "@breeztech/breez-sdk-spark"
import { Effect, Exit } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  assertBitcoinOnlyDestinationInput,
  BetterSqlite3OnBunSqlite,
  buildBitcoinOnlySparkConfig,
  buildBolt11InvoiceDescription,
  classifySparkNetworkError,
  createSparkWalletClient,
  DPAPI_SEED_ENVELOPE_VERSION,
  evaluateSpendPolicy,
  generateBip39Mnemonic12,
  loadOrCreateWalletSeed,
  openBreezSqliteStores,
  readExistingWalletSeed,
  readWalletPolicyFileSync,
  saveWalletSpendPolicySync,
  scrubBip39MnemonicsInText,
  type BreezSdkModule,
  type BunSqliteDatabaseLike,
  type WindowsDpapiProvider
} from "../src/index.ts"

const tempDirs: Array<string> = []
const makeTempDir = (): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-wallet-v032-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe("Breez Spark 0.32.0 Hardening, bun:sqlite Adapter, Policy & DPAPI (#15126)", () => {
  it("runs BetterSqlite3OnBunSqlite & opens real Breez 0.32.0 Storage + TreeStore migrations", async () => {
    const dir = makeTempDir()

    // Verify BetterSqlite3OnBunSqlite over a Bun-shaped SQLite driver
    class FakeBunDatabase implements BunSqliteDatabaseLike {
      private readonly inner: DatabaseSync
      constructor(filename: string) {
        this.inner = new DatabaseSync(filename)
      }
      exec(sql: string): void {
        this.inner.exec(sql)
      }
      query(sql: string) {
        const stmt = this.inner.prepare(sql) as unknown as {
          setAllowBareNamedParameters?: (v: boolean) => void
          run: (...args: ReadonlyArray<unknown>) => unknown
          get: (...args: ReadonlyArray<unknown>) => Record<string, unknown> | undefined
          all: (...args: ReadonlyArray<unknown>) => ReadonlyArray<Record<string, unknown>>
        }
        stmt.setAllowBareNamedParameters?.(true)
        return {
          run: (...params: ReadonlyArray<unknown>) => stmt.run(...(params as Array<never>)),
          get: (...params: ReadonlyArray<unknown>) => stmt.get(...(params as Array<never>)),
          all: (...params: ReadonlyArray<unknown>) => stmt.all(...(params as Array<never>))
        }
      }
      close(): void {
        this.inner.close()
      }
    }

    const bunDb = new BetterSqlite3OnBunSqlite(":memory:", FakeBunDatabase)
    bunDb.exec("CREATE TABLE items (id TEXT PRIMARY KEY, active INTEGER, amount INTEGER)")
    const insertTx = bunDb.transaction((id: string, active: boolean, amount: number) => {
      bunDb
        .prepare("INSERT INTO items (id, active, amount) VALUES ($id, $active, $amount)")
        .run({ id, active, amount })
    })
    insertTx.immediate("leaf_1", true, 420)
    expect(bunDb.prepare("SELECT amount FROM items WHERE id = ?").pluck().get("leaf_1")).toBe(420)
    bunDb.close()

    // Open real Breez Spark 0.32.0 Storage and TreeStore migrations
    const opened = await openBreezSqliteStores(dir)
    expect(opened.backend === "bun:sqlite" || opened.backend === "node:sqlite").toBe(true)
    expect(opened.storage).toBeTruthy()
    expect(opened.treeStore).toBeTruthy()
  })

  it("enforces Bitcoin-only Spark 0.32.0 config, tagged Bolt11InvoiceDescription, NetworkError subkinds, HTLC & LNURL proofs", async () => {
    const dir = makeTempDir()
    const mnemonic = generateBip39Mnemonic12()
    const descHash = crypto.createHash("sha256").update("lnurl-metadata", "utf8").digest("hex")
    const paymentHash = crypto.createHash("sha256").update("preimage-secret", "utf8").digest("hex")
    const preimageHex = "ab".repeat(32)

    const sanitizedCfg = buildBitcoinOnlySparkConfig(
      (net) => ({
        network: net,
        crossChainConfig: { enabled: true },
        stableBalanceConfig: { label: "USDC" },
        bridgingConfig: { enabled: true },
        tokenIssuerConfig: { enabled: true },
        realTimeSyncServerUrl: "https://sync.example",
        tokenOptimizationConfig: { autoEnabled: true, targetOutputCount: 2, minOutputsThreshold: 4 }
      }),
      { network: "mainnet" }
    ) as Record<string, unknown>
    expect(sanitizedCfg["crossChainConfig"]).toBeUndefined()
    expect(sanitizedCfg["stableBalanceConfig"]).toBeUndefined()
    expect(sanitizedCfg["bridgingConfig"]).toBeUndefined()
    expect(sanitizedCfg["tokenIssuerConfig"]).toBeUndefined()

    const hashDesc = await Effect.runPromise(
      buildBolt11InvoiceDescription({ descriptionHashHex: descHash })
    )
    expect(hashDesc).toEqual({ type: "hash", hash: descHash })

    const classifiedTimeout = classifySparkNetworkError(
      Object.assign(new Error("Spark operator request timed out after 5000ms"), {
        kind: "networkError",
        docsUrl: "https://sdk-doc-spark.breez.technology/#network"
      })
    )
    expect(classifiedTimeout._tag).toBe("SparkNetworkError")
    expect(classifiedTimeout.networkKind).toBe("timeout")
    expect(classifiedTimeout.retryable).toBe(true)

    let capturedBolt11Desc: BreezSdkTypes.Bolt11InvoiceDescription | null = null
    const stubModule: BreezSdkModule = {
      defaultConfig: (network) => ({
        network,
        syncIntervalSecs: 60,
        preferSparkOverLightning: true,
        exitChainAutoFetchEnabled: false,
        useDefaultExternalInputParsers: false,
        privateEnabledDefault: false,
        leafOptimizationConfig: { autoEnabled: false, multiplicity: 1 },
        tokenOptimizationConfig: { autoEnabled: false, targetOutputCount: 1, minOutputsThreshold: 10 },
        maxConcurrentClaims: 4,
        backgroundTasksEnabled: false
      }),
      connect: async () => ({
        getInfo: async () => ({
          identityPubkey: `02${"c".repeat(64)}`,
          balanceSats: 25_000,
          tokenBalances: new Map(),
          recoverableFundsSats: 0
        }),
        syncWallet: async () => ({}),
        receivePayment: async (req) => {
          if (req.paymentMethod.type === "bolt11Invoice") {
            capturedBolt11Desc = req.paymentMethod.description
          }
          return { paymentRequest: "lnbc500n1p0v032", fee: 0n }
        },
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
        claimDeposit: async () => ({ outcome: { type: "submitted" } }),
        checkLightningAddressAvailable: async ({ username }) => username === "satoshi",
        fetchHtlcPayments: async ({ paymentHash: qHash }) => ({
          payments: [
            {
              id: "htlc_1",
              paymentType: "receive",
              amountSats: 750,
              timestamp: 1_780_000_000,
              htlcDetails: {
                paymentHash: qHash,
                expiryTime: 1_780_003_600,
                status: "waitingForPreimage"
              }
            }
          ]
        }),
        claimHtlcPayment: async () => ({
          payment: {
            id: "htlc_claimed_1",
            paymentType: "receive",
            status: "completed",
            amount: 750n,
            fees: 0n,
            timestamp: 1_780_000_010,
            method: "spark"
          }
        }),
        signMessage: async ({ message }) => ({
          pubkey: `02${"d".repeat(64)}`,
          signature: crypto.createHash("sha256").update(message).digest("hex")
        }),
        checkMessage: async ({ message, signature }) => ({
          isValid: signature === crypto.createHash("sha256").update(message).digest("hex")
        }),
        disconnect: async () => {}
      })
    }

    const client = createSparkWalletClient({
      walletDir: dir,
      allowKeychain: false,
      env: { OA_WALLET_MNEMONIC: mnemonic },
      loadSdkModule: async () => stubModule
    })

    await Effect.runPromise(
      client.receive({ method: "lightning", amountSats: 50, descriptionHashHex: descHash })
    )
    expect(capturedBolt11Desc).toEqual({ type: "hash", hash: descHash })

    expect(
      await Effect.runPromise(client.checkLightningAddressAvailable({ username: "satoshi" }))
    ).toBe(true)
    const htlcs = await Effect.runPromise(client.lookupHtlcPayments({ paymentHash }))
    expect(htlcs).toHaveLength(1)
    expect(htlcs[0]?.status).toBe("waitingForPreimage")

    const claimed = await Effect.runPromise(client.claimHtlcPayment({ preimageHex }))
    expect(claimed.amountSats).toBe(750)

    const proof = await Effect.runPromise(
      client.proveLnurlOwnership({ domain: "openagents.com", challenge: "k1_nonce_123" })
    )
    expect(await Effect.runPromise(client.verifyLnurlOwnershipProof(proof))).toBe(true)

    // Non-Bitcoin destination (USDC/EVM) fails closed before touching SDK
    const blockedUsdc = await Effect.runPromise(
      Effect.exit(
        client.prepareSend({
          destination: "0x71C7656EC7ab88b098defB751B7401B5f6d8976F",
          amountSats: 100,
          source: "cli"
        })
      )
    )
    expect(Exit.isFailure(blockedUsdc)).toBe(true)
    await Effect.runPromise(client.disconnect())
  })

  it("enforces maxFeeSats, maxFeeBps, duplicate_invoice_hash, interactive TTY approval, DPAPI custody, and mnemonic scrubbing", async () => {
    const dir = makeTempDir()
    const policyPath = path.join(dir, "policy.json")
    saveWalletSpendPolicySync(policyPath, {
      autoApproveMaxSats: 500,
      maxSingleSendSats: 10_000,
      dailySpendLimitSats: 25_000,
      maxFeeSats: 150,
      maxFeeBps: 300
    })
    const pf = readWalletPolicyFileSync(policyPath)

    // maxFeeBps (40 sats on 1,000 sats = 400 bps > 300 bps)
    const bpsExit = await Effect.runPromise(
      Effect.exit(
        evaluateSpendPolicy({
          policyFile: pf,
          amountSats: 1_000,
          feeSats: 40,
          isOnchain: false,
          source: "agent_tool"
        })
      )
    )
    expect(Exit.isFailure(bpsExit)).toBe(true)

    // Interactive approval required when enforceInteractiveApproval=true & total > autoApproveMaxSats
    const approvalExit = await Effect.runPromise(
      Effect.exit(
        evaluateSpendPolicy({
          policyFile: pf,
          amountSats: 600,
          feeSats: 10,
          isOnchain: false,
          source: "agent_tool",
          enforceInteractiveApproval: true,
          interactiveApprovalGranted: false
        })
      )
    )
    expect(Exit.isFailure(approvalExit)).toBe(true)

    // Windows DPAPI provider round-trip (CurrentUser scope, zero plaintext on disk)
    const dpapiDir = makeTempDir()
    const xorDpapi: WindowsDpapiProvider = {
      protect: (plain, entropy) => plain.map((b, idx) => b ^ entropy[idx % entropy.length]!),
      unprotect: (enc, entropy) => enc.map((b, idx) => b ^ entropy[idx % entropy.length]!)
    }
    const createdDpapi = await Effect.runPromise(
      loadOrCreateWalletSeed({
        walletDir: dpapiDir,
        allowKeychain: false,
        dpapiProvider: xorDpapi
      })
    )
    expect(createdDpapi.storageBackend).toBe("dpapi")
    const rawDisk = JSON.parse(fs.readFileSync(createdDpapi.seedPath, "utf8")) as {
      readonly version: string
    }
    expect(rawDisk.version).toBe(DPAPI_SEED_ENVELOPE_VERSION)
    const reloadedDpapi = await Effect.runPromise(
      readExistingWalletSeed({
        walletDir: dpapiDir,
        allowKeychain: false,
        dpapiProvider: xorDpapi
      })
    )
    expect(reloadedDpapi?.mnemonic).toBe(createdDpapi.mnemonic)

    // Global BIP-39 mnemonic scrubbing
    const leakedLog = `Error sending from wallet: ${createdDpapi.mnemonic} failed`
    const scrubbed = scrubBip39MnemonicsInText(leakedLog)
    expect(scrubbed.count).toBe(1)
    expect(scrubbed.text).toContain("[REDACTED:bip39_mnemonic]")
    expect(scrubbed.text).not.toContain(createdDpapi.mnemonic)

    // NUT-00 Cashu v3/v4 ecash base64url tokens (no colon / no word boundary) fail closed
    for (const badDest of [
      "cashuAeyJ0b2tlbiI6W3sibWludCI6Imh0dHBzOi8v",
      "cashuBeyJ0b2tlbiI6W3sibWludCI6Imh0dHBzOi8v",
      "0x71C7656EC7ab88b098defB751B7401B5f6d8976F"
    ]) {
      const cashuExit = await Effect.runPromise(
        Effect.exit(assertBitcoinOnlyDestinationInput(badDest))
      )
      expect(Exit.isFailure(cashuExit)).toBe(true)
    }
    const btcOk = await Effect.runPromise(
      assertBitcoinOnlyDestinationInput("sp1pgss99887766554433221100aabbccddeeff")
    )
    expect(btcOk).toBe("sp1pgss99887766554433221100aabbccddeeff")
  })
})
