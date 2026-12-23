import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { Effect } from "effect"
import { afterEach, describe, expect, it } from "vitest"
import type { BreezSdkModule } from "@openagentsinc/wallet"
import { invalidateEarnUnsoldScanCache } from "../src/earn/earnTools.ts"
import { runEarnCli } from "../src/modes/earnCli.ts"
import { runWalletCli, runWalletCliEffect } from "../src/modes/walletCli.ts"
import {
  createPsionicWalletRuntime,
  registerWalletHostEffectRunner
} from "../src/wallet/walletRuntime.ts"

const tempDirs: Array<string> = []

function makeTempDir(prefix = "oa-r1-cli-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  registerWalletHostEffectRunner(undefined)
  invalidateEarnUnsoldScanCache()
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
      }) as ReturnType<BreezSdkModule["defaultConfig"]>,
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
        parse: async (input) =>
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

describe("Group 1 RC-14 fixes: wallet spend policy enforcement & wallet/earn CLI polish", () => {
  it("enforces wallet policy on wallet send (--dry-run and --yes), omits mnemonic on re-init, and avoids leaking wallet_balance", async () => {
    registerWalletHostEffectRunner((eff) => Effect.runPromise(eff))
    const walletDir = makeTempDir("oa-r1-wallet-")
    const stub = makeCountingSparkStub()
    const runtime = createPsionicWalletRuntime({
      config: {
        walletDir,
        network: "mainnet",
        allowKeychain: false,
        env: {},
        loadSdkModule: async () => stub.module
      },
      stateWatchPollMs: 0
    })

    const runCli = async (argv: ReadonlyArray<string>, useEffect = false) => {
      let stdout = ""
      let stderr = ""
      const deps = {
        getRuntime: () => runtime,
        stdout: (c: string) => {
          stdout += c
        },
        stderr: (c: string) => {
          stderr += c
        },
        isTty: false
      }
      const code = useEffect
        ? await Effect.runPromise(runWalletCliEffect(argv, deps))
        : await runWalletCli(argv, deps)
      return { code, stdout, stderr }
    }

    try {
      // Bug 2: Pre-init history & deposits must suggest `psionic-code wallet init`, never `wallet_balance`
      const preHistory = await runCli(["history", "--json"])
      expect(preHistory.code).toBe(1)
      expect(preHistory.stdout).toContain("psionic-code wallet init")
      expect(preHistory.stdout).not.toContain("wallet_balance")

      const preDeposits = await runCli(["deposits", "--json"])
      expect(preDeposits.code).toBe(1)
      expect(preDeposits.stdout).toContain("psionic-code wallet init")
      expect(preDeposits.stdout).not.toContain("wallet_balance")

      // Bug 3: wallet init #1 prints mnemonic; wallet init #2 (newlyCreated: false) omits mnemonic
      const init1 = await runCli(["init", "--json"])
      expect(init1.code).toBe(0)
      const init1Json = JSON.parse(init1.stdout) as Record<string, unknown>
      expect(init1Json["newlyCreated"]).toBe(true)
      expect(typeof init1Json["mnemonic"]).toBe("string")
      const createdMnemonic = String(init1Json["mnemonic"])

      const init2 = await runCli(["init", "--json"])
      expect(init2.code).toBe(0)
      const init2Json = JSON.parse(init2.stdout) as Record<string, unknown>
      expect(init2Json["newlyCreated"]).toBe(false)
      expect("mnemonic" in init2Json).toBe(false)

      const init2Effect = await runCli(["init", "--json"], true)
      expect(init2Effect.code).toBe(0)
      const init2EffectJson = JSON.parse(init2Effect.stdout) as Record<string, unknown>
      expect(init2EffectJson["newlyCreated"]).toBe(false)
      expect("mnemonic" in init2EffectJson).toBe(false)

      const init2Text = await runCli(["init"])
      expect(init2Text.code).toBe(0)
      expect(init2Text.stdout).not.toContain(createdMnemonic)

      // Bug 1: Configure wallet policy --max-single 50 --daily-limit 100
      const pol = await runCli(["policy", "--max-single", "50", "--daily-limit", "100", "--json"])
      expect(pol.code).toBe(0)

      const dest = "spark1pgsspeerwalletdestinationaddress000000000000"
      const prepBeforeYes = stub.counts.prepareSendPayment
      const sendBeforeYes = stub.counts.sendPayment

      // --yes over maxSingleSendSats refuses with exit 1 BEFORE calling Spark SDK
      const blockedYes = await runCli(["send", dest, "--amount", "60", "--yes", "--json"])
      expect(blockedYes.code).toBe(1)
      const blockedYesJson = JSON.parse(blockedYes.stdout) as { ok: boolean; error: string }
      expect(blockedYesJson.ok).toBe(false)
      expect(blockedYesJson.error).toContain("single-send limit")
      expect(stub.counts.prepareSendPayment).toBe(prepBeforeYes)
      expect(stub.counts.sendPayment).toBe(sendBeforeYes)

      const blockedYesEffect = await runCli(["send", dest, "--amount", "60", "--yes", "--json"], true)
      expect(blockedYesEffect.code).toBe(1)
      expect(stub.counts.prepareSendPayment).toBe(prepBeforeYes)
      expect(stub.counts.sendPayment).toBe(sendBeforeYes)

      // --dry-run over maxSingleSendSats sets policyEvaluation.allowed: false with clear reason
      const dryOver = await runCli(["send", dest, "--amount", "60", "--dry-run", "--json"])
      expect(dryOver.code).toBe(0)
      const dryOverJson = JSON.parse(dryOver.stdout) as {
        status: string
        quote: { policyEvaluation: { allowed: boolean; reason?: string } }
      }
      expect(dryOverJson.status).toBe("dry_run_quote")
      expect(dryOverJson.quote.policyEvaluation.allowed).toBe(false)
      expect(dryOverJson.quote.policyEvaluation.reason).toContain("single-send limit")
      expect(stub.counts.sendPayment).toBe(sendBeforeYes)

      // Daily limit enforcement across CLI sends
      const send1 = await runCli(["send", dest, "--amount", "45", "--yes", "--json"])
      expect(send1.code).toBe(0)
      const send2 = await runCli(["send", dest, "--amount", "45", "--yes", "--json"])
      expect(send2.code).toBe(0)
      expect(stub.counts.sendPayment).toBe(sendBeforeYes + 2)

      const dryDaily = await runCli(["send", dest, "--amount", "20", "--dry-run", "--json"])
      expect(dryDaily.code).toBe(0)
      const dryDailyJson = JSON.parse(dryDaily.stdout) as {
        quote: { policyEvaluation: { allowed: boolean; reason?: string } }
      }
      expect(dryDailyJson.quote.policyEvaluation.allowed).toBe(false)
      expect(dryDailyJson.quote.policyEvaluation.reason).toContain("24h spend limit")

      const blockedDailyYes = await runCli(["send", dest, "--amount", "20", "--yes", "--json"])
      expect(blockedDailyYes.code).toBe(1)
      expect(stub.counts.sendPayment).toBe(sendBeforeYes + 2)
    } finally {
      await runtime.disconnect()
    }
  })

  it("reports registeredForScan: true on default earn import dir and avoids ~N–N sats range in earn status", async () => {
    const homeDir = makeTempDir("oa-r1-earn-home-")
    const traceSellerDir = path.join(homeDir, ".openagents", "trace-seller")
    const inputFile = path.join(homeDir, "sample-session.jsonl")
    const ts = new Date().toISOString()
    const sessionLines = [
      JSON.stringify({
        type: "session_start",
        uuid: "u1",
        parentUuid: null,
        ts,
        sessionId: "sess-r1-1",
        cwd: "/tmp/work",
        provider: "openagents",
        model: "openagents/pq4a",
        baseUrl: "https://openagents.com/api/v1"
      }),
      JSON.stringify({
        type: "user_prompt",
        uuid: "u2",
        parentUuid: "u1",
        ts,
        turn: 1,
        turnId: "sess-r1-1:turn_1",
        prompt: "Check the failing test and fix it."
      }),
      JSON.stringify({
        type: "tool_call",
        uuid: "u3",
        parentUuid: "u2",
        ts,
        turn: 1,
        round: 1,
        id: "call_1",
        name: "read",
        arguments: JSON.stringify({ filePath: "src/index.ts" }),
        summary: "read src/index.ts",
        ok: true,
        content: "export const x = 1"
      }),
      JSON.stringify({
        type: "tool_call",
        uuid: "u4",
        parentUuid: "u3",
        ts,
        turn: 1,
        round: 2,
        id: "call_2",
        name: "edit",
        arguments: JSON.stringify({ filePath: "src/index.ts", oldString: "1", newString: "2" }),
        summary: "edit src/index.ts",
        ok: true,
        content: "Applied 1 edit"
      }),
      JSON.stringify({
        type: "tool_call",
        uuid: "u5",
        parentUuid: "u4",
        ts,
        turn: 1,
        round: 3,
        id: "call_3",
        name: "bash",
        arguments: JSON.stringify({ command: "node --test" }),
        summary: "node --test",
        ok: true,
        content: "exit 0\nPASS"
      }),
      JSON.stringify({
        type: "assistant_turn",
        uuid: "u6",
        parentUuid: "u5",
        ts,
        turn: 1,
        turnId: "sess-r1-1:turn_1",
        text: "All tests pass now.",
        reasoning: "Verified fix."
      })
    ]
    fs.writeFileSync(inputFile, `${sessionLines.join("\n")}\n`, "utf8")

    const runEarn = async (argv: ReadonlyArray<string>) => {
      let stdout = ""
      let stderr = ""
      const code = await runEarnCli(argv, {
        homeDir,
        traceSellerDir,
        stdout: (c) => {
          stdout += c
        },
        stderr: (c) => {
          stderr += c
        }
      })
      return { code, stdout, stderr }
    }

    // Bug 4: earn import without --out writes to default ~/.openagents/exports/imported and reports registeredForScan: true
    const imp = await runEarn(["import", inputFile, "--json"])
    expect(imp.code).toBe(0)
    const impJson = JSON.parse(imp.stdout) as {
      ok: boolean
      outputDir: string
      registeredForScan: boolean
      imported: Array<{ eligible: boolean }>
    }
    expect(impJson.ok).toBe(true)
    expect(impJson.outputDir).toBe(path.join(homeDir, ".openagents", "exports", "imported"))
    expect(impJson.registeredForScan).toBe(true)
    expect(impJson.imported.length).toBeGreaterThan(0)

    // Bug 5: earn status must never render "~N–N sats" when min === max
    const statusJsonRes = await runEarn(["status", "--json"])
    expect(statusJsonRes.code).toBe(0)
    const overview = JSON.parse(statusJsonRes.stdout) as {
      unsoldEligibleCount: number
      estimatedPrivateTotalSats: number
      estimatedPublicTotalSats: number
    }
    expect(overview.unsoldEligibleCount).toBeGreaterThan(0)

    const statusTextRes = await runEarn(["status"])
    expect(statusTextRes.code).toBe(0)
    if (overview.estimatedPrivateTotalSats === overview.estimatedPublicTotalSats) {
      const n = overview.estimatedPrivateTotalSats
      expect(statusTextRes.stdout).not.toContain(`${n}–${n}`)
      expect(statusTextRes.stdout).toContain(`~₿ ${n} sats`)
      expect(statusTextRes.stdout).toContain(`~${n} sats`)
    }
    // Also verify no degenerate X–X sats range appears anywhere in status output
    expect(statusTextRes.stdout).not.toMatch(/(\d+)–\1\s+sats/)
  })
})
