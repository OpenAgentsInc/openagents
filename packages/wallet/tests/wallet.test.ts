import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import type * as BreezSdkTypes from "@breeztech/breez-sdk-spark"
import { Cause, Effect, Exit } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  BetterSqlite3OnNodeSqlite,
  buildBitcoinOnlySparkConfig,
  buildSecurityAddGenericPasswordStdin,
  classifyWalletDestination,
  computeSpentLast24hSats,
  createSparkWalletClient,
  DEFAULT_WALLET_SPEND_POLICY,
  deleteMacKeychainSecret,
  deriveNip06AgentIdentity,
  ENCRYPTED_SEED_ENVELOPE_VERSION,
  entropyToMnemonic,
  evaluateSpendPolicy,
  formatSatsAsBtc,
  formatSatsNumber,
  formatWalletRailBadge,
  generateBip39Mnemonic12,
  generateBip39Mnemonic24,
  importWalletSeed,
  loadOrCreateWalletSeed,
  mnemonicToEntropy,
  normalizeErrorMessage,
  openMnemonicEnvelope,
  readExistingWalletSeed,
  readMacKeychainSecret,
  readWalletPolicyFileSync,
  recordWalletSpendSync,
  saveWalletSpendPolicySync,
  sealMnemonicEnvelope,
  validateBip39Mnemonic,
  writeMacKeychainSecret,
  type BreezSdkModule,
  type EncryptedSeedEnvelopeV1
} from "../src/index.ts"

const tempDirs: string[] = []

