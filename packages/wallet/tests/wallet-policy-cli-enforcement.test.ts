import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import type * as BreezSdkTypes from "@breeztech/breez-sdk-spark"
import { Effect, Exit } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import {
  createSparkWalletClient,
  evaluateSpendPolicy,
  generateBip39Mnemonic12,
  readWalletPolicyFileSync,
  saveWalletSpendPolicySync,
  type BreezSdkModule
} from "../src/index.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix = "oa-wallet-r1-"): string {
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

function makeCountingSparkStub() {
  const counts = {
    connect: 0,
    syncWallet: 0,
    prepareSendPayment: 0,
    sendPayment: 0
  }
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
    connect: async () => {
      counts.connect += 1
      return {
        getInfo: async () => ({
          identityPubkey: "02" + "a".repeat(64),
          balanceSats: 10_000,
          tokenBalances: new Map(),
          recoverableFundsSats: 0
        }),
        syncWallet: async () => {
          counts.syncWallet += 1
          return {}
        },
        receivePayment: async () => ({
          paymentRequest: "spark1pgss88testwalletsparkaddress00000000000000",
          fee: 0n
        }),
        parse: async (input): Promise<BreezSdkTypes.InputType> =>
          input.startsWith("bc1")
            ? { type: "bitcoinAddress", address: input, network: "bitcoin", source: {} }
            : {
                type: "sparkAddress",
                address: input,
                identityPublicKey: "02" + "b".repeat(64),
                network: "bitcoin",
                source: {}
              },
        prepareSendPayment: async (req) => {
          counts.prepareSendPayment += 1
          const rawInput = req.paymentRequest.type === "input" ? req.paymentRequest.input : ""
          if (rawInput.startsWith("bc1")) {
            return {
              paymentMethod: {
                type: "bitcoinAddress",
                address: { address: rawInput, network: "bitcoin", source: {} },
                feeQuote: {
                  id: "quote-1",
                  expiresAt: Math.floor(Date.now() / 1000) + 600,
                  isEstimate: false,
                  speedFast: { userFeeSat: 10, l1BroadcastFeeSat: 5 },
                  speedMedium: { userFeeSat: 5, l1BroadcastFeeSat: 5 },
                  speedSlow: { userFeeSat: 2, l1BroadcastFeeSat: 3 }
                }
              },
              amount: req.amount ?? 10n,
              feePolicy: "feesExcluded"
            }
          }
          return {
            paymentMethod: { type: "sparkAddress", address: rawInput, fee: 0n },
            amount: req.amount ?? 10n,
            feePolicy: "feesExcluded"
          }
        },
        sendPayment: async (req) => {
          counts.sendPayment += 1
          return {
            payment: {
              id: `pay-${counts.sendPayment}`,
              paymentType: "send",
              status: "completed",
              amount: req.prepareResponse.amount,
              fees: 0n,
              timestamp: Math.floor(Date.now() / 1000),
              method: "spark",
              details: { type: "spark" }
            }
          }
        },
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
    }
  }
  return { module, counts }
}

