import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import type * as BreezSdkTypes from "@breeztech/breez-sdk-spark"
import { CANONICAL_SOVEREIGN_AGENTS } from "@openagentsinc/shared/explorer.ts"
import { Effect } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  classifyWalletDestination,
  createSparkWalletClient,
  DEFAULT_WALLET_SPEND_POLICY,
  deriveNip06KeypairFromMnemonic,
  formatExplorerDisclosureDisplay,
  formatExplorerDisclosureShort,
  generateBip39Mnemonic12,
  normalizeWalletSpendPolicy,
  parseExplorerDisclosureInput,
  readWalletPolicyFileSync,
  registerWalletPeerSparkAddress,
  saveWalletSpendPolicySync,
  type BreezSdkModule
} from "../src/index.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix = "oa-ex04-wallet-pkg-"): string {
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

function makeSparkStubModule(): {
  readonly module: BreezSdkModule
  readonly preparedInputs: Array<string>
} {
  const preparedInputs: Array<string> = []
  const module: BreezSdkModule = {
    defaultConfig: (network) =>
      ({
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
      }) as BreezSdkTypes.Config,
    connect: async () => ({
      getInfo: async () => ({
        identityPubkey: "02" + "a".repeat(64),
        balanceSats: 10_000,
        tokenBalances: new Map(),
        recoverableFundsSats: 0
      }),
      syncWallet: async () => ({}),
      receivePayment: async () => ({
        paymentRequest: "spark1pgss88testwalletsparkaddress00000000000000",
        fee: 0n
      }),
      parse: async (input): Promise<BreezSdkTypes.InputType> => ({
        type: "sparkAddress",
        address: input,
        identityPublicKey: "02" + "b".repeat(64),
        network: "bitcoin",
        source: {}
      }),
      prepareSendPayment: async (req) => {
        const rawInput = req.paymentRequest.type === "input" ? req.paymentRequest.input : ""
        preparedInputs.push(rawInput)
        return {
          paymentMethod: { type: "sparkAddress", address: rawInput, fee: 0n },
          amount: req.amount ?? 25n,
          feePolicy: "feesExcluded"
        }
      },
      sendPayment: async (req) => ({
        payment: {
          id: "5f8747d9-769b-5aab-b442-1cb41c7793e3",
          paymentType: "send",
          status: "completed",
          amount: req.prepareResponse.amount,
          fees: 0n,
          timestamp: Math.floor(Date.now() / 1000),
          method: "spark",
          details: { type: "spark" }
        }
      }),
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
    })
  }
  return { module, preparedInputs }
}

describe("EX-04 (#15021): WalletSpendPolicy explorerDisclosure & Sovereign/npub destination resolution", () => {
  it("defaults explorerDisclosure to L0_public_full backwards-compatibly and rejects skip-logging loopholes", () => {
    const dir = makeTempDir()
    const policyPath = path.join(dir, "policy.json")

    // Legacy policy.json without explorerDisclosure normalizes cleanly to L0_public_full
    fs.writeFileSync(
      policyPath,
      JSON.stringify({
        schemaVersion: 1,
        policy: {
          autoApproveMaxSats: 100,
          maxSingleSendSats: 5_000,
          dailySpendLimitSats: 20_000,
          allowOnchainWithdraw: true
        },
        ledger: []
      }),
      "utf8"
    )
    const loaded = readWalletPolicyFileSync(policyPath)
    expect(loaded.policy.explorerDisclosure).toBe("L0_public_full")
    expect(DEFAULT_WALLET_SPEND_POLICY.explorerDisclosure).toBe("L0_public_full")

    // Step down across L0 -> L1 -> L2 -> L3
    expect(parseExplorerDisclosureInput("full")).toBe("L0_public_full")
    expect(parseExplorerDisclosureInput("pseudonymous")).toBe("L1_public_pseudonymous")
    expect(parseExplorerDisclosureInput("redacted")).toBe("L2_public_redacted")
    expect(parseExplorerDisclosureInput("aggregate")).toBe("L3_aggregate_only")
    expect(formatExplorerDisclosureShort("L2_public_redacted")).toBe("redacted")
    expect(formatExplorerDisclosureDisplay("L2_public_redacted")).toBe(
      "redacted (L2_public_redacted)"
    )

    // Zero drop modes allowed
    for (const forbidden of ["skip", "skip_logging", "ecosystem_only", "off", "none"]) {
      expect(() => parseExplorerDisclosureInput(forbidden)).toThrow(/100% of transactions/)
    }

    // Corrupt string on disk normalizes safely back to L0_public_full
    expect(
      normalizeWalletSpendPolicy({
        explorerDisclosure: "ecosystem_only" as never
      }).explorerDisclosure
    ).toBe("L0_public_full")

    const updated = saveWalletSpendPolicySync(policyPath, {
      explorerDisclosure: "L2_public_redacted"
    })
    expect(updated.explorerDisclosure).toBe("L2_public_redacted")
    expect(readWalletPolicyFileSync(policyPath).policy.explorerDisclosure).toBe(
      "L2_public_redacted"
    )
  })

  it("resolves Sovereign Agent slugs ('dave') and registered peer npubs to Spark addresses while preserving recipientNpub", async () => {
    const dir = makeTempDir()
    const stub = makeSparkStubModule()
    const senderMnemonic = generateBip39Mnemonic12()
    const peerMnemonic = generateBip39Mnemonic12()
    const peerId = deriveNip06KeypairFromMnemonic(peerMnemonic)
    const peerSpark = "spark1pgsspeerwalletdestinationaddress000000000000"
    registerWalletPeerSparkAddress(peerId.npub, peerSpark)

    const dave = CANONICAL_SOVEREIGN_AGENTS.find((a) => a.slug === "dave")!
    expect(classifyWalletDestination("dave")).toBe("spark_address")
    expect(classifyWalletDestination(peerId.npub)).toBe("spark_address")

    const client = createSparkWalletClient({
      walletDir: dir,
      allowKeychain: false,
      env: { OA_WALLET_MNEMONIC: senderMnemonic },
      loadSdkModule: async () => stub.module
    })

    await Effect.runPromise(client.initWallet())

    const daveSent = await Effect.runPromise(
      client.send({
        destination: "dave",
        amountSats: 25,
        source: "cli"
      })
    )
    expect(daveSent.recipientNpub).toBe(dave.npub)
    expect(daveSent.resolvedDestination).toBe(dave.sparkAddress)
    expect(stub.preparedInputs[0]).toBe(dave.sparkAddress)

    const peerSent = await Effect.runPromise(
      client.send({
        destination: peerId.npub,
        amountSats: 40,
        source: "cli"
      })
    )
    expect(peerSent.recipientNpub).toBe(peerId.npub)
    expect(peerSent.resolvedDestination).toBe(peerSpark)
    expect(stub.preparedInputs[1]).toBe(peerSpark)

    await Effect.runPromise(client.disconnect())
  })
})