function makeTempDir(prefix = "oa-wallet-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

interface StubBreezControls {
  readonly module: BreezSdkModule
  readonly recorded: {
    receiveCalls: BreezSdkTypes.ReceivePaymentRequest[]
    prepareSendCalls: BreezSdkTypes.PrepareSendPaymentRequest[]
    prepareLnurlCalls: BreezSdkTypes.PrepareLnurlPayRequest[]
    claimDepositCalls: BreezSdkTypes.ClaimDepositRequest[]
    sendPaymentCalls: BreezSdkTypes.SendPaymentRequest[]
    connectCount: number
    disconnectCount: number
  }
  setNextClaimOutcome(outcome: BreezSdkTypes.ClaimDepositOutcome): void
  setNextSendError(error: Error | null): void
  setNextBolt11Fee(feeSats: number): void
  setNextPaymentPreimage(preimage: string | undefined): void
  setSendDelayMs(ms: number): void
  setConnectDelayMs(ms: number): void
}

function makeDefaultStubConfig(network: BreezSdkTypes.Network): BreezSdkTypes.Config {
  return {
    network,
    syncIntervalSecs: 60,
    preferSparkOverLightning: false,
    exitChainAutoFetchEnabled: false,
    useDefaultExternalInputParsers: false,
    privateEnabledDefault: false,
    leafOptimizationConfig: { autoEnabled: true, multiplicity: 1 },
    tokenOptimizationConfig: { autoEnabled: true, targetOutputCount: 1, minOutputsThreshold: 10 },
    maxConcurrentClaims: 4,
    backgroundTasksEnabled: false,
    crossChainConfig: { defaultSlippageBps: 50 },
    stableBalanceConfig: { tokens: [{ label: "usd", tokenIdentifier: "tok" }] },
    realTimeSyncServerUrl: "https://rts.example.com"
  }
}

function createStubBreezModule(initialBalanceSats = 50_000): StubBreezControls {
  let balanceSats = initialBalanceSats
  let nextClaimOutcome: BreezSdkTypes.ClaimDepositOutcome | null = null
  let nextSendError: Error | null = null
  let bolt11FeeSats = 12
  let nextPaymentPreimage: string | undefined
  let sendDelayMs = 0
  let connectDelayMs = 0

  const recorded: StubBreezControls["recorded"] = {
    receiveCalls: [],
    prepareSendCalls: [],
    prepareLnurlCalls: [],
    claimDepositCalls: [],
    sendPaymentCalls: [],
    connectCount: 0,
    disconnectCount: 0
  }

  const payments: BreezSdkTypes.Payment[] = [
    {
      id: "pay-init-1",
      paymentType: "receive",
      status: "completed",
      amount: BigInt(initialBalanceSats),
      fees: 0n,
      timestamp: Math.floor(Date.now() / 1000) - 300,
      method: "spark",
      details: {
        type: "spark",
        invoiceDetails: { invoice: "spark1init", description: "Initial funding" }
      }
    }
  ]

  const deposits: BreezSdkTypes.DepositInfo[] = [
    {
      txid: "a".repeat(64),
      vout: 0,
      amountSats: 12_000,
      isMature: true
    }
  ]

  const dummyBolt11Details = (bolt11: string): BreezSdkTypes.Bolt11InvoiceDetails => ({
    description: "test invoice",
    expiry: 3600,
    invoice: { bolt11, source: {} },
    minFinalCltvExpiryDelta: 18,
    network: "bitcoin",
    payeePubkey: "02" + "1".repeat(64),
    paymentHash: "b".repeat(64),
    paymentSecret: "c".repeat(64),
    routingHints: [],
    timestamp: Math.floor(Date.now() / 1000)
  })

  const module: BreezSdkModule = {
    defaultConfig: (network) => makeDefaultStubConfig(network),
    connect: async () => {
      recorded.connectCount += 1
      if (connectDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, connectDelayMs))
      }
      return {
        getInfo: async () => ({
          identityPubkey: "02" + "a".repeat(64),
          balanceSats,
          tokenBalances: new Map(),
          recoverableFundsSats: 0
        }),
        syncWallet: async () => ({}),
        receivePayment: async (req) => {
          recorded.receiveCalls.push(req)
          if (req.paymentMethod.type === "bolt11Invoice") {
            return { paymentRequest: "lnbc100n1pstestinvoice", fee: 0n }
          }
          if (req.paymentMethod.type === "bitcoinAddress") {
            return { paymentRequest: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh", fee: 0n }
          }
          if (req.paymentMethod.type === "sparkInvoice") {
            return { paymentRequest: "spark1qtestinvoice", fee: 0n }
          }
          return { paymentRequest: "sp1pgss88testsparkaddress", fee: 0n }
        },
        parse: async (input): Promise<BreezSdkTypes.InputType> => {
          if (input.includes("@")) {
            return {
              type: "lightningAddress",
              address: input,
              payRequest: {
                callback: "https://example.com/lnurl",
                minSendable: 1000,
                maxSendable: 100_000_000,
                metadataStr: "[]",
                commentAllowed: 144,
                domain: "example.com",
                url: "https://example.com/.well-known/lnurlp/alice",
                address: input
              }
            }
          }
          if (input.startsWith("bc1") || input.startsWith("tb1")) {
            return {
              type: "bitcoinAddress",
              address: input,
              network: "bitcoin",
              source: {}
            }
          }
          if (input.startsWith("sp1")) {
            return {
              type: "sparkAddress",
              address: input,
              identityPublicKey: "02" + "d".repeat(64),
              network: "bitcoin",
              source: {}
            }
          }
          return {
            type: "bolt11Invoice",
            ...dummyBolt11Details(input)
          }
        },
        prepareSendPayment: async (req) => {
          recorded.prepareSendCalls.push(req)
          const rawInput = req.paymentRequest.type === "input" ? req.paymentRequest.input : ""
          if (rawInput.startsWith("bc1")) {
            return {
              paymentMethod: {
                type: "bitcoinAddress",
                address: { address: rawInput, network: "bitcoin", source: {} },
                feeQuote: {
                  id: "fq-1",
                  expiresAt: Math.floor(Date.now() / 1000) + 600,
                  speedFast: { userFeeSat: 500, l1BroadcastFeeSat: 1200 },
                  speedMedium: { userFeeSat: 300, l1BroadcastFeeSat: 600 },
                  speedSlow: { userFeeSat: 150, l1BroadcastFeeSat: 250 },
                  isEstimate: false
                }
              },
              amount: req.amount ?? 10_000n,
              feePolicy: "feesExcluded"
            }
          }
          if (rawInput.startsWith("sp1")) {
            return {
              paymentMethod: { type: "sparkAddress", address: rawInput, fee: 0n },
              amount: req.amount ?? 5_000n,
              feePolicy: "feesExcluded"
            }
          }
          return {
            paymentMethod: {
              type: "bolt11Invoice",
              invoiceDetails: dummyBolt11Details(rawInput),
              lightningFeeSats: bolt11FeeSats
            },
            amount: req.amount ?? 2_500n,
            feePolicy: "feesExcluded"
          }
        },
        sendPayment: async (req) => {
          recorded.sendPaymentCalls.push(req)
          if (sendDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, sendDelayMs))
          }
          if (nextSendError) {
            const err = nextSendError
            nextSendError = null
            throw err
          }
          const amt = Number(req.prepareResponse.amount)
          const pm = req.prepareResponse.paymentMethod
          const fee =
            pm.type === "bitcoinAddress"
              ? req.options?.type === "bitcoinAddress" && req.options.confirmationSpeed === "fast"
                ? 1700
                : req.options?.type === "bitcoinAddress" && req.options.confirmationSpeed === "slow"
                  ? 400
                  : 900
              : pm.type === "bolt11Invoice"
                ? pm.lightningFeeSats
                : 0
          balanceSats = Math.max(0, balanceSats - amt - fee)
          const id = `pay-send-${payments.length + 1}`
          const method: BreezSdkTypes.PaymentMethod =
            pm.type === "bitcoinAddress"
              ? "withdraw"
              : pm.type === "sparkAddress"
                ? "spark"
                : "lightning"
          const consumedPreimage = nextPaymentPreimage
          nextPaymentPreimage = undefined
          const nowSecs = Math.floor(Date.now() / 1000)
          const details: BreezSdkTypes.PaymentDetails | undefined =
            method === "withdraw"
              ? {
                  type: "withdraw",
                  txId: "f".repeat(64),
                  vout: 0,
                  destinationAddress: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh"
                }
              : consumedPreimage !== undefined && method === "lightning"
                ? {
                    type: "lightning",
                    invoice: "lnbc10u1p0preimage",
                    destinationPubkey: "02" + "1".repeat(64),
                    htlcDetails: {
                      paymentHash: "b".repeat(64),
                      preimage: consumedPreimage,
                      expiryTime: nowSecs + 3600,
                      status: "preimageShared"
                    }
                  }
                : consumedPreimage !== undefined && method === "spark"
                  ? {
                      type: "spark",
                      htlcDetails: {
                        paymentHash: "b".repeat(64),
                        preimage: consumedPreimage,
                        expiryTime: nowSecs + 3600,
                        status: "preimageShared"
                      }
                    }
                  : undefined
          const payment: BreezSdkTypes.Payment = {
            id,
            paymentType: "send",
            status: "completed",
            amount: BigInt(amt),
            fees: BigInt(fee),
            timestamp: Math.floor(Date.now() / 1000),
            method,
            ...(details ? { details } : {})
          }
          payments.unshift(payment)
          return { payment }
        },
        prepareLnurlPay: async (req) => {
          recorded.prepareLnurlCalls.push(req)
          return {
            amountSats: Number(req.amount),
            feeSats: 5,
            payRequest: req.payRequest,
            invoiceDetails: dummyBolt11Details("lnbc1lnurl"),
            feePolicy: "feesExcluded",
            ...(req.comment ? { comment: req.comment } : {})
          }
        },
        lnurlPay: async (req) => {
          balanceSats = Math.max(
            0,
            balanceSats - req.prepareResponse.amountSats - req.prepareResponse.feeSats
          )
          const id = `pay-lnurl-${payments.length + 1}`
          const consumedPreimage = nextPaymentPreimage
          nextPaymentPreimage = undefined
          const nowSecs = Math.floor(Date.now() / 1000)
          const payment: BreezSdkTypes.Payment = {
            id,
            paymentType: "send",
            status: "completed",
            amount: BigInt(req.prepareResponse.amountSats),
            fees: BigInt(req.prepareResponse.feeSats),
            timestamp: nowSecs,
            method: "lightning",
            ...(consumedPreimage !== undefined
              ? {
                  details: {
                    type: "lightning",
                    invoice: "lnbc1lnurl",
                    destinationPubkey: "02" + "1".repeat(64),
                    htlcDetails: {
                      paymentHash: "b".repeat(64),
                      preimage: consumedPreimage,
                      expiryTime: nowSecs + 3600,
                      status: "preimageShared"
                    }
                  }
                }
              : {})
          }
          payments.unshift(payment)
          return { payment }
        },
        listPayments: async () => ({ payments }),
        listUnclaimedDeposits: async () => ({ deposits }),
        claimDeposit: async (req) => {
          recorded.claimDepositCalls.push(req)
          if (nextClaimOutcome) {
            const out = nextClaimOutcome
            nextClaimOutcome = null
            return { outcome: out }
          }
          balanceSats += 12_000
          return {
            outcome: {
              type: "settled",
              payment: {
                id: `claim-${req.txid.slice(0, 8)}:${req.vout}`,
                paymentType: "receive",
                status: "completed",
                amount: 12_000n,
                fees: 250n,
                timestamp: Math.floor(Date.now() / 1000),
                method: "deposit"
              }
            }
          }
        },
        disconnect: async () => {
          recorded.disconnectCount += 1
        }
      }
    }
  }

  return {
    module,
    recorded,
    setNextClaimOutcome: (outcome) => {
      nextClaimOutcome = outcome
    },
    setNextSendError: (error) => {
      nextSendError = error
    },
    setNextBolt11Fee: (feeSats) => {
      bolt11FeeSats = feeSats
    },
    setNextPaymentPreimage: (preimage) => {
      nextPaymentPreimage = preimage
    },
    setSendDelayMs: (ms) => {
      sendDelayMs = ms
    },
    setConnectDelayMs: (ms) => {
      connectDelayMs = ms
    }
  }
}