describe("wallet spend policy enforcement for CLI & pre-init error polish", () => {
  it("enforces maxSingleSendSats, dailySpendLimitSats, and allowOnchainWithdraw for source='cli' in prepareSend and before Spark SDK in send()", async () => {
    const dir = makeTempDir()
    const stub = makeCountingSparkStub()
    const mnemonic = generateBip39Mnemonic12()
    const client = createSparkWalletClient({
      walletDir: dir,
      allowKeychain: false,
      env: { OA_WALLET_MNEMONIC: mnemonic },
      loadSdkModule: async () => stub.module
    })

    saveWalletSpendPolicySync(client.paths.policyPath, {
      maxSingleSendSats: 50,
      dailySpendLimitSats: 100,
      allowOnchainWithdraw: false
    })

    // 1. send() over maxSingleSendSats must reject BEFORE connecting to Spark SDK
    const overSingleExit = await Effect.runPromise(
      Effect.exit(
        client.send({
          destination: "spark1pgsspeerwalletdestinationaddress000000000000",
          amountSats: 60,
          source: "cli"
        })
      )
    )
    expect(Exit.isFailure(overSingleExit)).toBe(true)
    expect(stub.counts.connect).toBe(0)
    expect(stub.counts.prepareSendPayment).toBe(0)
    expect(stub.counts.sendPayment).toBe(0)

    // 2. send() on-chain when allowOnchainWithdraw=false must reject BEFORE Spark SDK
    const onchainExit = await Effect.runPromise(
      Effect.exit(
        client.send({
          destination: "bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh",
          amountSats: 10,
          source: "cli"
        })
      )
    )
    expect(Exit.isFailure(onchainExit)).toBe(true)
    expect(stub.counts.connect).toBe(0)

    // 3. prepareSend() over maxSingleSendSats returns allowed=false with clear reason
    const quoteOver = await Effect.runPromise(
      client.prepareSend({
        destination: "spark1pgsspeerwalletdestinationaddress000000000000",
        amountSats: 60,
        source: "cli"
      })
    )
    expect(quoteOver.policyEvaluation.allowed).toBe(false)
    expect(quoteOver.policyEvaluation.reason).toContain("single-send limit")
    expect(stub.counts.sendPayment).toBe(0)

    // 4. Allowed CLI spends count toward 24h dailySpendLimitSats
    await Effect.runPromise(
      client.send({
        destination: "spark1pgsspeerwalletdestinationaddress000000000000",
        amountSats: 45,
        source: "cli"
      })
    )
    await Effect.runPromise(
      client.send({
        destination: "spark1pgsspeerwalletdestinationaddress000000000000",
        amountSats: 45,
        source: "cli"
      })
    )
    expect(stub.counts.sendPayment).toBe(2)

    // Now 90/100 sats spent; requesting 20 sats exceeds dailySpendLimitSats
    const quoteDaily = await Effect.runPromise(
      client.prepareSend({
        destination: "spark1pgsspeerwalletdestinationaddress000000000000",
        amountSats: 20,
        source: "cli"
      })
    )
    expect(quoteDaily.policyEvaluation.allowed).toBe(false)
    expect(quoteDaily.policyEvaluation.spentLast24hSats).toBe(90)
    expect(quoteDaily.policyEvaluation.remainingDailySats).toBe(10)
    expect(quoteDaily.policyEvaluation.reason).toContain("24h spend limit")

    const sendDailyExit = await Effect.runPromise(
      Effect.exit(
        client.send({
          destination: "spark1pgsspeerwalletdestinationaddress000000000000",
          amountSats: 20,
          source: "cli"
        })
      )
    )
    expect(Exit.isFailure(sendDailyExit)).toBe(true)
    expect(stub.counts.sendPayment).toBe(2)

    // 5. Direct evaluateSpendPolicy still allows user_tui manual override
    const pf = readWalletPolicyFileSync(client.paths.policyPath)
    const tuiEval = await Effect.runPromise(
      evaluateSpendPolicy({
        policyFile: pf,
        amountSats: 500,
        isOnchain: true,
        source: "user_tui"
      })
    )
    expect(tuiEval.allowed).toBe(true)
  })

  it("does not leak internal wallet_balance tool name in pre-init error message", async () => {
    const dir = makeTempDir()
    const stub = makeCountingSparkStub()
    const client = createSparkWalletClient({
      walletDir: dir,
      allowKeychain: false,
      env: {},
      loadSdkModule: async () => stub.module
    })

    const historyExit = await Effect.runPromise(Effect.exit(client.listPayments({ limit: 10 })))
    expect(Exit.isFailure(historyExit)).toBe(true)
    const historyErr = String(historyExit)
    expect(historyErr).toContain("psionic-code wallet init")
    expect(historyErr).not.toContain("wallet_balance")

    const depositsExit = await Effect.runPromise(Effect.exit(client.listUnclaimedDeposits()))
    expect(Exit.isFailure(depositsExit)).toBe(true)
    const depositsErr = String(depositsExit)
    expect(depositsErr).toContain("psionic-code wallet init")
    expect(depositsErr).not.toContain("wallet_balance")
  })
})
