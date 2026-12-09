import { execFile, execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { Layer } from "effect"
import { describe, expect, it } from "vitest"
import {
  makeFakeSparkDriver,
  makeFileWalletLedgerLayer,
  makeWalletServiceLayer,
  WalletPolicyWasmLive
} from "@openagentsinc/wallet"
import {
  startDesktopWalletRpcServer,
  type SpendApprovalPrompt
} from "./desktopWalletRpcServer.ts"

const execFileAsync = promisify(execFile)
const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "../../../../..")
const OPENAGENTS_CLI_BIN = path.join(REPO_ROOT, "apps/cli/build/openagents")

const PK_STAGE0 = "1111111111111111111111111111111111111111111111111111111111111111"
const PK_STAGE1 = "2222222222222222222222222222222222222222222222222222222222222222"
const PK_STAGE2 = "3333333333333333333333333333333333333333333333333333333333333333"
const PK_COORD = "4444444444444444444444444444444444444444444444444444444444444444"
const PK_VALIDATOR = "5555555555555555555555555555555555555555555555555555555555555555"
const PK_AUTHOR = "6666666666666666666666666666666666666666666666666666666666666666"
const RECEIPT_PASS = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const RECEIPT_STRIKE = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
const VERDICT_ID = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

const SPARK_DEST_0 = "spark1pgssy689z40w8qrgawmakt5c054rfjvffjwpj9anaa390d9xmtksl36wetzhxk"
const SPARK_DEST_1 = "spark1pgss9q8f3t4k5m6n7p8q9r0s1t2u3v4w5x6y7z8a9b0c1d2e3f4g5h6j7k8l9m"
const SPARK_DEST_2 = "spark1pgss2a3b4c5d6e7f8g9h0j1k2l3m4n5p6q7r8s9t0u1v2w3x4y5z6a7b8c9d0e"
const SPARK_DEST_C = "spark1pgss7z6y5x4w3v2u1t0s9r8q7p6n5m4l3k2j1h0g9f8e7d6c5b4a3z2y1x0w9v"
const SPARK_DEST_V = "spark1pgss4m5n6p7q8r9s0t1u2v3w4x5y6z7a8b9c0d1e2f3g4h5j6k7l8m9n0p1q2r"
const SPARK_DEST_A = "spark1pgss8k9l0m1n2p3q4r5s6t7u8v9w0x1y2z3a4b5c6d7e8f9g0h1j2k3l4m5n6p"

