import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  invalidateEarnUnsoldScanCache,
  type CustomDaveAdapter
} from "../src/earn/earnTools.ts"
import { runEarnCli } from "../src/modes/earnCli.ts"

const tmpDirs: Array<string> = []

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

afterEach(() => {
  invalidateEarnUnsoldScanCache()
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function buildHermesJsonl(opts: { readonly includeTimestamps: boolean; readonly tag: string }): string {
  const ts = (offsetSec: number): Record<string, string> =>
    opts.includeTimestamps
      ? { timestamp: new Date(Date.UTC(2026, 11, 22, 12, 0, offsetSec)).toISOString() }
      : {}
  return (
    [
      JSON.stringify({
        ...ts(0),
        role: "user",
        content: `Fix bug in /Users/alice/repo/${opts.tag}.ts and verify tests`
      }),
      JSON.stringify({
        ...ts(5),
        role: "assistant",
        model: "hermes-4",
        content: "",
        tool_calls: [
          {
            id: "tc_1",
            function: { name: "read", arguments: JSON.stringify({ path: `/Users/alice/repo/${opts.tag}.ts` }) }
          }
        ]
      }),
      JSON.stringify({
        ...ts(8),
        role: "tool",
        tool_call_id: "tc_1",
        content: `export const val = "${opts.tag}"`
      }),
      JSON.stringify({
        ...ts(12),
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "tc_2",
            function: {
              name: "edit",
              arguments: JSON.stringify({ path: `/Users/alice/repo/${opts.tag}.ts`, content: "export const val = 2" })
            }
          }
        ]
      }),
      JSON.stringify({
        ...ts(15),
        role: "tool",
        tool_call_id: "tc_2",
        content: "Applied 1 edit"
      }),
      JSON.stringify({
        ...ts(18),
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "tc_3",
            function: { name: "bash", arguments: JSON.stringify({ command: "pnpm test" }) }
          }
        ]
      }),
      JSON.stringify({
        ...ts(22),
        role: "tool",
        tool_call_id: "tc_3",
        content: "PASS 10/10"
      }),
      JSON.stringify({
        ...ts(25),
        role: "assistant",
        content: `Fixed ${opts.tag}.ts and verified all tests pass.`
      })
    ].join("\n") + "\n"
  )
}