describe("@openagentsinc/wallet formatting & classification", () => {
  it("formats rail badges and BTC values cleanly", () => {
    expect(formatSatsNumber(12500)).toBe("12,500")
    expect(formatWalletRailBadge({ balanceSats: 12500, initialized: true })).toBe("₿ 12,500 sats")
    expect(formatWalletRailBadge({ balanceSats: 0, initialized: false })).toBe("₿ 0 sats")
    expect(formatWalletRailBadge({ balanceSats: 500, initialized: true, syncing: true })).toBe(
      "₿ 500 sats · sync"
    )
    expect(formatSatsAsBtc(100_000)).toBe("0.00100000 BTC")
  })

  it("classifies Lightning, Spark, LNURL, and on-chain Bitcoin destinations", () => {
    expect(classifyWalletDestination("lnbc10u1p0test")).toBe("bolt11")
    expect(classifyWalletDestination("lightning:lnbc10u1p0test")).toBe("bolt11")
    expect(classifyWalletDestination("satoshi@openagents.com")).toBe("lightning_address")
    expect(classifyWalletDestination("lnurl1dp68gurn8ghj7")).toBe("lnurl")
    expect(classifyWalletDestination("sp1pgss88testspark")).toBe("spark_address")
    expect(classifyWalletDestination("bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh")).toBe(
      "bitcoin_onchain"
    )
    expect(
      classifyWalletDestination("bitcoin:bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh?amount=0.001")
    ).toBe("bip21")
  })
})

describe("@openagentsinc/wallet node:sqlite pragma compat (#14937)", () => {
  it("returns query rows, simple values, and handles assignment pragmas", () => {
    const db = new BetterSqlite3OnNodeSqlite(":memory:")
    try {
      const initialRows = db.pragma("user_version") as Array<Record<string, unknown>>
      expect(Array.isArray(initialRows)).toBe(true)
      expect(initialRows[0]?.["user_version"]).toBe(0)
      expect(db.pragma("user_version", { simple: true })).toBe(0)

      db.pragma("user_version = 7")
      expect(db.pragma("user_version", { simple: true })).toBe(7)

      const fkAssign = db.pragma("foreign_keys = ON")
      expect(Array.isArray(fkAssign)).toBe(true)
      expect(db.pragma("foreign_keys", { simple: true })).toBe(1)

      expect(db.pragma("journal_mode = MEMORY", { simple: true })).toBe("memory")
    } finally {
      db.close()
    }
  })
})

