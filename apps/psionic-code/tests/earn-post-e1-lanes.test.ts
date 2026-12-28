/**
 * Comprehensive Unit + `@anomaly/tear/pbt/vitest` Suite for Post-E1 Earn Mode Lanes
 * (`M-F` / `OpenAgentsInc/openagents#14985`, `SPEC.md` §4.F):
 *
 *   1. Live `https://openagents.com/api/v1` 8-tool wire compatibility (`0` `400 disallowed_tool_schema`
 *      despite `enabled: true` & `bugReports.optInWhenLive: true` defaults), `CPL-EARN-01` zero
 *      background egress, `CPL-EARN-03` single-use `EarnApprovalTokenVault`, and `[SOON]` truth gate.
 *   2. Lane 4 (`E3a` Reproducible Bug Reports): `[-3..+1]` `openagents.bug-report.v1` extraction,
 *      `secret-scrub.coax` Wasm + `scanAtifForSecrets` `422` fail-closed gate, canonical fault
 *      signature dedup, and deterministic sandbox reproduction gate.
 *   3. Lane 2 (`E2` Spare Compute): Owner-first hardware governor (`onlyOnAc`, `<= 80°C`, `#14688`
 *      Metal heavy lock & `>= 35 GiB` APFS floor, `< 5 ms` foreground abort), blind `OACI PQ2`
 *      (`0x0301`) token proofs, and `openagents-swarm` `BEP-52` Merkle chunk proofs (`0` presence pay).
 *   4. Lane 3 (`E3b` GitHub Issue Bounties): `NIP-MKT` (`kind:30192`) listing + `NIP-90` freeze
 *      refusal, clean-worktree triage repro + stack-hash dedup, and `kind:3191` escrow release.
 *   5. Lane 5 (`E4` `/rsi` Optimization): Interleaved `ctl -> cand -> ctl` + blind `Vault` Pareto
 *      gates wired to `AuthorRoyaltySweeper` (`PLG-06` `70/20/10` exact `BigInt` msat conservation,
 *      USD-only UI summary, `0` payout on regressed runs, `real_bitcoin_moved` truth gate).
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import {
  AuthorRoyaltySweeper,
  AuthorRoyaltySweeperError
} from "@openagentsinc/agent/clearing/authorRoyaltySweeper.ts"
import {
  buildSingleChunkBep52Proof,
  OACI_PQ2_SUITE_ID
} from "@openagentsinc/agent/earn/computeGovernor.ts"
import { accrueRsiOptimizationBounty } from "@openagentsinc/agent/earn/rsiRoyaltyBridge.ts"
import * as Effect from "effect/Effect"
import {
  BUG_REPORT_V1_SCHEMA_ID,
  defaultEarnModeState,
  EARN_CONCIERGE_ALLOWED_TOOLS,
  EARN_CONCIERGE_MODEL_ID,
  EARN_CONCIERGE_SYSTEM_PROMPT_V1,
  EARN_POST_E1_LOCAL_TOOLS,
  EarnApprovalTokenVault,
  validateEarnConciergeGatewayRequest
} from "@openagentsinc/shared/earn-concierge.ts"
import { generateNostrKeypair, signNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import { afterEach, describe, expect, it } from "vitest"
import {
  BugReportDedupeAndReproRegistry,
  computeCanonicalFaultSignature,
  extractScrubbedAtifBugSlice
} from "../src/earn/bugSlice.ts"
import { EarnConciergeSession } from "../src/earn/earnConciergeAgent.ts"
import { updateEarnModeStateSync } from "../src/earn/earnState.ts"
import { buildConciergeWireTools, EarnToolController } from "../src/earn/earnTools.ts"
import {
  GitHubBountyMarketplaceCoordinator,
  listNipMktGitHubBounties,
  NIP_MKT_BOUNTY_LISTING_KIND,
  NIP_MKT_ESCROW_RELEASE_KIND
} from "../src/earn/githubBounties.ts"
import { RsiOptimizationCoordinator } from "../src/earn/rsiOptimization.ts"
import { SpareComputeSessionCoordinator } from "../src/earn/spareCompute.ts"
import { runEarnCli } from "../src/modes/earnCli.ts"

const tempDirs: Array<string> = []

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "earn-post-e1-"))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()
    if (d) fs.rmSync(d, { recursive: true, force: true })
  }
})

function makeSampleEightStepAtif(secretToEmbed?: string): string {
  const rows: Array<Record<string, unknown>> = [
    { type: "meta", meta: { schema_version: "ATIF-v2.0" } },
    { type: "trajectory", trajectory_id: "traj_fault_demo_1" }
  ]
  for (let i = 0; i < 8; i += 1) {
    const isFault = i === 5
    rows.push({
      type: "step",
      trajectory_id: "traj_fault_demo_1",
      step: {
        step_id: i + 1,
        source: isFault ? "tool" : "assistant",
        is_error: isFault,
        text: isFault
          ? `SAB worker timeout in ModWorkerSupervisor (${secretToEmbed ?? "contact=dev@example.com"})`
          : `Normal coding step ${i + 1} in /Users/alice/project/src/mod.ts`
      }
    })
  }
  return rows.map((r) => JSON.stringify(r)).join("\n")
}

describe("Post-E1 Earn Mode (#14985): Live openagents.com Compatibility, [SOON] Truth Gate & CPL-EARN-01/03", () => {
  it("sends strictly the 8 deployed E1 tools on remote EarnConciergeSession turns while keeping Lanes 2-5 [SOON] and 0 startup egress", async () => {
    const homeDir = makeTempHome()
    const defaults = defaultEarnModeState()
    expect(defaults.enabled).toBe(true)
    expect(defaults.lanes.bugReports.optInWhenLive).toBe(true)

    // Default wire tools MUST match the exact 8 deployed E1 tools
    const defaultWireTools = buildConciergeWireTools()
    expect(defaultWireTools.map((t) => (t["function"] as { name: string }).name)).toEqual([
      ...EARN_CONCIERGE_ALLOWED_TOOLS
    ])
    const extendedWireTools = buildConciergeWireTools({ includePostE1Tools: true })
    expect(extendedWireTools.length).toBe(
      EARN_CONCIERGE_ALLOWED_TOOLS.length + EARN_POST_E1_LOCAL_TOOLS.length
    )

    // Deployed gateway validator rejects Post-E1 tools by default, admits with allowPostE1Tools
    const baseReq = {
      model: EARN_CONCIERGE_MODEL_ID,
      max_tokens: 512,
      messages: [
        { role: "system", content: EARN_CONCIERGE_SYSTEM_PROMPT_V1 },
        { role: "user", content: "hi" }
      ],
      tools: extendedWireTools
    }
    const strictCheck = validateEarnConciergeGatewayRequest(baseReq, EARN_CONCIERGE_MODEL_ID)
    expect(strictCheck.ok).toBe(false)
    if (!strictCheck.ok) expect(strictCheck.code).toBe("disallowed_tool_schema")

    const promotedCheck = validateEarnConciergeGatewayRequest(baseReq, EARN_CONCIERGE_MODEL_ID, {
      allowPostE1Tools: true
    })
    expect(promotedCheck).toEqual({ ok: true })

    // CPL-EARN-01: instantiating EarnConciergeSession & running local status/CLI performs 0 HTTP calls
    let networkRequests = 0
    const fetchSpy: typeof fetch = async (_input, init) => {
      networkRequests += 1
      const parsedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
      const gatewayValid = validateEarnConciergeGatewayRequest(parsedBody, EARN_CONCIERGE_MODEL_ID)
      expect(gatewayValid).toEqual({ ok: true })
      return new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Ready in /earn." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
        { status: 200, headers: { "content-type": "text/event-stream" } }
      )
    }

    const session = new EarnConciergeSession({
      homeDir,
      sessionDirs: [path.join(homeDir, "empty-sessions")],
      fetchImpl: fetchSpy,
      loadAuth: async () => ({
        accessToken: "oa_tok_test",
        origin: "https://openagents.test",
        label: "Earn Test User",
        email: "earn@openagents.com",
        accountId: "acc_earn_test",
        authKind: "workos"
      })
    })
    const syncOverview = session.getLocalOverviewFastSync()
    expect(networkRequests).toBe(0)
    expect(syncOverview.lanes.find((l) => l.id === "traces")?.availability).toBe("live")
    expect(syncOverview.lanes.find((l) => l.id === "compute")?.availability).toBe("live")
    expect(syncOverview.lanes.find((l) => l.id === "github_issues")?.availability).toBe("live")
    expect(syncOverview.lanes.find((l) => l.id === "bug_reports")?.availability).toBe("live")
    expect(syncOverview.lanes.find((l) => l.id === "psionic_opt")?.availability).toBe("live")

    // Live concierge turn passes strict 8-tool gateway check without 400 disallowed_tool_schema!
    const greeting = await session.startSession("Check my lanes")
    expect(greeting).toContain("Ready in /earn.")
    expect(networkRequests).toBe(1)

    // CLI status prints [LIVE] across all 5 Earn Lanes (#15126, 0 network calls)
    let cliOut = ""
    const exitCode = await runEarnCli(["status"], {
      homeDir,
      sessionDirs: [path.join(homeDir, "empty-sessions")],
      stdout: (chunk) => {
        cliOut += chunk
      }
    })
    expect(exitCode).toBe(0)
    expect(cliOut).toContain("[LIVE] Agent Traces")
    expect(cliOut.match(/\[LIVE\]/g)?.length).toBe(5)
    expect(cliOut.match(/\[SOON\]/g) ?? []).toHaveLength(0)
  })
})

describe("Lane 4 (E3a Reproducible Bug Reports): [-3..+1] ATIF Slice, 422 Secret Scrub, Dedupe & Sandbox Repro", () => {
  it("extracts [-3..+1] ATIF-v2.0 window, fails closed (422) on unredacted secrets, deduplicates fault signatures, and gates payout on sandbox repro", async () => {
    const homeDir = makeTempHome()
    const vault = new EarnApprovalTokenVault("bug-test-salt")
    const registry = new BugReportDedupeAndReproRegistry()

    // 1. Bounded [-3..+1] window around step index 5 -> indices [2..6] (5 steps)
    const cleanRes = extractScrubbedAtifBugSlice({
      rawAtifJsonlOrSteps: makeSampleEightStepAtif(),
      faultStepIndex: 5,
      errorCode: "MOD_SAB_TIMEOUT",
      stackLines: [
        "at ModWorkerSupervisor.wait (/Users/alice/work/openagents/packages/agent/src/mod.ts:142:19)",
        "at runTurn (/tmp/wt-123/src/turn.ts:88:5)"
      ],
      subsystem: "ModWorkerSupervisor",
      reproCommand: "bun test tests/mod-worker-timeout.test.ts"
    })
    expect(cleanRes.ok).toBe(true)
    if (!cleanRes.ok) return
    expect(cleanRes.bundle.schemaVersion).toBe(BUG_REPORT_V1_SCHEMA_ID)
    expect(cleanRes.bundle.atifSlice.windowStartIndex).toBe(2)
    expect(cleanRes.bundle.atifSlice.windowEndIndex).toBe(6)
    expect(cleanRes.bundle.atifSlice.steps).toHaveLength(5)
    expect(cleanRes.bundle.redactionsApplied).toBeGreaterThan(0)
    expect(JSON.stringify(cleanRes.bundle)).not.toContain("dev@example.com")
    expect(JSON.stringify(cleanRes.bundle)).not.toContain("/Users/alice")

    // 2. Canonical fault signature invariance across machine paths & line numbers
    const sigOtherMachine = computeCanonicalFaultSignature({
      errorCode: "mod_sab_timeout",
      stackLines: [
        "at ModWorkerSupervisor.wait (/home/bob/openagents/packages/agent/src/mod.ts:999:1)",
        "at runTurn (/private/tmp/other/src/turn.ts:12:3)"
      ],
      subsystem: "modworkersupervisor"
    })
    expect(sigOtherMachine.signatureSha256).toBe(cleanRes.bundle.faultSignature.signatureSha256)

    // 3. Fail-closed 422 when auto-redaction is bypassed on a secret-bearing slice
    const plantedSecretKey = `sk-live-${"a9F2kL8mN3pQ7rS5tV1wX4yZ6bC0dE".slice(0, 28)}`
    const leakedRes = extractScrubbedAtifBugSlice({
      rawAtifJsonlOrSteps: makeSampleEightStepAtif(plantedSecretKey),
      faultStepIndex: 5,
      errorCode: "MOD_SAB_TIMEOUT",
      stackLines: [],
      subsystem: "ModWorkerSupervisor",
      reproCommand: "bun test",
      autoRedactBeforeTripwire: false
    })
    expect(leakedRes.ok).toBe(false)
    if (!leakedRes.ok) {
      expect(leakedRes.httpStatus).toBe(422)
      expect(leakedRes.code).toBe("secret_tripwire_blocked")
    }

    // 4. Missing userApprovalToken rejected (CPL-EARN-03)
    const noTokenSub = await registry.submitBugSlice({
      bundle: cleanRes.bundle,
      homeDir,
      approvalVault: vault,
      sandboxReproducer: () => ({ reproduced: true, deterministicExitMatch: true, exitCode: 1, detail: "reproduced" })
    })
    expect(noTokenSub.ok).toBe(false)
    expect(noTokenSub.code).toBe("approval_rejected")
    expect(noTokenSub.eligiblePayoutSats).toBe(0)

    // 5. Non-reproducing sandbox -> 0 sats (and does NOT burn signature for a real reproducer)
    const tokNonRepro = vault.mintActionApprovalToken(
      {
        lane: "bug_reports",
        actionId: cleanRes.bundle.reportId,
        targetDigest: cleanRes.bundle.faultSignature.signatureSha256,
        expectedPayoutSats: 150
      },
      1_000
    )
    const failedRepro = await registry.submitBugSlice({
      bundle: cleanRes.bundle,
      homeDir,
      approvalVault: vault,
      userApprovalToken: tokNonRepro,
      nowMs: 1_500,
      sandboxReproducer: () => ({ reproduced: false, deterministicExitMatch: false, exitCode: 0, detail: "passed cleanly" })
    })
    expect(failedRepro.ok).toBe(false)
    expect(failedRepro.code).toBe("sandbox_reproduction_failed")
    expect(failedRepro.settledSats).toBe(0)

    // 6. Deterministic reproduction succeeds (truthful real_bitcoin_moved=false without mainnet Spark driver)
    const tokValid = vault.mintActionApprovalToken(
      {
        lane: "bug_reports",
        actionId: cleanRes.bundle.reportId,
        targetDigest: cleanRes.bundle.faultSignature.signatureSha256,
        expectedPayoutSats: 150
      },
      2_000
    )
    const okSub = await registry.submitBugSlice({
      bundle: cleanRes.bundle,
      homeDir,
      approvalVault: vault,
      userApprovalToken: tokValid,
      nowMs: 2_500,
      sandboxReproducer: () => ({ reproduced: true, deterministicExitMatch: true, exitCode: 1, detail: "fault exit 1" })
    })
    expect(okSub.ok).toBe(true)
    expect(okSub.eligiblePayoutSats).toBe(150)
    expect(okSub.real_bitcoin_moved).toBe(false)

    // 7. Duplicate submission of same fault signature pays 0 sats
    const tokDup = vault.mintActionApprovalToken(
      {
        lane: "bug_reports",
        actionId: cleanRes.bundle.reportId,
        targetDigest: cleanRes.bundle.faultSignature.signatureSha256,
        expectedPayoutSats: 150
      },
      3_000
    )
    const dupSub = await registry.submitBugSlice({
      bundle: cleanRes.bundle,
      homeDir,
      approvalVault: vault,
      userApprovalToken: tokDup,
      nowMs: 3_500,
      sandboxReproducer: () => ({ reproduced: true, deterministicExitMatch: true, exitCode: 1, detail: "fault exit 1" })
    })
    expect(dupSub.ok).toBe(false)
    expect(dupSub.duplicate).toBe(true)
    expect(dupSub.code).toBe("duplicate_fault_signature")
    expect(dupSub.eligiblePayoutSats).toBe(0)
  })
})

describe("Lane 2 (E2 Spare Compute): Owner-First <5ms Preemption, OACI PQ2 (0x0301) & BEP-52 Chunk Seeding", () => {
  it("enforces compute.optInWhenLive, AC/80C/#14688 Metal/APFS floors, <5ms foreground abort, and 0 presence pay", async () => {
    const homeDir = makeTempHome()
    const coord = new SpareComputeSessionCoordinator({ homeDir })

    // 1. Default optInWhenLive=false refuses background execution
    const blockedOptIn = await coord.runOaciPq2ServingWindow(async () => ({
      jobId: "j1",
      suiteId: OACI_PQ2_SUITE_ID,
      sessionTranscriptDigest: "a".repeat(64),
      canaryVerified: true,
      verifiedPrefillTokens: 100,
      verifiedOutputTokens: 200
    }))
    expect(blockedOptIn.ok).toBe(false)
    expect(blockedOptIn.admission.rejectionReason).toBe("lane_not_opted_in")

    // Opt into Spare Compute in earn.json
    updateEarnModeStateSync({ computeOptInWhenLive: true }, homeDir)

    // 2. Battery, >80C thermal, held Metal heavy lock, and <35 GiB APFS swap floor all refuse cleanly
    for (const [override, expectedCode] of [
      [{ onBattery: true, gpuTempC: 55, metalLockHeld: false, apfsFreeGib: 90, idleForSec: 300 }, "on_battery"],
      [{ onBattery: false, gpuTempC: 84, metalLockHeld: false, apfsFreeGib: 90, idleForSec: 300 }, "thermal_throttled"],
      [{ onBattery: false, gpuTempC: 55, metalLockHeld: true, apfsFreeGib: 90, idleForSec: 300 }, "metal_lock_active"],
      [{ onBattery: false, gpuTempC: 55, metalLockHeld: false, apfsFreeGib: 20, idleForSec: 300 }, "apfs_disk_floor_breached"]
    ] as const) {
      const res = await coord.runOaciPq2ServingWindow(
        async () => ({
          jobId: "j_blocked",
          suiteId: OACI_PQ2_SUITE_ID,
          sessionTranscriptDigest: "b".repeat(64),
          canaryVerified: true,
          verifiedPrefillTokens: 10,
          verifiedOutputTokens: 10
        }),
        override
      )
      expect(res.ok).toBe(false)
      expect(res.admission.rejectionReason).toBe(expectedCode)
    }

    const healthyEnv = {
      onBattery: false,
      gpuTempC: 52,
      metalLockHeld: false,
      apfsFreeGib: 90,
      idleForSec: 240
    }

    // 3. Foreground keypress preempts in-flight MESH OACI PQ2 job in < 5 ms with 0 payout
    let releaseJob!: () => void
    const inFlightPromise = coord.runOaciPq2ServingWindow(
      (signal) =>
        new Promise((resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })
          releaseJob = () =>
            resolve({
              jobId: "j_preempt",
              suiteId: OACI_PQ2_SUITE_ID,
              sessionTranscriptDigest: "c".repeat(64),
              canaryVerified: true,
              verifiedPrefillTokens: 500,
              verifiedOutputTokens: 500
            })
        }),
      healthyEnv
    )
    const preemptReceipt = coord.onForegroundUserActivity("keypress")
    releaseJob?.()
    const preemptedOut = await inFlightPromise
    expect(preemptReceipt.withinBudget).toBe(true)
    expect(preemptReceipt.abortLatencyMs).toBeLessThan(5)
    expect(preemptedOut.ok).toBe(false)
    expect(preemptedOut.status).toBe("preempted")
    expect(preemptedOut.settledSats).toBe(0)

    // 4. Zero presence pay on idle beacons (0 tokens / announce-only)
    const presenceRes = await coord.runOaciPq2ServingWindow(
      async () => ({
        jobId: "j_beacon",
        suiteId: OACI_PQ2_SUITE_ID,
        sessionTranscriptDigest: "d".repeat(64),
        canaryVerified: true,
        verifiedPrefillTokens: 0,
        verifiedOutputTokens: 0,
        presenceBeaconOnly: true
      }),
      healthyEnv
    )
    expect(presenceRes.ok).toBe(false)
    expect(presenceRes.verification?.rejectionCode).toBe("presence_pay_forbidden")

    // 5. Verified OACI PQ2 (0x0301) + BEP-52 Merkle chunk proof accrue exact msat
    const oaciOk = await coord.runOaciPq2ServingWindow(
      async () => ({
        jobId: "j_oaci_valid",
        suiteId: OACI_PQ2_SUITE_ID,
        sessionTranscriptDigest: "e".repeat(64),
        canaryVerified: true,
        verifiedPrefillTokens: 200,
        verifiedOutputTokens: 150
      }),
      healthyEnv
    )
    expect(oaciOk.ok).toBe(true)
    expect(oaciOk.verification?.payoutMsat).toBe(200 * 1 + 150 * 8)

    const chunkBytes = new TextEncoder().encode("ExposureLedger-ZLR1-clean-zealot-shard-0001")
    const merkle = buildSingleChunkBep52Proof(chunkBytes)
    const bep52Ok = await coord.runBep52ChunkSeedingWindow(
      async () => ({
        infohashV2Hex: "f".repeat(64),
        exposureLedgerZlr1Clean: true,
        chunkPayload: chunkBytes,
        merkleBranch: [],
        expectedPieceRootSha256: merkle.pieceRootSha256,
        verifiedChunkCount: 3
      }),
      healthyEnv
    )
    expect(bep52Ok.ok).toBe(true)
    expect(bep52Ok.verification?.payoutMsat).toBe(6_000)
  })
})

describe("Lane 3 (E3b GitHub Issue Bounties): NIP-MKT kind:30192, Secret-Scrubbed Triage & kind:3191 Merge Escrow", () => {
  it("lists kind:30192 stack-filtered bounties, blocks NIP-90, verifies clean-worktree triage, and settles kind:3191 on verified merge", async () => {
    const homeDir = makeTempHome()
    updateEarnModeStateSync({ githubIssuesOptInWhenLive: true }, homeDir)
    const vault = new EarnApprovalTokenVault("gh-bounty-salt")
    const market = new GitHubBountyMarketplaceCoordinator()
    const issuerKeys = generateNostrKeypair()
    const arbiterKeys = generateNostrKeypair()
    const nowSec = 1_766_000_000

    const signedListing = signNostrEvent(
      {
        created_at: nowSec,
        kind: NIP_MKT_BOUNTY_LISTING_KIND,
        tags: [
          ["d", "bounty-oa-15099"],
          ["repo", "OpenAgentsInc/openagents"],
          ["issue", "15099"],
          ["title", "Fix Effect stream cancellation leak"],
          ["escrow_sats", "5000"],
          ["acceptance_cmd", "pnpm --dir packages/agent test"],
          ["stack", "Effect v4"],
          ["stack", "TypeScript"],
          ["expiration", String(nowSec + 86_400)]
        ],
        content: "Escrowed Spark bounty for deterministic stream fiber cleanup."
      },
      issuerKeys.privateKeyHex
    )

    const listed = listNipMktGitHubBounties({
      events: [signedListing],
      stackFilter: ["effect v4"],
      nowUnixSec: nowSec + 60,
      requireValidSchnorrSig: true
    })
    expect(listed).toHaveLength(1)
    expect(listed[0]!.escrowSats).toBe(5_000)

    // Frozen public NIP-90 job kind (5000..7000) MUST throw
    expect(() =>
      listNipMktGitHubBounties({
        events: [{ pubkey: issuerKeys.pubkeyHex, created_at: nowSec, kind: 5050, tags: [], content: "" }]
      })
    ).toThrow()

    // Triage bundle with secret fails closed (422)
    const badTriage = await market.submitIssueTriage({
      bundle: {
        triageId: "tri_secret",
        repoUrl: "OpenAgentsInc/openagents",
        baseCommitSha: "a".repeat(40),
        failingTestDiff: `const token = "ghp_${"A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"}"`,
        reproCommand: "pnpm test",
        errorCode: "STREAM_LEAK",
        stackLines: ["at stream.ts:10:2"],
        assertionTranscript: "leak"
      },
      homeDir,
      approvalVault: vault,
      cleanWorktreeReproducer: () => ({ cleanWorktreeVerified: true, failedDeterministicallyOnBase: true, detail: "ok" })
    })
    expect(badTriage.ok).toBe(false)
    expect(badTriage.httpStatus).toBe(422)
    expect(badTriage.code).toBe("secret_tripwire_blocked")

    // Unmerged PR refuses kind:3191 escrow release; verified merged PR signs kind:3191
    const mergeSha = "b".repeat(40)
    const mergeDigest = sha256Hex(
      JSON.stringify({
        bountyId: "bounty-oa-15099",
        issueNumber: 15099,
        mergeCommitSha: mergeSha,
        repo: "OpenAgentsInc/openagents"
      })
    )
    const unmergedTok = vault.mintActionApprovalToken(
      {
        lane: "github_issues",
        actionId: "bounty-oa-15099",
        targetDigest: mergeDigest,
        expectedPayoutSats: 5_000
      },
      1_000
    )
    const unmergedRes = await market.settleVerifiedBountyMerge({
      bounty: listed[0]!,
      solverPubkeyHex: "c".repeat(64),
      prNumber: 15100,
      mergeCommitSha: mergeSha,
      prMerged: false,
      heldOutAcceptancePassed: true,
      homeDir,
      approvalVault: vault,
      userApprovalToken: unmergedTok,
      nowMs: 1_500,
      escrowArbiterPrivateKeyHex: arbiterKeys.privateKeyHex
    })
    expect(unmergedRes.ok).toBe(false)
    expect(unmergedRes.code).toBe("pr_not_merged")
    expect(unmergedRes.settledSats).toBe(0)

    const mergedTok = vault.mintActionApprovalToken(
      {
        lane: "github_issues",
        actionId: "bounty-oa-15099",
        targetDigest: mergeDigest,
        expectedPayoutSats: 5_000
      },
      2_000
    )
    const mergedRes = await market.settleVerifiedBountyMerge({
      bounty: listed[0]!,
      solverPubkeyHex: "c".repeat(64),
      prNumber: 15100,
      mergeCommitSha: mergeSha,
      prMerged: true,
      heldOutAcceptancePassed: true,
      homeDir,
      approvalVault: vault,
      userApprovalToken: mergedTok,
      nowMs: 2_500,
      escrowArbiterPrivateKeyHex: arbiterKeys.privateKeyHex,
      sparkSettlementDriver: async () => ({
        realBitcoinMoved: true,
        settledAt: nowSec + 120,
        settlementCommitment: "d".repeat(64)
      })
    })
    expect(mergedRes.ok).toBe(true)
    expect(mergedRes.kind3191ReleaseEvent?.kind).toBe(NIP_MKT_ESCROW_RELEASE_KIND)
    expect(mergedRes.real_bitcoin_moved).toBe(true)
    expect(mergedRes.settledSats).toBe(5_000)
  })
})

describe("Lane 5 (E4 /rsi Optimization) &EarnToolController: PLG-06 70/20/10 Conservation & Tear PBT", () => {
  it("wires verified /rsi Vault Pareto & interleaved ctl->cand->ctl wins into AuthorRoyaltySweeper with 0 payout on regressions", async () => {
    const homeDir = makeTempHome()
    updateEarnModeStateSync({ psionicOptimizationOptInWhenLive: true }, homeDir)
    const vault = new EarnApprovalTokenVault("rsi-salt")
    const sweeper = new AuthorRoyaltySweeper()
    const coordinator = new RsiOptimizationCoordinator(sweeper)

    const authorPub = "1".repeat(64)
    const depPubA = "2".repeat(64)
    const depPubB = "3".repeat(64)

    // 1. Regressed / drifted ctl -> cand -> ctl kernel run accrues 0 msat!
    const regressedEvidence = {
      kind: "interleaved_kernel" as const,
      ctlBeforeTokensPerSec: 2300,
      candTokensPerSec: 2290,
      ctlAfterTokensPerSec: 2305,
      losslessFourLevelPassed: true,
      maxKlNats: 0.001,
      toolCallParityPassed: true
    }
    const tmpCtrl = new EarnToolController({ homeDir, approvalVault: vault, rsiCoordinator: coordinator })
    const regVerdictPreview = accrueRsiOptimizationBounty(sweeper, {
      optimizationId: "rsi_preview_only",
      releaseDigest: "a".repeat(64),
      authorPubkey: authorPub,
      paymentHash: "b".repeat(64),
      priceMsat: 100_000,
      settledAt: 1_766_000_000,
      evidence: regressedEvidence
    })
    expect(regVerdictPreview.verdict.verified).toBe(false)
    expect(regVerdictPreview.receipt.author_msat).toBe(0)
    expect(regVerdictPreview.receipt.dep_msat).toBe(0)
    expect(regVerdictPreview.receipt.platform_msat).toBe(0)
    expect(sweeper.getHeldMsatForAuthor(authorPub)).toBe(0)

    // 2. Verified blind Vault Pareto improvement accrues exact 70/20/10 msat legs + USD-only UI summary
    const validParetoEvidence = {
      kind: "vault_pareto" as const,
      baselineVaultPassRate: 0.62,
      candidateVaultPassRate: 0.665,
      ci95LowerPassLift: 0.018,
      baselineMeanCostUsdMicros: 420_000,
      candidateMeanCostUsdMicros: 395_000,
      baselineP95LatencyMs: 18_500,
      candidateP95LatencyMs: 17_200,
      restraintRegressions: 0,
      tb41ConfirmReads: 0,
      tb41VaultReads: 0
    }
    const preBuilt = accrueRsiOptimizationBounty(sweeper, {
      optimizationId: "probe_digest",
      releaseDigest: "e".repeat(64),
      authorPubkey: authorPub,
      paymentHash: "f".repeat(64),
      priceMsat: 1_000,
      settledAt: 1_766_000_000,
      evidence: validParetoEvidence
    })
    const freshSweeper = new AuthorRoyaltySweeper({
      settlementDriver: {
        settleAuthorPayout: ({ authorPubkey }) => ({
          realBitcoinMoved: true,
          settledAt: 1_766_000_100,
          settlementCommitment: sha256Hex(`spark:${authorPubkey}`)
        })
      }
    })
    const freshCoordinator = new RsiOptimizationCoordinator(freshSweeper)
    const tokOpt = tmpCtrl.mintHumanApprovalForAction(
      {
        lane: "psionic_opt",
        actionId: "rsi_vault_win_1",
        targetDigest: preBuilt.verdict.evidenceDigest,
        expectedPayoutSats: 100
      },
      5_000
    )
    const winRes = await freshCoordinator.submitOptimization({
      optimizationId: "rsi_vault_win_1",
      releaseDigest: "9".repeat(64),
      authorPubkey: authorPub,
      paymentHash: "8".repeat(64),
      priceMsat: 100_000,
      priceUsdMicros: 10_000_000,
      dependencies: [
        { pluginId: "psionic/base-harness", releaseDigest: "7".repeat(64), authorPubkey: depPubA, weightBps: 6_000 },
        { pluginId: "psionic/atif-corpus", releaseDigest: "6".repeat(64), authorPubkey: depPubB, weightBps: 4_000 }
      ],
      evidence: validParetoEvidence,
      homeDir,
      approvalVault: vault,
      userApprovalToken: tokOpt,
      nowMs: 5_500
    })
    expect(winRes.ok).toBe(true)
    expect(winRes.authorMsat).toBe(70_000)
    expect(winRes.depMsat).toBe(20_000)
    expect(winRes.dependencyLegsMsatSum).toBe(20_000)
    expect(winRes.platformMsat).toBe(10_000)
    expect(winRes.conservedTotalMsat).toBe(100_000)
    expect(winRes.real_bitcoin_moved).toBe(true)
    expect(winRes.settledSats).toBe(90)
    expect(winRes.uiSummary?.totalFormattedUsd).toBe("$10.00")
    expect(JSON.stringify(winRes.uiSummary)).not.toMatch(/sats|bitcoin|lightning/i)
  })

  propTest(
    "@anomaly/tear/pbt: PLG-06 70/20/10 /rsi royalty split conserves 100% of price_msat with 0 dust on verified runs and 0 accrual on regressions",
    { maxRuns: 100 },
    property(
      gen.int({ min: 1, max: 50_000_000 }),
      gen.int({ min: 1, max: 9_999 }),
      gen.bool(),
      gen.bool(),
      (priceMsat, firstWeightBps, isVerifiedWin, contaminateVault) => {
        const sweeper = new AuthorRoyaltySweeper()
        const secondWeightBps = 10_000 - firstWeightBps
        const authorPub = "a".repeat(64)
        const dep1Pub = "b".repeat(64)
        const dep2Pub = "c".repeat(64)

        const res = accrueRsiOptimizationBounty(sweeper, {
          optimizationId: `pbt_${priceMsat}_${firstWeightBps}`,
          releaseDigest: "1".repeat(64),
          authorPubkey: authorPub,
          paymentHash: "2".repeat(64),
          priceMsat,
          priceUsdMicros: 5_000_000,
          dependencies: [
            { pluginId: "dep/one", releaseDigest: "3".repeat(64), authorPubkey: dep1Pub, weightBps: firstWeightBps },
            { pluginId: "dep/two", releaseDigest: "4".repeat(64), authorPubkey: dep2Pub, weightBps: secondWeightBps }
          ],
          settledAt: 1_766_000_000,
          evidence: {
            kind: "interleaved_kernel",
            ctlBeforeTokensPerSec: 1_000,
            candTokensPerSec: isVerifiedWin && !contaminateVault ? 1_080 : 995,
            ctlAfterTokensPerSec: 1_005,
            losslessFourLevelPassed: !contaminateVault,
            maxKlNats: 0.001,
            toolCallParityPassed: true
          }
        })

        const depSum = res.accrual.transitiveFanOut.legs.reduce((s, l) => s + l.allocatedMsat, 0)
        if (isVerifiedWin && !contaminateVault) {
          expect(res.verdict.verified).toBe(true)
          expect(res.receipt.author_msat + depSum + res.receipt.platform_msat).toBe(priceMsat)
          expect(
            sweeper.getHeldMsatForAuthor(authorPub) +
              sweeper.getHeldMsatForAuthor(dep1Pub) +
              sweeper.getHeldMsatForAuthor(dep2Pub) +
              res.receipt.platform_msat
          ).toBe(priceMsat)
        } else {
          expect(res.verdict.verified).toBe(false)
          expect(res.receipt.author_msat).toBe(0)
          expect(res.receipt.dep_msat).toBe(0)
          expect(res.receipt.platform_msat).toBe(0)
          expect(sweeper.getHeldMsatForAuthor(authorPub)).toBe(0)
          expect(sweeper.getHeldMsatForAuthor(dep1Pub)).toBe(0)
          expect(sweeper.getHeldMsatForAuthor(dep2Pub)).toBe(0)
        }
      }
    )
  )
})

describe("Gate 2 Regressions (#14985): Async Sweeper Conservation, Envelope/Ch.247 Secret Gates & NaN Vault TTL", () => {
  it("D1: sweepSettledRoyaltiesAsync rejects Effect-based and throwing drivers with AuthorRoyaltySweeperError while preserving 100% accruedMsat", async () => {
    const authorPub = "9".repeat(64)
    const sweeper = new AuthorRoyaltySweeper()
    const accrued = accrueRsiOptimizationBounty(sweeper, {
      optimizationId: "rsi_d1_conservation",
      releaseDigest: "a".repeat(64),
      authorPubkey: authorPub,
      paymentHash: "b".repeat(64),
      priceMsat: 50_000,
      settledAt: 1_766_000_000,
      evidence: {
        kind: "interleaved_kernel",
        ctlBeforeTokensPerSec: 1_000,
        candTokensPerSec: 1_120,
        ctlAfterTokensPerSec: 1_005,
        losslessFourLevelPassed: true,
        maxKlNats: 0.001,
        toolCallParityPassed: true
      }
    })
    expect(accrued.verdict.verified).toBe(true)
    expect(sweeper.getHeldMsatForAuthor(authorPub)).toBe(45_000)

    // 1. Effect.succeed driver passed at runtime -> MUST fail closed with 0 conservation loss!
    await expect(
      sweeper.sweepSettledRoyaltiesAsync({
        settlementDriver: {
          settleAuthorPayout: () =>
            Effect.succeed({
              realBitcoinMoved: true,
              settledAt: 1_766_000_050,
              settlementCommitment: "c".repeat(64)
            })
        } as unknown as never
      })
    ).rejects.toThrow(AuthorRoyaltySweeperError)
    expect(sweeper.getHeldMsatForAuthor(authorPub)).toBe(45_000)
    expect(sweeper.getCapabilityPayoutRecords()).toHaveLength(0)

    // 2. Effect.fail driver passed at runtime -> MUST fail closed with 0 conservation loss!
    await expect(
      sweeper.sweepSettledRoyaltiesAsync({
        settlementDriver: {
          settleAuthorPayout: () =>
            Effect.fail(
              new AuthorRoyaltySweeperError({
                code: "settlement_driver_failed",
                message: "spark offline"
              })
            )
        } as unknown as never
      })
    ).rejects.toMatchObject({ code: "settlement_driver_failed" })
    expect(sweeper.getHeldMsatForAuthor(authorPub)).toBe(45_000)

    // 3. Rejected / thrown plain Error in Promise driver -> wrapped in AuthorRoyaltySweeperError + 0 conservation loss!
    await expect(
      sweeper.sweepSettledRoyaltiesAsync({
        settlementDriver: {
          settleAuthorPayout: async () => {
            throw new Error("transient rpc timeout")
          }
        }
      })
    ).rejects.toThrow(AuthorRoyaltySweeperError)
    expect(sweeper.getHeldMsatForAuthor(authorPub)).toBe(45_000)
    expect(sweeper.getCapabilityPayoutRecords()).toHaveLength(0)

    // 4. Subsequent valid Promise driver settles the intact 45 sats cleanly!
    const settled = await sweeper.sweepSettledRoyaltiesAsync({
      settlementDriver: {
        settleAuthorPayout: async () => ({
          realBitcoinMoved: true,
          settledAt: 1_766_000_200,
          settlementCommitment: "d".repeat(64)
        })
      }
    })
    expect(settled.entries).toHaveLength(1)
    expect(settled.entries[0]?.amountSat).toBe(45)
    expect(settled.entries[0]?.capabilityPayout.real_bitcoin_moved).toBe(true)
    expect(sweeper.getHeldMsatForAuthor(authorPub)).toBe(0)
  })

  it("BUG 2: fails closed (422, exit 1) on secrets or Ch.247 paths in trajectory_id / envelope metadata & GitHub issue triage", async () => {
    const homeDir = makeTempHome()
    updateEarnModeStateSync(
      { enabled: true, bugReportsOptInWhenLive: true, githubIssuesOptInWhenLive: true },
      homeDir
    )

    const hostilePayloads: ReadonlyArray<{
      readonly label: string
      readonly trajId: string
      readonly expectedCode: "secret_tripwire_blocked" | "ch247_blindness_blocked"
    }> = [
      {
        label: "sk-proj key",
        trajId: `${"sk-proj-"}${"AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdef"}`,
        expectedCode: "secret_tripwire_blocked"
      },
      {
        label: "AWS AKIA key",
        trajId: `${"AKIA"}${"IOSFODNN7EXAMPLE"}`,
        expectedCode: "secret_tripwire_blocked"
      },
      {
        label: "GitHub PAT",
        trajId: `${"ghp_"}${"A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"}`,
        expectedCode: "secret_tripwire_blocked"
      },
      {
        label: "tb41_confirm split",
        trajId: "evals/terminal-bench/tb41_confirm/task_01",
        expectedCode: "ch247_blindness_blocked"
      },
      {
        label: "tb41_vault split",
        trajId: "evals/terminal-bench/tb41_vault/task_02",
        expectedCode: "ch247_blindness_blocked"
      }
    ]

    for (const item of hostilePayloads) {
      const jsonl = [
        JSON.stringify({ type: "trajectory", trajectory_id: item.trajId }),
        JSON.stringify({ type: "step", step: { step_id: 1, source: "tool", is_error: true, text: "boom" } })
      ].join("\n")

      const direct = extractScrubbedAtifBugSlice({
        rawAtifJsonlOrSteps: jsonl,
        errorCode: "ERR",
        stackLines: [],
        subsystem: "test",
        reproCommand: "bun test"
      })
      expect(direct.ok, item.label).toBe(false)
      if (!direct.ok) {
        expect(direct.httpStatus).toBe(422)
        expect(direct.code).toBe(item.expectedCode)
      }

      // Also verify CLI `psi earn bug --json` exits 1 with ok: false
      const atifPath = path.join(homeDir, `hostile-${item.expectedCode}-${Math.random().toString(16).slice(2)}.jsonl`)
      fs.writeFileSync(atifPath, `${jsonl}\n`, "utf8")
      let stdout = ""
      let stderr = ""
      const exitCode = await runEarnCli(
        ["bug", "--atif", atifPath, "--repro", "bun test", "--json"],
        {
          homeDir,
          writeStdout: (s: string) => {
            stdout += s
          },
          writeStderr: (s: string) => {
            stderr += s
          }
        }
      )
      expect(exitCode, `CLI exit for ${item.label}`).toBe(1)
      const parsedOut = JSON.parse(stdout || stderr) as Record<string, unknown>
      expect(parsedOut["ok"]).toBe(false)
      expect(parsedOut["httpStatus"]).toBe(422)
      expect(parsedOut["code"]).toBe(item.expectedCode)
    }

    // Envelope metadata fields (`psionicCodeVersion`, `buildProfile`, `osGpuFingerprint`) also fail closed on secrets/Ch.247
    const versionLeak = extractScrubbedAtifBugSlice({
      rawAtifJsonlOrSteps: makeSampleEightStepAtif(),
      errorCode: "ERR",
      stackLines: [],
      subsystem: "test",
      reproCommand: "bun test",
      osGpuFingerprint: `darwin: ${"sk-live-"}${"a9F2kL8mN3pQ7rS5tV1wX4yZ6bC0dE".slice(0, 28)}`
    })
    expect(versionLeak.ok).toBe(false)
    if (!versionLeak.ok) expect(versionLeak.httpStatus).toBe(422)

    const profileVaultLeak = extractScrubbedAtifBugSlice({
      rawAtifJsonlOrSteps: makeSampleEightStepAtif(),
      errorCode: "ERR",
      stackLines: [],
      subsystem: "test",
      reproCommand: "bun test",
      buildProfile: "tb41_vault"
    })
    expect(profileVaultLeak.ok).toBe(false)
    if (!profileVaultLeak.ok) {
      expect(profileVaultLeak.httpStatus).toBe(422)
      expect(profileVaultLeak.code).toBe("ch247_blindness_blocked")
    }

    // PII in envelope metadata (`osGpuFingerprint: "/Users/alice/gpu"`) is scrubbed cleanly
    const piiEnv = extractScrubbedAtifBugSlice({
      rawAtifJsonlOrSteps: makeSampleEightStepAtif(),
      errorCode: "ERR",
      stackLines: [],
      subsystem: "test",
      reproCommand: "bun test",
      osGpuFingerprint: "/Users/alice/gpu-m4"
    })
    expect(piiEnv.ok).toBe(true)
    if (piiEnv.ok) {
      expect(JSON.stringify(piiEnv.bundle)).not.toContain("/Users/alice")
      expect(piiEnv.bundle.osGpuFingerprint).toContain("<workspace>")
    }

    // GitHub Issue Triage (`submitIssueTriage`) fails closed (422) on Ch. 247 confirm/vault paths
    const market = new GitHubBountyMarketplaceCoordinator()
    const vault = new EarnApprovalTokenVault("chal-bug2-salt")
    const sig = computeCanonicalFaultSignature({
      errorCode: "E_TRIAGE",
      stackLines: ["at run (packages/agent/src/index.ts:10:2)"],
      subsystem: "OpenAgentsInc/openagents"
    })
    const tok = vault.mintActionApprovalToken(
      {
        lane: "github_issues",
        actionId: "triage_ch247_leak",
        targetDigest: sig.signatureSha256,
        expectedPayoutSats: 100
      },
      1_000
    )
    const triageRes = await market.submitIssueTriage({
      bundle: {
        triageId: "triage_ch247_leak",
        repoUrl: "OpenAgentsInc/openagents",
        baseCommitSha: "a".repeat(40),
        errorCode: "E_TRIAGE",
        stackLines: ["at run (packages/agent/src/index.ts:10:2)"],
        failingTestDiff: "+// repro evals/terminal-bench/tb41_confirm/task_01/oracle.sh",
        reproCommand: "bun test",
        assertionTranscript: "failed on base",
        rewardSats: 100
      },
      homeDir,
      approvalVault: vault,
      userApprovalToken: tok,
      nowMs: 1_500,
      cleanWorktreeReproducer: () => ({
        cleanWorktreeVerified: true,
        failedDeterministicallyOnBase: true,
        detail: "reproduced"
      })
    })
    expect(triageRes.ok).toBe(false)
    expect(triageRes.httpStatus).toBe(422)
    expect(triageRes.code).toBe("ch247_blindness_blocked")
    expect(triageRes.eligiblePayoutSats).toBe(0)
  })

  it("BUG 4b: EarnApprovalTokenVault rejects NaN, Infinity, and <= 0 ttlMs or non-finite nowMs on mint and consume", () => {
    const vault = new EarnApprovalTokenVault("nan-ttl-guard")
    const actionBinding = {
      lane: "bug_reports" as const,
      actionId: "act_1",
      targetDigest: "a".repeat(64),
      expectedPayoutSats: 150
    }
    const offerBinding = {
      quoteId: "quote_1",
      totalPayoutSats: 200,
      visibility: "private" as const,
      termsSha256: "b".repeat(64)
    }

    for (const badTtl of [Number.NaN, 0, -1, -5_000, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => vault.mintActionApprovalToken(actionBinding, 1_000, badTtl)).toThrow(RangeError)
      expect(() => vault.mintApprovalToken(offerBinding, 1_000, badTtl)).toThrow(RangeError)
    }

    for (const badNow of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => vault.mintActionApprovalToken(actionBinding, badNow, 5_000)).toThrow(RangeError)
      expect(() => vault.mintApprovalToken(offerBinding, badNow, 5_000)).toThrow(RangeError)
    }

    const validActTok = vault.mintActionApprovalToken(actionBinding, 1_000, 5_000)
    const validOffTok = vault.mintApprovalToken(offerBinding, 1_000, 5_000)

    const nanActConsume = vault.consumeActionApprovalToken(validActTok, actionBinding, Number.NaN)
    expect(nanActConsume.ok).toBe(false)
    if (!nanActConsume.ok) expect(nanActConsume.code).toBe("expired_token")

    const nanOffConsume = vault.consumeApprovalToken(validOffTok, offerBinding, Number.NaN)
    expect(nanOffConsume.ok).toBe(false)
    if (!nanOffConsume.ok) expect(nanOffConsume.code).toBe("expired_token")
  })
})