function makeDaveAdapter(mode: "accept" | "reject_all"): {
  readonly adapter: CustomDaveAdapter
  readonly getDeliverCount: () => number
} {
  let deliverCount = 0
  return {
    getDeliverCount: () => deliverCount,
    adapter: {
      negotiate: async ({ bundles, visibility }) => {
        const accept = mode === "accept"
        const perTraceOffers = bundles.map((b) => ({
          trajectoryId: b.valuation.trajectoryId,
          stepsDigest: b.valuation.stepsDigest,
          artifactSha256: b.valuation.artifactSha256,
          accepted: accept,
          payoutSats: accept ? 7 : 0,
          provenance: "self_reported" as const,
          ...(accept ? {} : { rejectionReason: "already_sold" }),
          scoreBreakdown: {
            outcomeScore: 0.5,
            recoveryScore: 0,
            complexityScore: 0.4,
            noveltyScore: 0,
            provenanceMultiplier: 0.5,
            visibilityMultiplier: visibility === "public" ? 1.25 : 1
          }
        }))
        const totalPayoutSats = perTraceOffers.reduce((sum, o) => sum + o.payoutSats, 0)
        return {
          davePubkeyHex: "a".repeat(64),
          daveNpub: "npub15eg9g6vzzgew594zwjusnct63ykjg3sj6vwej55dxg7kt5uhekgqwqta2p",
          daveVerifiedBalanceSats: 500,
          offerCardText: accept
            ? `Offer Card: +${totalPayoutSats} sats (${visibility})`
            : `Traces Accepted: 0/${bundles.length} (0 sats)`,
          quote: {
            quoteId: `daveq_15032_${mode}`,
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
            perTraceOffers,
            totalPayoutSats,
            expiresAtMs: Date.now() + 300_000,
            brokerSignature: "d".repeat(64)
          }
        }
      },
      deliver: async ({ pending }) => {
        deliverCount += 1
        return {
          agreementEventId: "e".repeat(64),
          receipt: {
            purchaseId: `spark-xfer-15032-${deliverCount}`,
            quoteId: pending.quoteId,
            status: "settled",
            visibility: pending.visibility,
            acceptedTraceCount: pending.traceCount,
            settledSats: pending.totalPayoutSats,
            idempotencyUuid: "22222222-2222-5222-8222-222222222222",
            paymentHash: "f".repeat(64),
            paymentPreimage: "0".repeat(64),
            sparkTransferId: `spark-tx-15032-${deliverCount}`,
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

describe("Issue #15032 — deterministic Hermes trajectoryId/timestamps, post-sale exclusion, and 0-accepted-traces rejection", () => {
  for (const includeTimestamps of [true, false]) {
    const label = includeTimestamps ? "timestamped (Case A)" : "timestamp-less (Case B)"

    it(`deduplicates earn import copy, matches earn status 1:1, and excludes both original + imported copy after earn sell --yes for ${label} Hermes JSONL`, async () => {
      const homeDir = makeTmpDir("oa-15032-home-")
      const traceSellerDir = path.join(homeDir, ".openagents", "trace-seller")
      const sessionsDir = path.join(homeDir, ".openagents", "psionic-code", "sessions")
      const importSrcDir = makeTmpDir("oa-15032-import-src-")
      fs.mkdirSync(sessionsDir, { recursive: true })

      const content = buildHermesJsonl({
        includeTimestamps,
        tag: includeTimestamps ? "case-a-ts" : "case-b-nots"
      })
      const origPath = path.join(sessionsDir, "hermes-session.jsonl")
      const copyPath = path.join(importSrcDir, "hermes-session.jsonl")
      fs.writeFileSync(origPath, content, "utf8")
      fs.writeFileSync(copyPath, content, "utf8")

      // 1. Run `earn import` on the copied file -> writes into `~/.openagents/exports/imported/`
      let impOut = ""
      const impCode = await runEarnCli(["import", importSrcDir, "--json"], {
        homeDir,
        traceSellerDir,
        stdout: (c) => (impOut += c),
        stderr: () => {}
      })
      expect(impCode).toBe(0)
      const impJson = JSON.parse(impOut) as { ok: boolean; imported: ReadonlyArray<{ outputPath: string }> }
      expect(impJson.ok).toBe(true)
      expect(impJson.imported).toHaveLength(1)
      expect(fs.existsSync(impJson.imported[0]!.outputPath)).toBe(true)

      // 2. Scan twice (invalidating cache between scans) -> count: 1 and identical deterministic trajectoryId
      let scanOut1 = ""
      const scanCode1 = await runEarnCli(["scan", "--json"], {
        homeDir,
        traceSellerDir,
        stdout: (c) => (scanOut1 += c),
        stderr: () => {}
      })
      expect(scanCode1).toBe(0)
      const scan1 = JSON.parse(scanOut1) as {
        count: number
        traces: ReadonlyArray<{ trajectoryId: string; sourceHarness: string; filePath: string }>
      }
      expect(scan1.count).toBe(1)
      expect(scan1.traces[0]!.sourceHarness).toBe("hermes")
      expect(scan1.traces[0]!.trajectoryId).toMatch(/^hermes_[0-9a-f]{20}$/)

      invalidateEarnUnsoldScanCache()
      let scanOut2 = ""
      const scanCode2 = await runEarnCli(["scan", "--json"], {
        homeDir,
        traceSellerDir,
        stdout: (c) => (scanOut2 += c),
        stderr: () => {}
      })
      expect(scanCode2).toBe(0)
      const scan2 = JSON.parse(scanOut2) as typeof scan1
      expect(scan2.count).toBe(1)
      expect(scan2.traces[0]!.trajectoryId).toBe(scan1.traces[0]!.trajectoryId)

      // 3. `earn status --json` agrees 1:1 with `earn scan --json`
      let statusOut1 = ""
      const statusCode1 = await runEarnCli(["status", "--json"], {
        homeDir,
        traceSellerDir,
        stdout: (c) => (statusOut1 += c),
        stderr: () => {}
      })
      expect(statusCode1).toBe(0)
      const status1 = JSON.parse(statusOut1) as { unsoldEligibleCount: number }
      expect(status1.unsoldEligibleCount).toBe(1)

      // 4. Settle via `earn sell --yes --json`
      const { adapter, getDeliverCount } = makeDaveAdapter("accept")
      let sellOut = ""
      const sellCode = await runEarnCli(["sell", "--visibility", "private", "--yes", "--json"], {
        homeDir,
        traceSellerDir,
        customDaveAdapter: adapter,
        stdout: (c) => (sellOut += c),
        stderr: () => {}
      })
      expect(sellCode).toBe(0)
      const sellJson = JSON.parse(sellOut) as { ok: boolean; settled: boolean; settledSats: number }
      expect(sellJson.ok).toBe(true)
      expect(sellJson.settled).toBe(true)
      expect(sellJson.settledSats).toBe(7)
      expect(getDeliverCount()).toBe(1)

      // 5. Both original AND imported copy remain on disk, yet `earn scan` and `earn status` MUST report 0!
      expect(fs.existsSync(origPath)).toBe(true)
      expect(fs.existsSync(impJson.imported[0]!.outputPath)).toBe(true)

      invalidateEarnUnsoldScanCache()
      let scanAfterOut = ""
      const scanAfterCode = await runEarnCli(["scan", "--json"], {
        homeDir,
        traceSellerDir,
        stdout: (c) => (scanAfterOut += c),
        stderr: () => {}
      })
      expect(scanAfterCode).toBe(0)
      const scanAfter = JSON.parse(scanAfterOut) as { count: number; traces: ReadonlyArray<unknown> }
      expect(scanAfter.count).toBe(0)
      expect(scanAfter.traces).toHaveLength(0)

      let statusAfterOut = ""
      const statusAfterCode = await runEarnCli(["status", "--json"], {
        homeDir,
        traceSellerDir,
        stdout: (c) => (statusAfterOut += c),
        stderr: () => {}
      })
      expect(statusAfterCode).toBe(0)
      const statusAfter = JSON.parse(statusAfterOut) as { unsoldEligibleCount: number }
      expect(statusAfter.unsoldEligibleCount).toBe(0)
    })
  }

  it("fails cleanly with ok: false and code: no_accepted_traces on earn sell --dry-run and --yes when Dave accepts 0 traces", async () => {
    const homeDir = makeTmpDir("oa-15032-zero-quote-")
    const traceSellerDir = path.join(homeDir, ".openagents", "trace-seller")
    const sessionsDir = path.join(homeDir, ".openagents", "psionic-code", "sessions")
    fs.mkdirSync(sessionsDir, { recursive: true })
    fs.writeFileSync(
      path.join(sessionsDir, "already-sold-on-dave.jsonl"),
      buildHermesJsonl({ includeTimestamps: true, tag: "zero-quote" }),
      "utf8"
    )

    const { adapter, getDeliverCount } = makeDaveAdapter("reject_all")

    // Dry-run must fail cleanly (exit 1, ok: false, code: "no_accepted_traces") — never offer +₿ 0 sats
    let dryOut = ""
    const dryCode = await runEarnCli(["sell", "--dry-run", "--json"], {
      homeDir,
      traceSellerDir,
      customDaveAdapter: adapter,
      stdout: (c) => (dryOut += c),
      stderr: () => {}
    })
    expect(dryCode).toBe(1)
    const dryJson = JSON.parse(dryOut) as Record<string, unknown>
    expect(dryJson["ok"]).toBe(false)
    expect(dryJson["code"]).toBe("no_accepted_traces")
    expect(String(dryJson["error"])).toContain("0/1")
    expect(String(dryJson["error"])).toContain("already_sold")
    expect(dryJson["awaitingConfirmation"]).toBeUndefined()
    expect(dryJson["nextStep"]).toBeUndefined()
    expect(getDeliverCount()).toBe(0)

    // `--yes` must also fail cleanly and never deliver
    let yesOut = ""
    const yesCode = await runEarnCli(["sell", "--yes", "--json"], {
      homeDir,
      traceSellerDir,
      customDaveAdapter: adapter,
      stdout: (c) => (yesOut += c),
      stderr: () => {}
    })
    expect(yesCode).toBe(1)
    const yesJson = JSON.parse(yesOut) as Record<string, unknown>
    expect(yesJson["ok"]).toBe(false)
    expect(yesJson["code"]).toBe("no_accepted_traces")
    expect(getDeliverCount()).toBe(0)
  })
})