describe("@openagentsinc/wallet BIP-39 / NIP-06 custody (#14938)", () => {
  it("round-trips 128-bit and 256-bit entropy <-> mnemonic and generates 24-word mnemonics", () => {
    const ent16 = Buffer.from("000102030405060708090a0b0c0d0e0f", "hex")
    const m12 = entropyToMnemonic(ent16)
    expect(m12.split(" ")).toHaveLength(12)
    expect(validateBip39Mnemonic(m12)).toBe(true)
    expect(mnemonicToEntropy(m12).equals(ent16)).toBe(true)

    const ent32 = Buffer.from(
      "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
      "hex"
    )
    const m24 = entropyToMnemonic(ent32)
    expect(m24.split(" ")).toHaveLength(24)
    expect(validateBip39Mnemonic(m24)).toBe(true)
    expect(mnemonicToEntropy(m24).equals(ent32)).toBe(true)

    const fresh24 = generateBip39Mnemonic24()
    expect(fresh24.split(" ")).toHaveLength(24)
    expect(validateBip39Mnemonic(fresh24)).toBe(true)
    expect(mnemonicToEntropy(fresh24)).toHaveLength(32)
  })

  it("persists encrypted seed-v1.enc (0600), never writes plaintext seed.mnemonic, and migrates stale plaintext", async () => {
    const dir = makeTempDir()
    const mnemonic = generateBip39Mnemonic12()
    expect(validateBip39Mnemonic(mnemonic)).toBe(true)
    expect(validateBip39Mnemonic("invalid words here")).toBe(false)

    const kp = deriveNip06AgentIdentity(mnemonic)
    expect(kp.npub.startsWith("npub1")).toBe(true)
    expect(kp.pubkeyHex).toHaveLength(64)

    // Initially empty
    const none = await Effect.runPromise(
      readExistingWalletSeed({ walletDir: dir, allowKeychain: false })
    )
    expect(none).toBeNull()

    // Create -> writes AES-256-GCM seed-v1.enc (0600), NEVER seed.mnemonic
    const created = await Effect.runPromise(
      loadOrCreateWalletSeed({ walletDir: dir, allowKeychain: false })
    )
    expect(created.newlyCreated).toBe(true)
    expect(created.storageBackend).toBe("file")
    expect(path.basename(created.seedPath)).toBe("seed-v1.enc")
    expect(fs.existsSync(path.join(dir, "seed.mnemonic"))).toBe(false)
    const mode = fs.statSync(created.seedPath).mode & 0o777
    expect(mode).toBe(0o600)

    const rawEnc = JSON.parse(fs.readFileSync(created.seedPath, "utf8")) as EncryptedSeedEnvelopeV1
    expect(rawEnc.version).toBe(ENCRYPTED_SEED_ENVELOPE_VERSION)
    expect(rawEnc.kdf).toBe("scrypt")
    expect(JSON.stringify(rawEnc)).not.toContain(created.mnemonic)
    expect(openMnemonicEnvelope(rawEnc)).toBe(created.mnemonic)

    // Envelope with passphrase fails with wrong passphrase
    const sealedPass = sealMnemonicEnvelope(mnemonic, "secret-pass")
    expect(openMnemonicEnvelope(sealedPass, "secret-pass")).toBe(mnemonic)
    expect(() => openMnemonicEnvelope(sealedPass, "wrong-pass")).toThrow()

    // Reload returns identical seed
    const reloaded = await Effect.runPromise(
      loadOrCreateWalletSeed({ walletDir: dir, allowKeychain: false })
    )
    expect(reloaded.newlyCreated).toBe(false)
    expect(reloaded.mnemonic).toBe(created.mnemonic)
    expect(reloaded.npub).toBe(created.npub)

    // Import refuses overwrite without force
    const overwriteErr = await Effect.runPromise(
      Effect.exit(importWalletSeed(mnemonic, { walletDir: dir, allowKeychain: false }))
    )
    expect(Exit.isFailure(overwriteErr)).toBe(true)

    // Backward-compat plaintext seed.mnemonic is read when seed-v1.enc absent, and removed on import
    const legacyDir = makeTempDir("oa-wallet-legacy-")
    const legacyMnemonic = generateBip39Mnemonic12()
    const legacyPlainPath = path.join(legacyDir, "seed.mnemonic")
    fs.writeFileSync(legacyPlainPath, `${legacyMnemonic}\n`, { mode: 0o600 })
    const readLegacy = await Effect.runPromise(
      readExistingWalletSeed({ walletDir: legacyDir, allowKeychain: false })
    )
    expect(readLegacy?.mnemonic).toBe(legacyMnemonic)

    // Import with force writes seed-v1.enc and deletes stale plaintext seed.mnemonic
    const imported = await Effect.runPromise(
      importWalletSeed(mnemonic, { walletDir: legacyDir, allowKeychain: false, force: true })
    )
    expect(imported.npub).toBe(kp.npub)
    expect(fs.existsSync(path.join(legacyDir, "seed-v1.enc"))).toBe(true)
    expect(fs.existsSync(legacyPlainPath)).toBe(false)
  })

  it("formats /usr/bin/security -i stdin safely without argv secret leakage and round-trips macOS Keychain", () => {
    const cmd = buildSecurityAddGenericPasswordStdin(
      "openagents.wallet.test",
      "primary",
      `abandon ability "quote" 'single' \\slash`
    )
    expect(cmd).toBe(
      `add-generic-password -U -s "openagents.wallet.test" -a "primary" -w "abandon ability \\"quote\\" 'single' \\\\slash"\n`
    )
    expect(() => buildSecurityAddGenericPasswordStdin("svc", "acct", "bad\nline")).toThrow(
      /CR, LF, or NUL/
    )

    if (process.platform === "darwin") {
      const tempService = `openagents.wallet.test.${process.pid}`
      const tempAccount = "roundtrip-mnemonic"
      const secret = generateBip39Mnemonic12()
      try {
        const written = writeMacKeychainSecret(tempService, tempAccount, secret)
        expect(written).toBe(true)
        const readBack = readMacKeychainSecret(tempService, tempAccount)
        expect(readBack).toBe(secret)
      } finally {
        deleteMacKeychainSecret(tempService, tempAccount)
      }
      expect(readMacKeychainSecret(tempService, tempAccount)).toBeNull()
    }
  })

  it("scrubs BIP-39 mnemonics from error messages even without the literal word 'mnemonic'", async () => {
    const phrase = "leader monkey parrot ring guide accident before fence cannon height naive bean"
    const scrubbed = normalizeErrorMessage(new Error(`RPC failed with payload ${phrase} at line 9`))
    expect(scrubbed).not.toContain("leader monkey parrot")
    expect(scrubbed).toContain("[REDACTED:bip39_mnemonic]")

    const dir = makeTempDir()
    fs.writeFileSync(path.join(dir, "seed-v1.enc"), JSON.stringify({ version: phrase }), {
      mode: 0o600
    })
    const exit = await Effect.runPromise(
      Effect.exit(readExistingWalletSeed({ walletDir: dir, allowKeychain: false }))
    )
    expect(Exit.isFailure(exit)).toBe(true)
    const rendered = String(exit)
    expect(rendered).not.toContain("leader monkey parrot")
    expect(rendered).toContain("[REDACTED:bip39_mnemonic]")
  })
})

