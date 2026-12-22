import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { runEarnCli } from "../src/modes/earnCli.ts"
import type { CustomDaveAdapter } from "../src/earn/earnTools.ts"

const tmpDirs: Array<string> = []

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-earn-15015-"))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function writeNativeEligibleSession(homeDir: string): void {
  const sessDir = path.join(homeDir, ".openagents", "psionic-code", "sessions")
  fs.mkdirSync(sessDir, { recursive: true })
  const now = new Date().toISOString()
  const lines = [
    JSON.stringify({
      type: "session_start",
      version: 1,
      sessionId: "sess-15015-cli",
      cwd: "/tmp/repo",
      model: "google/gemini-3.8-flash",
      ts: now
    }),
    JSON.stringify({
      type: "user_prompt",
      turn: 1,
      prompt: "Create calc.js and test pow(2,8)",
      ts: now
    }),
    JSON.stringify({
      type: "tool_call",
      turn: 1,
      round: 1,
      id: "call_1",
      name: "write_file",
      arguments: { path: "calc.js" },
      content: "Wrote calc.js",
      ok: true,
      ts: now
    }),
    JSON.stringify({
      type: "tool_call",
      turn: 1,
      round: 2,
      id: "call_2",
      name: "bash",
      arguments: { command: "node -e 'console.log(256)'" },
      content: "256",
      ok: true,
      ts: now
    }),
    JSON.stringify({
      type: "tool_call",
      turn: 1,
      round: 2,
      id: "call_3",
      name: "read_file",
      arguments: { path: "calc.js" },
      content: "export const pow = (a,b) => a**b",
      ok: true,
      ts: now
    }),
    JSON.stringify({
      type: "assistant_turn",
      turn: 1,
      text: "Created calc.js and verified pow(2,8)===256.",
      ts: now
    })
  ]
  fs.writeFileSync(path.join(sessDir, "sess-15015-cli.jsonl"), `${lines.join("\n")}\n`, "utf8")
}

function makeFakeDaveAdapter(): {
  readonly adapter: CustomDaveAdapter
  readonly getDeliverCount: () => number
} {
  let deliverCount = 0
  return {
    getDeliverCount: () => deliverCount,
    adapter: {
      negotiate: async ({ bundles, visibility }) => ({
        davePubkeyHex: "a".repeat(64),
        daveNpub: "npub15eg9g6vzzgew594zwjusnct63ykjg3sj6vwej55dxg7kt5uhekgqwqta2p",
        daveVerifiedBalanceSats: 440,
        offerCardText: `Offer Card: +2 sats (${visibility})`,
        quote: {
          quoteId: "daveq_test_15015",
          sellerAccountId: "nostr:test",
          sellerPubkeyHex: "b".repeat(64),
          visibility,
          attribution: "npub",
          termsVersion: "2026-12-v1",
          termsSha256: "c".repeat(64),
          usageGrant: {
            modelTraining: true,
            rewardAndRouterTraining: true,
            internalEvaluationAndDistillation: true,
            publicDisplayOnOpenAgents: visibility === "public",
            publicDatasetRedistribution: visibility === "public",
            publicLicense: visibility === "public" ? "CC-BY-4.0" : null
          },
          prohibitions: [],
          perTraceOffers: bundles.map((b) => ({
            trajectoryId: b.valuation.trajectoryId,
            stepsDigest: b.valuation.stepsDigest,
            artifactSha256: b.valuation.artifactSha256,
            accepted: true,
            payoutSats: 2,
            provenance: "self_reported",
            scoreBreakdown: {
              outcomeScore: 0.45,
              recoveryScore: 0,
              complexityScore: 0.4,
              noveltyScore: 0,
              provenanceMultiplier: 0.5,
              visibilityMultiplier: visibility === "public" ? 1.25 : 1
            }
          })),
          totalPayoutSats: 2,
          expiresAtMs: Date.now() + 300_000,
          brokerSignature: "d".repeat(64)
        }
      }),
      deliver: async ({ pending }) => {
        deliverCount += 1
        return {
          agreementEventId: "e".repeat(64),
          receipt: {
            purchaseId: "spark-xfer-15015",
            quoteId: pending.quoteId,
            status: "settled",
            visibility: pending.visibility,
            acceptedTraceCount: pending.traceCount,
            settledSats: pending.totalPayoutSats,
            idempotencyUuid: "11111111-1111-5111-8111-111111111111",
            paymentHash: "f".repeat(64),
            paymentPreimage: "0".repeat(64),
            sparkTransferId: "spark-tx-15015",
            buyerAgentNpub: pending.daveNpub,
            agreementEventId: "e".repeat(64),
            publicTraceIds: [],
            settledAtMs: Date.now()
          }
        }
      }
    }
  }
}