describe("Slice 3: Live `openagents pylon settle --wallet-bridge desktop-rpc` N-Leg Settlement (#14556)", () => {
  it("settles a 3-stage split + coordinator + validator + LoRA-author job via live DesktopWalletRpcServer with exact msat conservation, duplicate-payout refusal, and PA_VERDICT_STRIKE withholding", async () => {
    if (!fs.existsSync(OPENAGENTS_CLI_BIN)) {
      execFileSync(path.join(REPO_ROOT, "apps/cli/build.sh"), [], {
        cwd: REPO_ROOT,
        timeout: 120_000,
        stdio: "pipe"
      })
    }
    expect(fs.existsSync(OPENAGENTS_CLI_BIN)).toBe(true)

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-pylon-settle-rpc-"))
    const controlFilePath = path.join(tmpDir, "foreman-control.json")
    const walletLedgerDir = path.join(tmpDir, "wallet-ledger")
    const settleLedgerDir = path.join(tmpDir, "pylon-settlement")

    const initialBalanceSats = 50_000
    const feeSats = 2
    const fake = makeFakeSparkDriver({
      network: "bitcoin",
      initialBalanceSats,
      feeSats
    })
    const walletLayer = makeWalletServiceLayer({ defaultDailyLimitSats: 20_000 }).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          WalletPolicyWasmLive,
          fake.layer,
          makeFileWalletLedgerLayer({ dir: walletLedgerDir })
        )
      )
    )

    const approvals: Array<SpendApprovalPrompt> = []
    const handle = await startDesktopWalletRpcServer({
      walletLayer,
      controlFilePath,
      dailyLimitSats: 20_000,
      defaultFeeCapSats: 500,
      requestUserApproval: async (prompt) => {
        approvals.push(prompt)
        return true
      }
    })

    const cliEnv = {
      ...process.env,
      CODER_FOREMAN_CONTROL_FILE: controlFilePath,
      OA_EXECUTOR_MAINNET_ARMED: "1"
    }

    const baseArgs = (receiptId: string, verdict: string): Array<string> => [
      "pylon",
      "settle",
      "--wallet-bridge",
      "desktop-rpc",
      "--network",
      "bitcoin",
      "--ledger",
      settleLedgerDir,
      "--armed",
      "--arm-mainnet-owner-approved",
      "--receipt-id",
      receiptId,
      "--verdict-id",
      VERDICT_ID,
      "--verdict",
      verdict,
      "--total-bill-msat",
      "100000",
      "--stage-weights",
      "500,300,200",
      "--stage-pubkeys",
      `${PK_STAGE0},${PK_STAGE1},${PK_STAGE2}`,
      "--stage-dests",
      `${SPARK_DEST_0},${SPARK_DEST_1},${SPARK_DEST_2}`,
      "--coord-msat",
      "5000",
      "--coord-pubkey",
      PK_COORD,
      "--coord-dest",
      SPARK_DEST_C,
      "--validator-msat",
      "10000",
      "--validator-pubkey",
      PK_VALIDATOR,
      "--validator-dest",
      SPARK_DEST_V,
      "--author-msat",
      "5000",
      "--author-pubkey",
      PK_AUTHOR,
      "--author-dest",
      SPARK_DEST_A,
      "--max-royalty-bps",
      "500",
      "--buyer-settled",
      "3",
      "--buyer-verified",
      "--json"
    ]

    try {
      // 1. Live 3-stage split + coordinator + validator + LoRA author settlement (PA_VERDICT_PASS)
      const passRes = await execFileAsync(OPENAGENTS_CLI_BIN, baseArgs(RECEIPT_PASS, "PA_VERDICT_PASS"), {
        env: cliEnv,
        timeout: 30_000
      })
      const passJson = JSON.parse(passRes.stdout) as Record<string, unknown>
      expect(passJson["schema"]).toBe("openagents.pooled.split-settle.v1")
      expect(passJson["bridge"]).toBe("desktop-rpc")
      expect(passJson["conserved"]).toBe(true)
      expect(passJson["n_stages"]).toBe(3)
      expect(passJson["total_bill_msat"]).toBe(100_000)
      expect(passJson["stage_0_msat"]).toBe(40_000)
      expect(passJson["stage_1_msat"]).toBe(24_000)
      expect(passJson["stage_2_msat"]).toBe(16_000)
      expect(passJson["coordinator_msat"]).toBe(5_000)
      expect(passJson["validator_msat"]).toBe(10_000)
      expect(passJson["author_msat"]).toBe(5_000)
      expect(
        Number(passJson["stage_0_msat"]) +
          Number(passJson["stage_1_msat"]) +
          Number(passJson["stage_2_msat"]) +
          Number(passJson["coordinator_msat"]) +
          Number(passJson["validator_msat"]) +
          Number(passJson["author_msat"])
      ).toBe(100_000)
      expect(passJson["released_legs"]).toBe(6)
      expect(passJson["withheld_legs"]).toBe(0)
      expect(passJson["duplicate_legs"]).toBe(0)
      expect(passJson["quotes_verified"]).toBe(6)
      expect(passJson["settled_real_legs"]).toBe(6)
      expect(passJson["settled_real_msat"]).toBe(100_000)
      expect(passJson["real_bitcoin_moved"]).toBe(true)

      // Live DesktopWalletRpcServer debited exact 100 sats principal + 6 * 2 sats fee = 112 sats
      expect(approvals).toHaveLength(6)
      expect(approvals.map((a) => a.amountSats)).toEqual([40, 24, 16, 5, 10, 5])
      const afterPassBal = initialBalanceSats - (100 + 6 * feeSats)
      expect(fake.controller.currentBalanceSats()).toBe(afterPassBal)

      // 2. Duplicate replay of the exact same receipt refuses all 6 legs with zero double-spend!
      const dupRes = await execFileAsync(OPENAGENTS_CLI_BIN, baseArgs(RECEIPT_PASS, "PA_VERDICT_PASS"), {
        env: cliEnv,
        timeout: 30_000
      })
      const dupJson = JSON.parse(dupRes.stdout) as Record<string, unknown>
      expect(dupJson["duplicate_legs"]).toBe(6)
      expect(dupJson["released_legs"]).toBe(0)
      expect(dupJson["settled_real_legs"]).toBe(0)
      expect(dupJson["real_bitcoin_moved"]).toBe(false)
      expect(approvals).toHaveLength(6)
      expect(fake.controller.currentBalanceSats()).toBe(afterPassBal)

      // 3. PA_VERDICT_STRIKE withholds all 3 worker stages + coordinator + author (90 sats),
      //    while STILL paying the honest VALIDATOR leg (10 sats)!
      const strikeRes = await execFileAsync(
        OPENAGENTS_CLI_BIN,
        baseArgs(RECEIPT_STRIKE, "PA_VERDICT_STRIKE"),
        { env: cliEnv, timeout: 30_000 }
      )
      const strikeJson = JSON.parse(strikeRes.stdout) as Record<string, unknown>
      expect(strikeJson["conserved"]).toBe(true)
      expect(strikeJson["withheld_legs"]).toBe(5)
      expect(strikeJson["withheld_msat"]).toBe(90_000)
      expect(strikeJson["released_legs"]).toBe(1)
      expect(strikeJson["released_msat"]).toBe(10_000)
      expect(strikeJson["quotes_verified"]).toBe(1)
      expect(strikeJson["settled_real_legs"]).toBe(1)
      expect(strikeJson["settled_real_msat"]).toBe(10_000)
      expect(strikeJson["real_bitcoin_moved"]).toBe(true)

      expect(approvals).toHaveLength(7)
      expect(approvals[6]?.amountSats).toBe(10)
      expect(approvals[6]?.destination).toBe(SPARK_DEST_V)
      expect(fake.controller.currentBalanceSats()).toBe(afterPassBal - (10 + feeSats))

      // Verify wallet RPC receipts.jsonl recorded all 7 real settled payouts
      const walletReceipts = fs
        .readFileSync(path.join(walletLedgerDir, "receipts.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Record<string, unknown>)
      expect(walletReceipts).toHaveLength(7)
      expect(walletReceipts.every((r) => r["outcome"] === "sent")).toBe(true)
    } finally {
      await handle.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 60_000)
})