describe("@openagentsinc/wallet SpendPolicy (#14939)", () => {
  it("enforces fee-inclusive auto-approve, single-send cap, daily rolling cap, and on-chain toggle", async () => {
    const dir = makeTempDir()
    const policyPath = path.join(dir, "policy.json")

    expect(readWalletPolicyFileSync(policyPath).policy).toEqual(DEFAULT_WALLET_SPEND_POLICY)

    saveWalletSpendPolicySync(policyPath, {
      autoApproveMaxSats: 1_000,
      maxSingleSendSats: 5_000,
      dailySpendLimitSats: 8_000,
      allowOnchainWithdraw: false
    })

    const file1 = readWalletPolicyFileSync(policyPath)

    // Under auto-approve including fee (900 + 100 = 1,000 <= 1,000) -> auto-approved
    const evalSmall = await Effect.runPromise(
      evaluateSpendPolicy({
        policyFile: file1,
        amountSats: 900,
        feeSats: 100,
        isOnchain: false,
        source: "agent_tool"
      })
    )
    expect(evalSmall.requiresInteractiveApproval).toBe(false)

    // Over auto-approve solely due to fee (950 + 100 = 1,050 > 1,000) -> requires interactive approval
    const evalFeePushesOverAuto = await Effect.runPromise(
      evaluateSpendPolicy({
        policyFile: file1,
        amountSats: 950,
        feeSats: 100,
        isOnchain: false,
        source: "agent_tool"
      })
    )
    expect(evalFeePushesOverAuto.requiresInteractiveApproval).toBe(true)

    // Over maxSingle solely due to fee (4,950 + 100 = 5,050 > 5,000) -> rejected
    const evalFeeExceedsSingle = await Effect.runPromise(
      Effect.exit(
        evaluateSpendPolicy({
          policyFile: file1,
          amountSats: 4_950,
          feeSats: 100,
          isOnchain: false,
          source: "agent_tool"
        })
      )
    )
    expect(Exit.isFailure(evalFeeExceedsSingle)).toBe(true)

    // On-chain disabled for agent -> rejected, but user_tui allowed
    const evalOnchainAgent = await Effect.runPromise(
      Effect.exit(
        evaluateSpendPolicy({
          policyFile: file1,
          amountSats: 1_000,
          isOnchain: true,
          source: "agent_tool"
        })
      )
    )
    expect(Exit.isFailure(evalOnchainAgent)).toBe(true)

    const evalOnchainUser = await Effect.runPromise(
      evaluateSpendPolicy({
        policyFile: file1,
        amountSats: 50_000,
        feeSats: 2_000,
        isOnchain: true,
        source: "user_tui"
      })
    )
    expect(evalOnchainUser.allowed).toBe(true)
    expect(evalOnchainUser.requiresInteractiveApproval).toBe(false)

    // Record 4,500 + 500 fee = 5,000 spent -> next 3,001 exceeds 8,000 daily cap
    recordWalletSpendSync(policyPath, {
      idempotencyUuid: "idemp-1",
      amountSats: 4_500,
      feeSats: 500,
      kind: "lightning",
      destinationPreview: "lnbc...",
      timestampMs: Date.now(),
      source: "agent_tool"
    })
    const file2 = readWalletPolicyFileSync(policyPath)
    expect(computeSpentLast24hSats(file2.ledger, Date.now(), "agent_tool")).toBe(5_000)

    const evalDailyExceeded = await Effect.runPromise(
      Effect.exit(
        evaluateSpendPolicy({
          policyFile: file2,
          amountSats: 3_000,
          feeSats: 1,
          isOnchain: false,
          source: "agent_tool"
        })
      )
    )
    expect(Exit.isFailure(evalDailyExceeded)).toBe(true)
  })
})

