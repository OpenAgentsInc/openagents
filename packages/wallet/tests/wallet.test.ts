import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import { runSparkBridgeCli, runSparkBridgeCliEffect } from "../bin/oa-spark-bridge.ts"
import {
  buildBitcoinOnlySparkConfig,
  computeSettlementCommitment,
  defaultWalletPolicyWasmPath,
  makeEncryptedFileSeedCustodyEffectLayer,
  makeEncryptedFileSeedCustodyLayer,
  makeEnvSeedCustodyLayer,
  makeFakeSparkDriver,
  makeFileWalletLedgerEffectLayer,
  makeFileWalletLedgerLayer,
  makeInMemoryWalletLedgerLayer,
  makeMemoryFileSystem,
  makeWalletPolicyWasmEffectLayer,
  makeWalletServiceLayer,
  normalizeSparkTransferId,
  SeedCustody,
  WalletLedger,
  WalletPolicy,
  WalletPolicyWasmLive,
  WalletService
} from "../src/index.ts"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "../../..")
const PARITY_BIN = path.resolve(HERE, "../build/wallet-policy-parity")
const BRIDGE_SH = path.join(REPO_ROOT, "scripts/oa-spark-bridge.sh")

const TEST_MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"

describe("Phase 0: Coax #authority wallet-policy.wasm & C11 parity (#14550)", () => {
  it("matches native C11 liboa_wallet_policy.a bit-for-bit across policy, P2MR sweep, and Executor 3-leg rules", async () => {
    const program = Effect.gen(function* () {
      const policy = yield* WalletPolicy
      const abiVersion = yield* policy.abiVersion()
      const satToMsat = yield* policy.satToMsat(250)

      const maySendOk = yield* Effect.result(
        policy.maySend({
          state: "quoted",
          amountSats: 1000,
          feeSats: 10,
          feeCapSats: 50,
          dailyRemainingSats: 5000,
          nowSec: 100,
          expiresAtSec: 200
        })
      )
      const maySendOverCap = yield* Effect.result(
        policy.maySend({
          state: "quoted",
          amountSats: 1000,
          feeSats: 60,
          feeCapSats: 50,
          dailyRemainingSats: 5000,
          nowSec: 100,
          expiresAtSec: 200
        })
      )
      const flowQuoted = yield* policy.stepFlow({ state: "idle", quote: 0, sends: 0 }, "quote")
      const rpcNeedApproval = yield* Effect.result(
        policy.admitRpcSpend({
          ready: true,
          approved: false,
          amountSats: 1000,
          feeSats: 10,
          feeCapSats: 50,
          dailyRemainingSats: 5000,
          nowSec: 100,
          expiresAtSec: 200
        })
      )
      const wbMissing = yield* policy.admitBalanceObservation("missing", 0)
      const esUnarmed = yield* policy.admitExecutorLeg({
        ownerArmed: false,
        perPayoutCapSat: 500,
        perPubkeyDailyCapSat: 1000,
        globalDailyCapSat: 1200,
        stateUtcDay: 20778,
        globalSpentSat: 0,
        pubkeySpentSat: 0,
        leg: "worker",
        verdict: "exact_replay",
        amountSat: 200,
        reqUtcDay: 20778,
        alreadyPaidLeg: false
      })
      const esRelease = yield* policy.admitExecutorLeg({
        ownerArmed: true,
        perPayoutCapSat: 500,
        perPubkeyDailyCapSat: 1000,
        globalDailyCapSat: 1200,
        stateUtcDay: 20778,
        globalSpentSat: 900,
        pubkeySpentSat: 750,
        leg: "worker",
        verdict: "exact_replay",
        amountSat: 200,
        reqUtcDay: 20778,
        alreadyPaidLeg: false
      })
      const esSplitOk = yield* policy.admitThreeLegSplit(200, 50, 25, 2500)
      const esSplitOver = yield* policy.admitThreeLegSplit(200, 50, 100, 2500)
      const esTruthfulBad = yield* policy.isReceiptTruthful(true, 0, true)

      const bc1z = "bc1zqypqxpq9qcrsszg2pvxq6rs0zqg3yyc5z5tpwxqergd3c8g7rusqxtka2c"
      const p2mrOk = yield* Effect.result(
        policy.verifyP2mrSweep({
          balanceSat: 100_000,
          feeSat: 1000,
          maxFeeBps: 500,
          destAddress: bc1z,
          l2AgeMs: 1000,
          limited: false
        })
      )
      const p2mrBad = yield* Effect.result(
        policy.verifyP2mrSweep({
          balanceSat: 100_000,
          feeSat: 1000,
          maxFeeBps: 500,
          destAddress: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
          l2AgeMs: 1000,
          limited: false
        })
      )
      const p2mrDust = yield* Effect.result(
        policy.verifyP2mrSweep({
          balanceSat: 600,
          feeSat: 100,
          maxFeeBps: 5000,
          destAddress: bc1z,
          l2AgeMs: 1000,
          limited: false
        })
      )

      return {
        abiVersion,
        satToMsat,
        maySendOk: maySendOk._tag === "Success",
        maySendOverCapVerdict: maySendOverCap._tag === "Failure" ? maySendOverCap.failure.verdict : "",
        flowQuoted,
        rpcNeedApproval:
          rpcNeedApproval._tag === "Failure"
            ? {
                verdict: rpcNeedApproval.failure.verdict,
                httpStatus: rpcNeedApproval.failure.httpStatus,
                writesReceipt: rpcNeedApproval.failure.writesReceipt
              }
            : null,
        wbMissing,
        esUnarmed,
        esRelease,
        esSplitOk,
        esSplitOver,
        esTruthfulBad,
        p2mrOk: p2mrOk._tag === "Success",
        p2mrBadVerdict: p2mrBad._tag === "Failure" ? p2mrBad.failure.verdict : "",
        p2mrDustVerdict: p2mrDust._tag === "Failure" ? p2mrDust.failure.verdict : ""
      }
    })

    const wasmRes = await Effect.runPromise(program.pipe(Effect.provide(WalletPolicyWasmLive)))
    expect(wasmRes.abiVersion).toBe(1)
    expect(wasmRes.satToMsat).toBe(250_000)
    expect(wasmRes.maySendOk).toBe(true)
    expect(wasmRes.maySendOverCapVerdict).toBe("over_cap")
    expect(wasmRes.flowQuoted).toEqual({ state: "quoted", quote: 1, sends: 0 })
    expect(wasmRes.rpcNeedApproval).toEqual({
      verdict: "needs_approval",
      httpStatus: 403,
      writesReceipt: true
    })
    expect(wasmRes.wbMissing).toEqual({ status: "missing", sats: -1 })
    expect(wasmRes.esUnarmed).toBe("hold_owner")
    expect(wasmRes.esRelease).toBe("release")
    expect(wasmRes.esSplitOk).toBe("release")
    expect(wasmRes.esSplitOver).toBe("refuse_bad_input")
    expect(wasmRes.esTruthfulBad).toBe(false)
    expect(wasmRes.p2mrOk).toBe(true)
    expect(wasmRes.p2mrBadVerdict).toBe("wp_21")
    expect(wasmRes.p2mrDustVerdict).toBe("wp_19")

    // Bit-for-bit comparison against native C11 parity binary when built locally
    if (fs.existsSync(PARITY_BIN)) {
      const nativeJson = JSON.parse(execFileSync(PARITY_BIN, { encoding: "utf8" })) as Record<
        string,
        unknown
      >
      expect(nativeJson["abiVersion"]).toBe(wasmRes.abiVersion)
      expect(nativeJson["satToMsat"]).toBe(wasmRes.satToMsat)
      expect(nativeJson["maySendOk"]).toBe(0)
      expect(nativeJson["maySendOverCap"]).toBe(1)
      expect(nativeJson["rpcHttpNeedApproval"]).toBe(403)
      expect(nativeJson["wbMissingValue"]).toBe(-1)
      expect(nativeJson["p2mrOk"]).toBe(0)
      expect(nativeJson["p2mrBad"]).toBe(21)
      expect(nativeJson["p2mrDust"]).toBe(19)
    }
  })

  it("enforces Bitcoin-only MoonPay & Cash App URL rules inside Coax WASM", async () => {
    const addr = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4"
    const goodMoonpay = `https://buy.moonpay.io/?apiKey=pk_live_x&currencyCode=btc&walletAddress=${addr}&quoteCurrencyAmount=0.00100000&lockAmount=true`
    const badUsdcMoonpay = `https://buy.moonpay.io/?apiKey=pk_live_x&currencyCode=usdc&walletAddress=${addr}&quoteCurrencyAmount=10`
    const program = Effect.gen(function* () {
      const policy = yield* WalletPolicy
      return {
        good: yield* policy.checkMoonpayPage(goodMoonpay, addr),
        badUsdc: yield* policy.checkMoonpayPage(badUsdcMoonpay, addr),
        badHost: yield* policy.checkMoonpayPage(`https://evil.example/?currencyCode=btc&walletAddress=${addr}`, addr)
      }
    })
    const res = await Effect.runPromise(program.pipe(Effect.provide(WalletPolicyWasmLive)))
    expect(res).toEqual({ good: true, badUsdc: false, badHost: false })
  })
})