describe("Issue #15015: earn sell CLI subcommand (dry-run & --yes confirm)", () => {
  it("documents earn sell in --help", async () => {
    let stdout = ""
    const code = await runEarnCli(["--help"], { stdout: (c) => (stdout += c) })
    expect(code).toBe(0)
    expect(stdout).toContain("sell")
    expect(stdout).toContain("--dry-run")
    expect(stdout).toContain("--yes")
  })

  it("stages a Dave quote without settling when --yes is omitted or --dry-run is set, then settles on --yes --json", async () => {
    const homeDir = makeTmpDir()
    const traceSellerDir = path.join(homeDir, ".openagents", "trace-seller")
    const sessDir = path.join(homeDir, ".openagents", "psionic-code", "sessions")
    writeNativeEligibleSession(homeDir)

    const { adapter, getDeliverCount } = makeFakeDaveAdapter()

    // 1. Dry-run stages quote, does NOT call deliver
    let dryOut = ""
    const dryCode = await runEarnCli(["sell", "--visibility", "public", "--dry-run", "--json"], {
      homeDir,
      traceSellerDir,
      sessionDirs: [sessDir],
      customDaveAdapter: adapter,
      stdout: (c) => (dryOut += c)
    })
    expect(dryCode).toBe(0)
    const dryParsed = JSON.parse(dryOut) as Record<string, unknown>
    expect(dryParsed["ok"]).toBe(true)
    expect(dryParsed["settled"]).toBe(false)
    expect(dryParsed["awaitingConfirmation"]).toBe(true)
    expect(dryParsed["totalPayoutSats"]).toBe(2)
    expect(dryParsed["visibility"]).toBe("public")
    expect(getDeliverCount()).toBe(0)

    // 2. Confirm with --yes settles and writes receipt to earn history
    let yesOut = ""
    const yesCode = await runEarnCli(["sell", "--visibility", "public", "--yes", "--json"], {
      homeDir,
      traceSellerDir,
      sessionDirs: [sessDir],
      customDaveAdapter: adapter,
      stdout: (c) => (yesOut += c)
    })
    expect(yesCode).toBe(0)
    const yesParsed = JSON.parse(yesOut) as Record<string, unknown>
    expect(yesParsed["ok"]).toBe(true)
    expect(yesParsed["settled"]).toBe(true)
    expect(yesParsed["settledSats"]).toBe(2)
    expect(yesParsed["sparkTransferId"]).toBe("spark-tx-15015")
    expect(getDeliverCount()).toBe(1)

    // 3. History immediately reflects the settled receipt
    let histOut = ""
    const histCode = await runEarnCli(["history", "--json"], {
      homeDir,
      traceSellerDir,
      stdout: (c) => (histOut += c)
    })
    expect(histCode).toBe(0)
    const histParsed = JSON.parse(histOut) as { stats: { settledTraceCount: number; totalEarnedSats: number } }
    expect(histParsed.stats.settledTraceCount).toBe(1)
    expect(histParsed.stats.totalEarnedSats).toBe(2)
  })
})