describe("@openagentsinc/wallet SparkWallet client lifecycle (#14937, #14938, #14939)", () => {
  it("supports Breez 0.32.0 receive/prepareSend/send/lnurl/claimDeposit outcomes & config sanitization", async () => {
    const dir = makeTempDir()
    const stub = createStubBreezModule(50_000)
    const client = createSparkWalletClient({
      walletDir: dir,
      allowKeychain: false,
      env: {},
      loadSdkModule: async () => stub.module
    })

    // Sanitized config strips non-Bitcoin fields
    const sanitized = buildBitcoinOnlySparkConfig(stub.module.defaultConfig, { network: "regtest" })
    expect("crossChainConfig" in sanitized).toBe(false)
    expect("stableBalanceConfig" in sanitized).toBe(false)
    expect("realTimeSyncServerUrl" in sanitized).toBe(false)
    expect(sanitized.tokenOptimizationConfig.autoEnabled).toBe(false)

    // Uninitialized cached status respects isolated env (ignores process.env)
    const prevEnv = process.env.OPENAGENTS_WALLET_MNEMONIC
    process.env.OPENAGENTS_WALLET_MNEMONIC = generateBip39Mnemonic12()
    try {
      expect(client.getCachedStatus().initialized).toBe(false)
    } finally {
      if (prevEnv === undefined) delete process.env.OPENAGENTS_WALLET_MNEMONIC
      else process.env.OPENAGENTS_WALLET_MNEMONIC = prevEnv
    }

    // OA_WALLET_MNEMONIC in isolated env IS recognized
    const envOnlyClient = createSparkWalletClient({
      walletDir: makeTempDir("oa-env-only-"),
      allowKeychain: false,
      env: { OA_WALLET_MNEMONIC: generateBip39Mnemonic12() },
      loadSdkModule: async () => stub.module
    })
    expect(envOnlyClient.getCachedStatus().initialized).toBe(true)

    // Init
    const init = await Effect.runPromise(client.initWallet())
    expect(init.newlyCreated).toBe(true)
    expect(init.status.balanceSats).toBe(50_000)
    expect(init.status.sparkAddress).toBe("sp1pgss88testsparkaddress")
    expect(init.status.npub?.startsWith("npub1")).toBe(true)

    // Receive across all 3 rails (verifies 0.32.0 Bolt11InvoiceDescription `{ type: "memo", memo }`)
    const ln = await Effect.runPromise(
      client.receive({ method: "lightning", amountSats: 1_000, description: "coffee" })
    )
    expect(ln.paymentRequest.startsWith("lnbc")).toBe(true)
    const bolt11Call = stub.recorded.receiveCalls.find(
      (c) => c.paymentMethod.type === "bolt11Invoice"
    )
    expect(bolt11Call?.paymentMethod).toEqual({
      type: "bolt11Invoice",
      description: { type: "memo", memo: "coffee" },
      amountSats: 1_000
    })

    const spark = await Effect.runPromise(client.receive({ method: "spark" }))
    expect(spark.paymentRequest.startsWith("sp1")).toBe(true)

    const onchain = await Effect.runPromise(client.receive({ method: "onchain" }))
    expect(onchain.paymentRequest.startsWith("bc1")).toBe(true)

    // Prepare + Send on-chain withdrawal (verifies 0.32.0 `{ type: "input", input }`)
    const quote = await Effect.runPromise(
      client.prepareSend({
        destination: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
        amountSats: 10_000,
        confirmationSpeed: "fast",
        source: "user_tui"
      })
    )
    expect(stub.recorded.prepareSendCalls[0]?.paymentRequest).toEqual({
      type: "input",
      input: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh"
    })
    expect(quote.isOnchain).toBe(true)
    expect(quote.feeSats).toBe(1_700)
    expect(quote.onchainFeeQuote).toEqual({
      fastSats: 1_700,
      mediumSats: 900,
      slowSats: 400
    })

    const withdraw = await Effect.runPromise(
      client.send({
        destination: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
        amountSats: 10_000,
        confirmationSpeed: "fast",
        source: "user_tui"
      })
    )
    expect(withdraw.status).toBe("completed")
    expect(withdraw.feeSats).toBe(1_700)
    expect(withdraw.balanceAfterSats).toBe(38_300)
    expect(withdraw.txId).toBe("f".repeat(64))

    // Lightning Address / LNURL-Pay send (verifies 0.32.0 `amount: BigInt(amountSats)`)
    const lnurlSend = await Effect.runPromise(
      client.send({
        destination: "alice@openagents.com",
        amountSats: 1_000,
        source: "agent_tool"
      })
    )
    expect(stub.recorded.prepareLnurlCalls[0]?.amount).toBe(1_000n)
    expect(lnurlSend.destinationKind).toBe("lightning_address")
    expect(lnurlSend.balanceAfterSats).toBe(37_295)

    // History & unclaimed deposit claim (verifies 0.32.0 `maxFee: { onchain: ... }` and `outcome` union)
    const payments = await Effect.runPromise(client.listPayments())
    expect(payments.length).toBeGreaterThanOrEqual(2)

    const deposits = await Effect.runPromise(client.listUnclaimedDeposits())
    expect(deposits).toHaveLength(1)

    const claimed = await Effect.runPromise(
      client.claimDeposit({ txid: deposits[0]!.txid, vout: deposits[0]!.vout, maxFeeSats: 500 })
    )
    expect(stub.recorded.claimDepositCalls[0]?.maxFee).toEqual({
      onchain: { type: "fixed", amount: 500 }
    })
    expect(claimed.amountSats).toBe(12_000)
    expect(claimed.outcome).toBe("settled")

    // Submitted deposit claim outcome
    stub.setNextClaimOutcome({ type: "submitted" })
    const submitted = await Effect.runPromise(
      client.claimDeposit({ txid: deposits[0]!.txid, vout: deposits[0]!.vout })
    )
    expect(submitted.outcome).toBe("submitted")

    // Deferred deposit claim outcome -> fails with WalletSdkError
    stub.setNextClaimOutcome({
      type: "deferred",
      reason: { type: "maxFeeExceeded", requiredFeeSats: 900, maxFeeSats: 500 }
    })
    const deferredExit = await Effect.runPromise(
      Effect.exit(client.claimDeposit({ txid: deposits[0]!.txid, vout: deposits[0]!.vout }))
    )
    expect(Exit.isFailure(deferredExit)).toBe(true)
    if (Exit.isFailure(deferredExit)) {
      const err = Cause.squash(deferredExit.cause) as { code?: string; retryable?: boolean }
      expect(err.code).toBe("claim_deposit_max_fee_exceeded")
      expect(err.retryable).toBe(false)
    }

    await Effect.runPromise(client.disconnect())
  })

  it("validates mnemonic & force before disconnecting and wipes storageDir on forced import (#14938)", async () => {
    const dir = makeTempDir("oa-import-rotate-")
    const stub = createStubBreezModule(25_000)
    const client = createSparkWalletClient({
      walletDir: dir,
      allowKeychain: false,
      env: {},
      loadSdkModule: async () => stub.module
    })

    const init = await Effect.runPromise(client.initWallet())
    const markerPath = path.join(client.paths.storageDir, "stale-db.sqlite")
    fs.writeFileSync(markerPath, "stale", "utf8")
    expect(stub.recorded.disconnectCount).toBe(0)

    // Invalid mnemonic fails BEFORE disconnecting or clearing storage
    const badExit = await Effect.runPromise(
      Effect.exit(client.importMnemonic("not a valid phrase"))
    )
    expect(Exit.isFailure(badExit)).toBe(true)
    expect(stub.recorded.disconnectCount).toBe(0)
    expect(client.getCachedStatus().connected).toBe(true)
    expect(client.getCachedStatus().balanceSats).toBe(25_000)
    expect(fs.existsSync(markerPath)).toBe(true)

    // Valid mnemonic without force fails BEFORE disconnecting
    const nextMnemonic = generateBip39Mnemonic12()
    const noForceExit = await Effect.runPromise(Effect.exit(client.importMnemonic(nextMnemonic)))
    expect(Exit.isFailure(noForceExit)).toBe(true)
    expect(stub.recorded.disconnectCount).toBe(0)
    expect(client.getCachedStatus().connected).toBe(true)
    expect(fs.existsSync(markerPath)).toBe(true)

    // Forced import disconnects old SDK, wipes storageDir, persists new seed, reconnects
    const rotated = await Effect.runPromise(client.importMnemonic(nextMnemonic, { force: true }))
    expect(stub.recorded.disconnectCount).toBe(1)
    expect(stub.recorded.connectCount).toBe(2)
    expect(fs.existsSync(markerPath)).toBe(false)
    expect(rotated.npub).not.toBe(init.status.npub)
    expect(rotated.npub).toBe(deriveNip06AgentIdentity(nextMnemonic).npub)

    await Effect.runPromise(client.disconnect())
  })

  it("awaits and cancels in-flight connectPromise during disconnect (#14937)", async () => {
    const dir = makeTempDir("oa-disconnect-race-")
    const stub = createStubBreezModule(10_000)
    stub.setConnectDelayMs(40)
    const client = createSparkWalletClient({
      walletDir: dir,
      allowKeychain: false,
      env: {},
      loadSdkModule: async () => stub.module
    })

    // Pre-create seed so getStatus connects immediately
    await Effect.runPromise(loadOrCreateWalletSeed({ walletDir: dir, allowKeychain: false }))

    const connectAttempt = Effect.runPromise(Effect.exit(client.getStatus({ sync: true })))
    await new Promise((resolve) => setTimeout(resolve, 10))
    await Effect.runPromise(client.disconnect())
    const exit = await connectAttempt

    expect(Exit.isFailure(exit)).toBe(true)
    expect(stub.recorded.connectCount).toBe(1)
    expect(stub.recorded.disconnectCount).toBe(1)
    expect(client.getCachedStatus().connected).toBe(false)
  })

  it("serializes concurrent sends, enforces quote pinning, and reserves ambiguous outcomes (#14939)", async () => {
    const dir = makeTempDir("oa-policy-race-")
    const stub = createStubBreezModule(50_000)
    stub.setSendDelayMs(20)
    const client = createSparkWalletClient({
      walletDir: dir,
      allowKeychain: false,
      env: {},
      loadSdkModule: async () => stub.module
    })

    await Effect.runPromise(client.initWallet())
    client.updatePolicy({
      autoApproveMaxSats: 10_000,
      maxSingleSendSats: 10_000,
      dailySpendLimitSats: 4_000,
      allowOnchainWithdraw: true
    })

    // 1. Quote pinning rejects before broadcast when fee or total spikes
    stub.setNextBolt11Fee(500)
    const pinFail = await Effect.runPromise(
      Effect.exit(
        client.send({
          destination: "lnbc10u1p0pincheck",
          amountSats: 1_000,
          maxApprovedFeeSats: 100,
          source: "agent_tool"
        })
      )
    )
    expect(Exit.isFailure(pinFail)).toBe(true)
    if (Exit.isFailure(pinFail)) {
      const err = Cause.squash(pinFail.cause) as { _tag?: string; code?: string }
      expect(err._tag).toBe("WalletPolicyError")
      expect(err.code).toBe("quote_exceeded")
    }
    expect(stub.recorded.sendPaymentCalls).toHaveLength(0)

    const totalPinFail = await Effect.runPromise(
      Effect.exit(
        client.send({
          destination: "lnbc10u1p0pincheck2",
          amountSats: 1_000,
          maxApprovedTotalSats: 1_200,
          source: "agent_tool"
        })
      )
    )
    expect(Exit.isFailure(totalPinFail)).toBe(true)
    expect(stub.recorded.sendPaymentCalls).toHaveLength(0)

    // 2. Concurrent sends cannot race the 4,000 sat daily limit (each costs 2,000 + 12 = 2,012)
    stub.setNextBolt11Fee(12)
    const [r1, r2] = await Promise.all([
      Effect.runPromise(
        Effect.exit(
          client.send({
            destination: "lnbc20u1p0race1",
            amountSats: 2_000,
            source: "agent_tool"
          })
        )
      ),
      Effect.runPromise(
        Effect.exit(
          client.send({
            destination: "lnbc20u1p0race2",
            amountSats: 2_000,
            source: "agent_tool"
          })
        )
      )
    ])
    const successes = [r1, r2].filter((r) => Exit.isSuccess(r))
    const failures = [r1, r2].filter((r) => Exit.isFailure(r))
    expect(successes).toHaveLength(1)
    expect(failures).toHaveLength(1)

    // 3. Ambiguous networkError records pending_unknown reservation blocking other sends,
    //    and reconciles when retried with the same idempotencyKey!
    const netErr = Object.assign(new Error("RPC stream dropped"), { kind: "networkError" })
    stub.setNextSendError(netErr)
    const idemKey = "11111111-1111-4111-8111-111111111111"
    const ambigExit = await Effect.runPromise(
      Effect.exit(
        client.send({
          destination: "lnbc15u1p0ambig",
          amountSats: 1_500,
          idempotencyKey: idemKey,
          source: "agent_tool"
        })
      )
    )
    expect(Exit.isFailure(ambigExit)).toBe(true)
    if (Exit.isFailure(ambigExit)) {
      const err = Cause.squash(ambigExit.cause) as { _tag?: string; idempotencyUuid?: string }
      expect(err._tag).toBe("WalletOutcomeUnknownError")
      expect(err.idempotencyUuid).toBe(idemKey)
    }

    // Ledger now has 2,012 (settled) + 1,512 (pending_unknown) = 3,524 spent
    const policyAfterAmbig = readWalletPolicyFileSync(client.paths.policyPath)
    expect(computeSpentLast24hSats(policyAfterAmbig.ledger, Date.now(), "agent_tool")).toBe(3_524)

    // A DIFFERENT send for 1,000 sats must be blocked because 3,524 + 1,012 > 4,000!
    const blockedOther = await Effect.runPromise(
      Effect.exit(
        client.send({
          destination: "lnbc10u1p0other",
          amountSats: 1_000,
          source: "agent_tool"
        })
      )
    )
    expect(Exit.isFailure(blockedOther)).toBe(true)

    // Retrying with the SAME idempotencyKey reconciles the reservation without double-counting!
    const reconciled = await Effect.runPromise(
      client.send({
        destination: "lnbc15u1p0ambig",
        amountSats: 1_500,
        idempotencyKey: idemKey,
        source: "agent_tool"
      })
    )
    expect(reconciled.status).toBe("completed")
    const policyAfterReconcile = readWalletPolicyFileSync(client.paths.policyPath)
    expect(computeSpentLast24hSats(policyAfterReconcile.ledger, Date.now(), "agent_tool")).toBe(
      3_524
    )
    expect(policyAfterReconcile.ledger.find((e) => e.idempotencyUuid === idemKey)?.status).toBe(
      "settled"
    )

    await Effect.runPromise(client.disconnect())
  })

  it("extracts verified lowercase 64-hex HTLC preimageHex on lightning and spark sends while omitting invalid or zero preimages", async () => {
    const dir = makeTempDir("oa-preimage-send-")
    const stub = createStubBreezModule(50_000)
    const client = createSparkWalletClient({
      walletDir: dir,
      allowKeychain: false,
      env: {},
      loadSdkModule: async () => stub.module
    })

    await Effect.runPromise(client.initWallet())
    client.updatePolicy({
      autoApproveMaxSats: 10_000,
      maxSingleSendSats: 10_000,
      dailySpendLimitSats: 25_000,
      allowOnchainWithdraw: true
    })

    const upperPreimage = "A1B2C3D4".repeat(8)
    stub.setNextPaymentPreimage(upperPreimage)
    const lnPaid = await Effect.runPromise(
      client.send({
        destination: "lnbc10u1p0x402pre",
        amountSats: 500,
        source: "agent_tool"
      })
    )
    expect(lnPaid.status).toBe("completed")
    expect(lnPaid.txId).toBe("b".repeat(64))
    expect(lnPaid.preimageHex).toBe(upperPreimage.toLowerCase())

    const sparkPreimage = "9f8e7d6c".repeat(8)
    stub.setNextPaymentPreimage(sparkPreimage)
    const sparkPaid = await Effect.runPromise(
      client.send({
        destination: "sp1pgss88testsparkaddress",
        amountSats: 400,
        source: "agent_tool"
      })
    )
    expect(sparkPaid.status).toBe("completed")
    expect(sparkPaid.preimageHex).toBe(sparkPreimage)

    // All-zero or malformed preimages must never be surfaced as verified preimageHex
    stub.setNextPaymentPreimage("0".repeat(64))
    const zeroPre = await Effect.runPromise(
      client.send({
        destination: "lnbc10u1p0zeropre",
        amountSats: 100,
        source: "agent_tool"
      })
    )
    expect(zeroPre.preimageHex).toBeUndefined()

    await Effect.runPromise(client.disconnect())
  })
})