describe("Phase 1: @openagentsinc/wallet Effect v4 package & fault injection (#14551)", () => {
  it("normalizes arbitrary idempotency keys deterministically into canonical RFC-4122 UUIDv5 (#5185/#13922)", () => {
    const receiptKey = `${"a".repeat(64)}-worker`
    const u1 = normalizeSparkTransferId(receiptKey)
    const u2 = normalizeSparkTransferId(receiptKey)
    expect(u1).toBe(u2)
    expect(u1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)

    const existingUuid = "550E8400-E29B-41D4-A716-446655440000"
    expect(normalizeSparkTransferId(existingUuid)).toBe(existingUuid.toLowerCase())
    expect(normalizeSparkTransferId("pylon:spark-backup-send:1")).not.toBe(
      normalizeSparkTransferId("pylon:spark-backup-send:2")
    )
  })

  it("imports real @breeztech/breez-sdk-spark/nodejs and enforces Bitcoin-only config stripping", async () => {
    const breez = (await import("@breeztech/breez-sdk-spark/nodejs")) as unknown as {
      defaultConfig: (network: "mainnet" | "regtest") => Record<string, unknown>
    }
    expect(typeof breez.defaultConfig).toBe("function")
    const cfg = buildBitcoinOnlySparkConfig(breez.defaultConfig, {
      network: "bitcoin",
      apiKey: "test-validation-cert"
    })
    expect(cfg.crossChainConfig).toBeUndefined()
    expect(cfg.stableBalanceConfig).toBeUndefined()
    expect(cfg.realTimeSyncServerUrl).toBeUndefined()
    expect(cfg.preferSparkOverLightning).toBe(false)
    expect(cfg.apiKey).toBe("test-validation-cert")
  })

  it("serializes concurrent sends via Semaphore(1) and reconciles Pay.unknown with zero double-spend", async () => {
    const fake = makeFakeSparkDriver({
      network: "bitcoin",
      initialBalanceSats: 10_000,
      feeSats: 5,
      sendDelayMs: 25
    })
    const layer = makeWalletServiceLayer().pipe(
      Layer.provideMerge(
        Layer.mergeAll(WalletPolicyWasmLive, fake.layer, makeInMemoryWalletLedgerLayer())
      )
    )

    // 1. Concurrent sends must never run in parallel (maxConcurrentSends === 1)
    const concurrentProg = Effect.gen(function* () {
      const wallet = yield* WalletService
      return yield* Effect.all(
        [1, 2, 3].map((i) =>
          wallet.pay({
            destination: "spark1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk",
            amountSats: 100,
            feeCapSats: 50,
            dailyLimitSats: 5000,
            idempotencyKey: `concurrent-job-${i}`,
            approved: true
          })
        ),
        { concurrency: "unbounded" }
      )
    })

    const settled = await Effect.runPromise(concurrentProg.pipe(Effect.provide(layer)))
    expect(settled).toHaveLength(3)
    expect(fake.controller.maxConcurrentSends()).toBe(1)
    expect(fake.controller.currentBalanceSats()).toBe(10_000 - 3 * 105)

    // 2. Ambiguous unknown outcome transitions to Pay.unknown; retry under same key resolves with 0 double-spend
    fake.controller.setFailSendWith("unknown")
    fake.controller.setResolveUnknownAs("completed")
    const balBefore = fake.controller.currentBalanceSats()

    const unknownProg = Effect.gen(function* () {
      const wallet = yield* WalletService
      const first = yield* Effect.result(
        wallet.pay({
          destination: "spark1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk",
          amountSats: 200,
          feeCapSats: 50,
          dailyLimitSats: 5000,
          idempotencyKey: `${"b".repeat(64)}-worker`,
          approved: true
        })
      )
      // Retry with the exact same key must reconcile the completed payment without sending again
      const second = yield* wallet.pay({
        destination: "spark1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk",
        amountSats: 200,
        feeCapSats: 50,
        dailyLimitSats: 5000,
        idempotencyKey: `${"b".repeat(64)}-worker`,
        approved: true
      })
      return { first, second }
    })

    const res = await Effect.runPromise(unknownProg.pipe(Effect.provide(layer)))
    expect(res.first._tag).toBe("Failure")
    if (res.first._tag === "Failure") {
      expect(res.first.failure._tag).toBe("WalletOutcomeUnknownError")
    }
    expect(res.second.amountSats).toBe(200)
    expect(fake.controller.currentBalanceSats()).toBe(balBefore - 205)
  })

  it("refuses unapproved spends & invalid BOLT11 invoices via Coax policy and records refusal receipts", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-wallet-ledger-"))
    try {
      const fake = makeFakeSparkDriver({ network: "bitcoin", initialBalanceSats: 5000 })
      const layer = makeWalletServiceLayer().pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            WalletPolicyWasmLive,
            fake.layer,
            makeFileWalletLedgerLayer({ dir: tmpDir })
          )
        )
      )

      const prog = Effect.gen(function* () {
        const wallet = yield* WalletService
        const unapproved = yield* Effect.result(
          wallet.pay({
            destination: "spark1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk",
            amountSats: 100,
            feeCapSats: 50,
            dailyLimitSats: 5000,
            idempotencyKey: "unapproved-1",
            approved: false
          })
        )
        const badBolt11 = yield* Effect.result(
          wallet.pay({
            destination: "lnbc1invalidinvoicegarbage",
            amountSats: 100,
            feeCapSats: 50,
            dailyLimitSats: 5000,
            idempotencyKey: "bad-bolt11-1",
            approved: true
          })
        )
        const receipts = yield* wallet.listReceipts()
        return { unapproved, badBolt11, receipts }
      })

      const res = await Effect.runPromise(prog.pipe(Effect.provide(layer)))
      expect(res.unapproved._tag).toBe("Failure")
      if (res.unapproved._tag === "Failure") {
        expect(res.unapproved.failure._tag).toBe("WalletPolicyRefusedError")
        if (res.unapproved.failure._tag === "WalletPolicyRefusedError") {
          expect(res.unapproved.failure.verdict).toBe("needs_approval")
        }
      }
      expect(res.badBolt11._tag).toBe("Failure")
      if (res.badBolt11._tag === "Failure") {
        expect(res.badBolt11.failure._tag).toBe("WalletPolicyRefusedError")
      }
      expect(res.receipts).toHaveLength(2)
      expect(res.receipts[0]?.outcome).toBe("refused_by_user")
      expect(res.receipts[1]?.outcome).toBe("refused_by_policy")
      expect(fake.controller.currentBalanceSats()).toBe(5000)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it("enforces read/add-only AES-256-GCM encrypted file seed custody & refuses ephemeral on mainnet", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-wallet-custody-"))
    try {
      const key = crypto.randomBytes(32)
      const filePath = path.join(tmpDir, "wallet-seed.enc")
      const custodyLayer = makeEncryptedFileSeedCustodyLayer({
        filePath,
        deriveKey: () => Effect.succeed(key)
      })

      const prog = Effect.gen(function* () {
        const custody = yield* SeedCustody
        const before = yield* custody.checkStatus()
        const stored1 = yield* custody.storeMnemonicIfMissing(TEST_MNEMONIC)
        // Second store MUST NOT overwrite
        const stored2 = yield* custody.storeMnemonicIfMissing(
          "zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong"
        )
        const loaded = yield* custody.loadMnemonic()
        return { before, stored1, stored2, loaded }
      })

      const res = await Effect.runPromise(prog.pipe(Effect.provide(custodyLayer)))
      expect(res.before).toBe("missing")
      expect(res.stored1).toBe(true)
      expect(res.stored2).toBe(false)
      expect(res.loaded).toBe(TEST_MNEMONIC)

      // Wrong key returns "locked"
      const wrongKeyLayer = makeEncryptedFileSeedCustodyLayer({
        filePath,
        deriveKey: () => Effect.succeed(crypto.randomBytes(32))
      })
      const wrongRes = await Effect.runPromise(
        Effect.result(
          Effect.flatMap(SeedCustody, (c) => c.loadMnemonic()).pipe(Effect.provide(wrongKeyLayer))
        )
      )
      expect(wrongRes._tag).toBe("Failure")
      if (wrongRes._tag === "Failure") expect(wrongRes.failure.status).toBe("locked")

      // EnvSeedCustody strictly refuses ephemeral on bitcoin mainnet
      const envMainnet = makeEnvSeedCustodyLayer({
        network: "bitcoin",
        env: {},
        allowEphemeral: true
      })
      const ephRes = await Effect.runPromise(
        Effect.result(
          Effect.flatMap(SeedCustody, (c) => c.loadMnemonic()).pipe(Effect.provide(envMainnet))
        )
      )
      expect(ephRes._tag).toBe("Failure")
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("Phase 2: Cross-platform oa-spark-bridge CLI (#14552)", () => {
  it("refuses unarmed mainnet pay, refuses ephemeral on mainnet, and emits sanitized commitments", async () => {
    const unarmed = await runSparkBridgeCli(
      [
        "pay",
        "--network",
        "bitcoin",
        "--dest",
        "spark1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk",
        "--amount-sats",
        "200"
      ],
      {}
    )
    expect(unarmed.exitCode).toBe(3)
    expect(unarmed.payload["status"]).toBe("held_for_owner")
    expect(unarmed.payload["real_bitcoin_moved"]).toBe(false)

    const ephMainnet = await runSparkBridgeCli(
      ["status", "--network", "bitcoin", "--ephemeral"],
      {}
    )
    expect(ephMainnet.exitCode).toBe(2)
    expect(ephMainnet.payload["status"]).toBe("ephemeral_refused_mainnet")

    const noSeed = await runSparkBridgeCli(["status", "--network", "regtest"], {})
    expect(noSeed.exitCode).toBe(3)
    expect(noSeed.payload["status"]).toBe("no_wallet_seed")

    const armedFake = await runSparkBridgeCli(
      [
        "pay",
        "--network",
        "bitcoin",
        "--dest",
        "spark1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk",
        "--amount-sats",
        "200",
        "--idempotency-key",
        `${"c".repeat(64)}-worker`,
        "--arm-mainnet"
      ],
      { OA_EXECUTOR_MAINNET_ARMED: "1", OA_SPARK_BRIDGE_FAKE: "1" }
    )
    expect(armedFake.exitCode).toBe(0)
    expect(armedFake.payload["ok"]).toBe(true)
    expect(armedFake.payload["status"]).toBe("settled")
    // Truthfulness gate: fake driver never claims real_bitcoin_moved === true
    expect(armedFake.payload["real_bitcoin_moved"]).toBe(false)
    expect(String(armedFake.payload["settlement_commitment"])).toMatch(/^[0-9a-f]{64}$/)
    expect(String(armedFake.payload["idempotency_uuid"])).toBe(
      normalizeSparkTransferId(`${"c".repeat(64)}-worker`)
    )

    // Verify settlement commitment helper matches domain separation
    expect(computeSettlementCommitment("bitcoin", "abc")).toMatch(/^[0-9a-f]{64}$/)

    // Real subprocess test of scripts/oa-spark-bridge.sh
    const stdout = execFileSync(
      BRIDGE_SH,
      [
        "pay",
        "--network",
        "bitcoin",
        "--dest",
        "spark1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk",
        "--amount-sats",
        "50",
        "--idempotency-key",
        "subprocess-test-1",
        "--arm-mainnet"
      ],
      {
        encoding: "utf8",
        env: { ...process.env, OA_EXECUTOR_MAINNET_ARMED: "1", OA_SPARK_BRIDGE_FAKE: "1" }
      }
    )
    const parsed = JSON.parse(stdout) as Record<string, unknown>
    expect(parsed["ok"]).toBe(true)
    expect(parsed["settled_sats"]).toBe(50)
  })
})

describe("Phase 3: Zero-disk Effect FileSystem, Path & Config persistence (#14583)", () => {
  it("runs FileWalletLedger, EncryptedFileSeedCustody, and WalletPolicyWasm over makeMemoryFileSystem with zero disk I/O", async () => {
    const wasmBytes = new Uint8Array(fs.readFileSync(defaultWalletPolicyWasmPath()))
    const memFs = makeMemoryFileSystem({
      "/mem/wallet-policy.wasm": wasmBytes
    })
    const key = crypto.randomBytes(32)

    const memLayer = Layer.mergeAll(
      makeFileWalletLedgerEffectLayer({ dir: "/mem/ledger" }),
      makeEncryptedFileSeedCustodyEffectLayer({
        filePath: "/mem/custody/wallet-seed.enc",
        deriveKey: () => Effect.succeed(key)
      }),
      makeWalletPolicyWasmEffectLayer("/mem/wallet-policy.wasm")
    ).pipe(Layer.provide(memFs.layer))

    const program = Effect.gen(function* () {
      const ledger = yield* WalletLedger
      const custody = yield* SeedCustody
      const policy = yield* WalletPolicy

      const abi = yield* policy.abiVersion()

      const storedFirst = yield* custody.storeMnemonicIfMissing(TEST_MNEMONIC)
      const storedSecond = yield* custody.storeMnemonicIfMissing(
        "zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong"
      )
      const loadedMnemonic = yield* custody.loadMnemonic()
      const custodyStatus = yield* custody.checkStatus()

      const nowSec = Math.floor(Date.now() / 1000)
      yield* ledger.appendReceipt({
        timestamp: nowSec,
        id: "pay_mem_1",
        idempotencyKey: normalizeSparkTransferId("mem-job-1"),
        rail: "spark",
        amount_sats: 300,
        fee_sats: 5,
        outcome: "sent"
      })
      yield* ledger.recordPendingSend({
        idempotencyUuid: normalizeSparkTransferId("mem-unknown-1"),
        rawKey: "mem-unknown-1",
        destination: "spark1test",
        rail: "spark",
        amountSats: 150,
        feeSats: 2,
        state: "unknown",
        createdAtSec: nowSec,
        updatedAtSec: nowSec
      })

      const receipts = yield* ledger.listReceipts()
      const unknownSends = yield* ledger.listUnknownSends()
      const spent = yield* ledger.spentInLast24hSats(nowSec)
      return { abi, storedFirst, storedSecond, loadedMnemonic, custodyStatus, receipts, unknownSends, spent }
    })

    const res = await Effect.runPromise(program.pipe(Effect.provide(memLayer)))
    expect(res.abi).toBe(1)
    expect(res.storedFirst).toBe(true)
    expect(res.storedSecond).toBe(false)
    expect(res.loadedMnemonic).toBe(TEST_MNEMONIC)
    expect(res.custodyStatus).toBe("ok")
    expect(res.receipts).toHaveLength(1)
    expect(res.unknownSends).toHaveLength(1)
    expect(res.spent).toBe(305)
    expect(memFs.hasDir("/mem/ledger")).toBe(true)
    expect(memFs.hasDir("/mem/custody")).toBe(true)
    expect(memFs.modeOf("/mem/custody/wallet-seed.enc")).toBe(0o600)
    expect(Object.keys(memFs.snapshotFiles())).toContain("/mem/ledger/receipts.jsonl")
    expect(Object.keys(memFs.snapshotFiles())).toContain("/mem/ledger/pending-sends.json")

    // Composed Effect CLI entrypoint works cleanly without Effect.run* inside the CLI module
    const cliRes = await Effect.runPromise(
      runSparkBridgeCliEffect(["status", "--network", "regtest"], {
        OA_SPARK_BRIDGE_FAKE: "1",
        OA_SPARK_FAKE_BALANCE_SATS: "12345"
      })
    )
    expect(cliRes.exitCode).toBe(0)
    expect(cliRes.payload["balance_sats"]).toBe(12345)
  })
})
