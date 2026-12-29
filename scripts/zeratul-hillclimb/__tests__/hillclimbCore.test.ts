/**
 * Unit & Property-Based Tests for Zeratul Mira-Only Hillclimber Core (`#15170`, Wave GTC-3).
 */
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Schema from "effect/Schema"
import { describe, expect, it } from "vitest"
import { DecisionSettingsArtifactV1 } from "../../../packages/shared/src/reanchor.ts"
import { extractActionThresholdsFromArtifact } from "../../../packages/agent/src/psionic-engine/zeratul/actionGate.ts"
import {
  evaluateZeratulTrajectoryContract,
  type FuckedRunReceiptV1
} from "../../../packages/agent/src/psionic-engine/zeratul/trajectoryContract.ts"
import {
  MIRA_DEFAULT_HOST,
  NEGATIVE_LEDGER_SCHEMA_ID,
  appendNegativeLedgerEntry,
  assertMiraHardwareAllowed,
  assertOpenAgentsApiUrl,
  assignGroupFold,
  computeCandidateKey,
  computeHillclimbGaCostUsd,
  evaluatePairedAbbaPromotion,
  exportHardNegativesAtifV2,
  goldenEntryToTaskSpec,
  isCandidateRejected,
  loadGoldenCorpus,
  loadNegativeLedger,
  parseExecutionEventsToContract,
  redactHillclimbText,
  runReAnchorThresholdSweep,
  scanUnredactedSecrets,
  type PairedAbbaTrialV1,
  type ReAnchorDecisionObservationV1
} from "../hillclimbCore.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../../..")
const RUNNER_PATH = path.join(REPO_ROOT, "scripts/zeratul-hillclimb/run-mira-loop.mjs")

function makeTrial(
  taskId: string,
  overrides: {
    readonly wallMs?: number
    readonly rounds?: number
    readonly zone12Coverage?: number
    readonly gaCostUsd?: number
    readonly falseAnswerStops?: number
    readonly wmPeakTokens?: number
    readonly verifierPassed?: boolean
    readonly isGolden?: boolean
  } = {}
): PairedAbbaTrialV1 {
  const contract = evaluateZeratulTrajectoryContract({
    mode: "local_s1",
    wmPeakTokens: overrides.wmPeakTokens ?? 2_400,
    rawToolDumpBytes: 0,
    s1LatencyMs: 60,
    localToolP95Ms: 35,
    ttftMs: 550,
    totalMs: overrides.wallMs ?? 7_500,
    rounds: overrides.rounds ?? 3,
    cacheHitPct: 75,
    zone12Coverage: overrides.zone12Coverage ?? 0.65,
    falseAnswerStops: overrides.falseAnswerStops ?? 0,
    verifyLabel: "VERIFIED",
    gaCostUsd: overrides.gaCostUsd ?? 0,
    taskBudgetUsd: Math.max(0, overrides.gaCostUsd ?? 0),
    verifierPassed: overrides.verifierPassed ?? true
  })
  return {
    taskId,
    isGolden: overrides.isGolden ?? true,
    contract,
    gaCostUsd: overrides.gaCostUsd ?? 0,
    falseAnswerStops: overrides.falseAnswerStops ?? 0,
    verifierPassed: overrides.verifierPassed ?? true
  }
}

describe("Hardware isolation guard & OpenAgents API enforcement", () => {
  it("fails closed on darwin for live sweeps and allows --dry-run / --remote-mira / linux", () => {
    expect(() => assertMiraHardwareAllowed({ platform: "darwin" })).toThrow(/darwin|--remote-mira/i)
    expect(() => assertMiraHardwareAllowed({ platform: "darwin", dryRun: true })).not.toThrow()
    expect(() => assertMiraHardwareAllowed({ platform: "darwin", remoteMira: true })).not.toThrow()
    expect(() => assertMiraHardwareAllowed({ platform: "darwin", reanchor: true })).not.toThrow()
    expect(() =>
      assertMiraHardwareAllowed({ platform: "darwin", exportHardNegatives: true })
    ).not.toThrow()
    expect(() => assertMiraHardwareAllowed({ platform: "linux" })).not.toThrow()
    expect(MIRA_DEFAULT_HOST).toBe("100.118.76.123")
  })

  it("exits non-zero when run-mira-loop.mjs is invoked live on darwin, and succeeds with --dry-run", () => {
    if (process.platform === "darwin") {
      const liveAttempt = spawnSync(process.execPath, [RUNNER_PATH], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        timeout: 15_000
      })
      expect(liveAttempt.status).not.toBe(0)
      expect(liveAttempt.stderr).toMatch(/darwin/i)
      expect(liveAttempt.stderr).toMatch(/--remote-mira/i)
    }

    const dryRun = spawnSync(process.execPath, [RUNNER_PATH, "--dry-run"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: 15_000
    })
    expect(dryRun.status).toBe(0)
    const parsed = JSON.parse(dryRun.stdout) as {
      mode: string
      tasksLoaded: number
      abbaNoOpPromoted: boolean
    }
    expect(parsed.mode).toBe("dry_run")
    expect(parsed.tasksLoaded).toBeGreaterThanOrEqual(4)
    expect(parsed.abbaNoOpPromoted).toBe(false)
  })

  it("enforces OpenAgents API only and rejects direct Google / Vertex endpoints", () => {
    expect(assertOpenAgentsApiUrl("https://openagents.com/api/v1")).toBe(
      "https://openagents.com/api/v1"
    )
    expect(assertOpenAgentsApiUrl("https://staging.openagents.com/api/v1/")).toBe(
      "https://staging.openagents.com/api/v1"
    )
    expect(assertOpenAgentsApiUrl("http://localhost:5179/api/v1")).toBe(
      "http://localhost:5179/api/v1"
    )
    expect(() =>
      assertOpenAgentsApiUrl("https://generativelanguage.googleapis.com/v1beta")
    ).toThrow(/Disallowed cloud inference host/i)
    expect(() =>
      assertOpenAgentsApiUrl("https://us-central1-aiplatform.googleapis.com/v1")
    ).toThrow(/Disallowed cloud inference host/i)
  })

  it("prices cloud models strictly at published vendor GA On-Demand list rates", () => {
    // Neon: $3.00 / $0.15 / $15.00 per 1M
    expect(computeHillclimbGaCostUsd("google/gemini-4-neon", 1_000_000, 0, 1_000_000)).toBe(18)
    expect(computeHillclimbGaCostUsd("google/gemini-4-neon", 1_000_000, 1_000_000, 0)).toBe(0.15)
    // Carbon: $4.00 / $0.20 / $20.00 per 1M
    expect(computeHillclimbGaCostUsd("google/gemini-4-carbon", 1_000_000, 0, 1_000_000)).toBe(24)
    expect(computeHillclimbGaCostUsd("google/gemini-4-carbon", 1_000_000, 1_000_000, 0)).toBe(0.2)
    // Helium: $1.50 / $0.075 / $7.50 per 1M
    expect(computeHillclimbGaCostUsd("google/gemini-4-helium", 1_000_000, 0, 1_000_000)).toBe(9)
    expect(computeHillclimbGaCostUsd("google/gemini-4-helium", 1_000_000, 1_000_000, 0)).toBe(0.075)
    // Local Zeratul / PQ4A: $0.00
    expect(computeHillclimbGaCostUsd("psionic/zeratul", 50_000, 25_000, 4_000)).toBe(0)
  })
})

describe("Interleaved Paired ABBA Promotion Gate & Negative-Result Ledger", () => {
  it("promotes when cand strictly beats max(ctl_1, ctl_2) with 0 regressions, 0 false stops, and GA cost <= +2%+$0.01", () => {
    const ctl1 = {
      label: "ctl_1" as const,
      trials: [
        makeTrial("t1", { wallMs: 24_000, rounds: 7, zone12Coverage: 0.2, gaCostUsd: 0.1 }),
        makeTrial("t2", { wallMs: 18_000, rounds: 6, zone12Coverage: 0.3, gaCostUsd: 0.1 })
      ]
    }
    const cand = {
      label: "cand" as const,
      trials: [
        makeTrial("t1", { wallMs: 6_500, rounds: 3, zone12Coverage: 0.7, gaCostUsd: 0.1 }),
        makeTrial("t2", { wallMs: 6_000, rounds: 3, zone12Coverage: 0.75, gaCostUsd: 0.105 })
      ]
    }
    const ctl2 = {
      label: "ctl_2" as const,
      trials: [
        makeTrial("t1", { wallMs: 22_000, rounds: 7, zone12Coverage: 0.25, gaCostUsd: 0.1 }),
        makeTrial("t2", { wallMs: 19_000, rounds: 6, zone12Coverage: 0.3, gaCostUsd: 0.1 })
      ]
    }

    const res = evaluatePairedAbbaPromotion({ ctl1, cand, ctl2 })
    expect(res.promoted).toBe(true)
    expect(res.reasons).toEqual([])
    expect(res.metrics.meanJCand).toBeGreaterThan(res.metrics.maxControlMeanJ)
    expect(res.metrics.goldenRegressions).toBe(0)
    expect(res.metrics.falseAnswerStops).toBe(0)
  })

  it("rejects on golden regression, false-ANSWER stop, GA cost overshoot, or non-strict score tie", () => {
    const baseA = makeTrial("t1", { wallMs: 14_000, rounds: 5, gaCostUsd: 0.1 })
    const baseB = makeTrial("t2", { wallMs: 14_000, rounds: 5, gaCostUsd: 0.1 })

    // 1. Score tie
    const tie = evaluatePairedAbbaPromotion({
      ctl1: { label: "ctl_1", trials: [baseA, baseB] },
      cand: { label: "cand", trials: [baseA, baseB] },
      ctl2: { label: "ctl_2", trials: [baseA, baseB] }
    })
    expect(tie.promoted).toBe(false)

    // 2. False ANSWER stop
    const falseStop = evaluatePairedAbbaPromotion({
      ctl1: { label: "ctl_1", trials: [baseA] },
      cand: { label: "cand", trials: [makeTrial("t1", { wallMs: 4_000, rounds: 2, falseAnswerStops: 1 })] },
      ctl2: { label: "ctl_2", trials: [baseA] }
    })
    expect(falseStop.promoted).toBe(false)
    expect(falseStop.metrics.falseAnswerStops).toBe(1)

    // 3. Golden gate regression (WM cap breach on t2 even if t1 jumped)
    const reg = evaluatePairedAbbaPromotion({
      ctl1: { label: "ctl_1", trials: [baseA, baseB] },
      cand: {
        label: "cand",
        trials: [
          makeTrial("t1", { wallMs: 4_000, rounds: 2 }),
          makeTrial("t2", { wallMs: 4_000, rounds: 2, wmPeakTokens: 9_000 })
        ]
      },
      ctl2: { label: "ctl_2", trials: [baseA, baseB] }
    })
    expect(reg.promoted).toBe(false)
    expect(reg.metrics.goldenRegressions).toBe(1)

    // 4. GA cost regression (> max * 1.02 + 0.01)
    const costly = evaluatePairedAbbaPromotion({
      ctl1: { label: "ctl_1", trials: [baseA] },
      cand: { label: "cand", trials: [makeTrial("t1", { wallMs: 4_000, rounds: 2, gaCostUsd: 0.25 })] },
      ctl2: { label: "ctl_2", trials: [baseA] }
    })
    expect(costly.promoted).toBe(false)
    expect(costly.reasons.some((r) => r.includes("GA cost"))).toBe(true)
  })

  propTest(
    "PBT: paired ABBA NEVER promotes if mean(J_cand) <= max(mean(J_ctl1), mean(J_ctl2)) or falseAnswerStops > 0",
    property(
      gen.record({
        wallCtl1: gen.int({ min: 4_000, max: 35_000 }),
        wallCand: gen.int({ min: 4_000, max: 35_000 }),
        wallCtl2: gen.int({ min: 4_000, max: 35_000 }),
        falseStops: gen.int({ min: 0, max: 2 }),
        costCandCents: gen.int({ min: 0, max: 50 })
      }),
      (s) => {
        const res = evaluatePairedAbbaPromotion({
          ctl1: { label: "ctl_1", trials: [makeTrial("pbt", { wallMs: s.wallCtl1, gaCostUsd: 0.05 })] },
          cand: {
            label: "cand",
            trials: [
              makeTrial("pbt", {
                wallMs: s.wallCand,
                falseAnswerStops: s.falseStops,
                gaCostUsd: s.costCandCents / 100
              })
            ]
          },
          ctl2: { label: "ctl_2", trials: [makeTrial("pbt", { wallMs: s.wallCtl2, gaCostUsd: 0.05 })] }
        })
        if (res.promoted) {
          expect(res.metrics.meanJCand).toBeGreaterThan(res.metrics.maxControlMeanJ)
          expect(res.metrics.falseAnswerStops).toBe(0)
          expect(res.metrics.goldenRegressions).toBe(0)
          expect(res.metrics.gaCostCand).toBeLessThanOrEqual(res.metrics.gaCostCeilingUsd + 1e-9)
        }
      }
    )
  )

  it("persists and deduplicates rejected attempts in negative_ledger.jsonl by canonical candidateKey", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "oa-neg-ledger-"))
    try {
      const ledgerPath = path.join(tmpDir, "negative_ledger.jsonl")
      const key1 = computeCandidateKey({
        bucket: "reanchor_threshold",
        hypothesis: "Lower  marginDelta  to 0.25",
        targetFiles: ["b.ts", "a.ts"],
        params: { marginDelta: 0.25, tauHigh: 0.6 }
      })
      const key2 = computeCandidateKey({
        bucket: "reanchor_threshold",
        hypothesis: "lower marginDelta to 0.25",
        targetFiles: ["a.ts", "b.ts"],
        params: { tauHigh: 0.6, marginDelta: 0.25 }
      })
      expect(key1).toBe(key2)

      const entry = {
        schema: NEGATIVE_LEDGER_SCHEMA_ID,
        recordedAt: "2026-12-29T20:20:00.000Z",
        candidateKey: key1,
        bucket: "reanchor_threshold" as const,
        hypothesis: "Lower marginDelta to 0.25",
        targetFiles: ["a.ts", "b.ts"],
        reasons: ["Candidate mean J did not strictly beat max control"],
        abbaSummary: {
          taskCount: 4,
          meanJCtl1: 80,
          meanJCand: 79,
          meanJCtl2: 80.5,
          maxControlMeanJ: 80.5,
          deltaVsMaxControlJ: -1.5,
          goldenRegressions: 0,
          falseAnswerStops: 0,
          gaCostCtl1: 0,
          gaCostCand: 0,
          gaCostCtl2: 0,
          maxControlGaCostUsd: 0,
          gaCostCeilingUsd: 0.01
        },
        host: "thelio-mira",
        repoCommit: "27c02e7a3e"
      }

      expect(appendNegativeLedgerEntry(ledgerPath, entry)).toEqual({
        appended: true,
        duplicate: false
      })
      expect(appendNegativeLedgerEntry(ledgerPath, entry)).toEqual({
        appended: false,
        duplicate: true
      })

      const loaded = loadNegativeLedger(ledgerPath)
      expect(loaded).toHaveLength(1)
      expect(isCandidateRejected(loaded, key1)).toBe(true)
      expect(isCandidateRejected(loaded, "cand_0000000000000000")).toBe(false)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe("$0 ReAnchor 5-Fold Group-CV Threshold Sweep", () => {
  it("groups strictly by taskId (zero leakage), improves held-out J respecting <=2% safety, and emits schema-valid DecisionSettingsArtifactV1", () => {
    // Build 10 distinct tasks x 6 rounds = 60 observations where topToolProb=0.78, margin=0.34
    // (baseline marginDelta=0.50 abstains 100%, while calibrated marginDelta=0.25 safely locks!)
    const observations: Array<ReAnchorDecisionObservationV1> = []
    for (let t = 0; t < 10; t += 1) {
      const taskId = `task_${String(t).padStart(2, "0")}`
      for (let r = 1; r <= 5; r += 1) {
        observations.push({
          id: `${taskId}_r${r}`,
          taskId,
          round: r,
          answerProb: 0.12,
          topToolName: r % 2 === 1 ? "read" : "grep",
          topToolProb: 0.78,
          secondToolProb: 0.44, // margin = 0.34 (< 0.50 baseline, >= 0.25 calibrated)
          groundTruthAction: r % 2 === 1 ? "read" : "grep",
          baseRounds: 6,
          baseWallMs: 14_000
        })
      }
      observations.push({
        id: `${taskId}_r6`,
        taskId,
        round: 6,
        answerProb: 0.88,
        topToolName: "read",
        topToolProb: 0.2,
        secondToolProb: 0.1,
        groundTruthAction: "ANSWER",
        baseRounds: 6,
        baseWallMs: 14_000
      })
    }

    // Verify deterministic group fold assignment maps same taskId to same fold
    for (let t = 0; t < 10; t += 1) {
      const taskId = `task_${String(t).padStart(2, "0")}`
      expect(assignGroupFold(taskId, 5)).toBe(assignGroupFold(taskId, 5))
    }

    const res = runReAnchorThresholdSweep({ observations })
    expect(res.folds).toBe(5)
    expect(res.tasks).toBe(10)
    expect(res.accepted).toBe(true)
    expect(res.cvAfter.meanJ).toBeGreaterThan(res.cvBefore.meanJ)
    expect(res.cvAfter.zone12Coverage).toBeGreaterThan(res.cvBefore.zone12Coverage)
    expect(res.cvAfter.falseAnswerRate).toBeLessThanOrEqual(0.02)
    expect(res.cvAfter.wrongToolLockRate).toBeLessThanOrEqual(0.02)

    // Verify zero task leakage across folds
    const seenTasks = new Set<string>()
    for (const pf of res.perFold) {
      for (const tid of pf.taskIds) {
        expect(seenTasks.has(tid)).toBe(false)
        seenTasks.add(tid)
      }
    }
    expect(seenTasks.size).toBe(10)

    // Verify emitted DecisionSettingsArtifactV1 validates against Effect Schema & loads in actionGate.ts!
    const decoded = Schema.decodeUnknownSync(DecisionSettingsArtifactV1)(res.artifact)
    const extracted = extractActionThresholdsFromArtifact(decoded)
    expect(extracted.marginDelta).toBe(res.bestThresholds.marginDelta)
    expect(extracted.tauAnswer).toBe(res.bestThresholds.tauAnswer)
    expect(extracted.tauHigh).toBe(res.bestThresholds.tauHigh)
    expect(extracted.source).toBe("artifact")
  })
})

describe("Clean-room ATIF-v2.0 Hard-Negative Exporter & Trace Parser", () => {
  it("exports zct1_cartridge & executor_model rows, redacts secrets, and excludes Anthropic provenance", () => {
    const fakeOaKey = ["oa", "liveSecretKey9876543210"].join("_")
    const fakeGhKey = ["ghp", "1234567890abcdefghijklmnop"].join("_")
    const fakeGoogleKey = ["AIza", "SyD1234567890abcdefghijk"].join("")
    const fuckedRuns: ReadonlyArray<FuckedRunReceiptV1> = [
      {
        schema: "zeratul.fucked_run.v1",
        id: "fr_zct1_01",
        recordedAt: "2026-12-29T20:10:00.000Z",
        sessionId: "ses_abc",
        turnNumber: 1,
        trigger: "auto_contract_gate_fail",
        bucket: "zct1_cartridge",
        failedGates: ["G4_DECISIVE_S1_CONTROL"],
        contractScore: 55,
        rootCause: `Action gate locked bash with Bearer ${fakeOaKey} and ${fakeGhKey}`,
        suspectedFiles: ["packages/agent/src/psionic-engine/zeratul/actionGate.ts"],
        hardNegativeActionTuple: {
          stateQuery: `Goal: inspect package.json using ${fakeGoogleKey}`,
          wrongAction: "bash",
          goldenAction: "read"
        }
      },
      {
        schema: "zeratul.fucked_run.v1",
        id: "fr_harness_skip",
        recordedAt: "2026-12-29T20:11:00.000Z",
        sessionId: "ses_def",
        turnNumber: 1,
        trigger: "user_mark_fucked",
        bucket: "harness_bug",
        failedGates: ["G5_STREAM_INTEGRITY"],
        contractScore: 60,
        rootCause: "Arena split",
        suspectedFiles: [],
        hardNegativeActionTuple: null
      },
      {
        schema: "zeratul.fucked_run.v1",
        id: "fr_anthropic_skip",
        recordedAt: "2026-12-29T20:12:00.000Z",
        sessionId: "ses_anth",
        turnNumber: 1,
        trigger: "user_mark_fucked",
        bucket: "executor_model",
        failedGates: ["G3_ZERO_SPIN_AND_GARBAGE"],
        contractScore: 40,
        rootCause: "Captured from claude-opus trace",
        suspectedFiles: [],
        hardNegativeActionTuple: null
      }
    ]

    const exported = exportHardNegativesAtifV2({
      fuckedRuns,
      traceNegatives: [
        {
          id: "tn_dup_01",
          taskId: "gt_20261229_voice_arch",
          recordedAt: "2026-12-29T20:15:00.000Z",
          bucket: "executor_model",
          stateQuery: "Round 7 repeated rg voice call",
          wrongAction: "rg:voice",
          goldenAction: "ANSWER",
          rootCause: "Duplicate tool call blocked on R7"
        }
      ]
    })

    expect(exported.exportedCount).toBe(2)
    expect(exported.skippedNonTargetBucket).toBe(1)
    expect(exported.skippedAnthropicProvenance).toBe(1)
    expect(scanUnredactedSecrets(exported.jsonl)).toEqual([])
    expect(exported.jsonl).not.toContain(fakeOaKey)
    expect(exported.jsonl).not.toContain(fakeGhKey)
    expect(exported.jsonl).not.toContain(fakeGoogleKey)
    expect(exported.jsonl).not.toMatch(/claude/i)

    const rows = exported.jsonl
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { record: string; schema_version: string })
    expect(rows[0]?.record).toBe("session")
    expect(rows[0]?.schema_version).toBe("ATIF-v2.0")
    expect(rows[rows.length - 1]?.record).toBe("end")
    expect(rows.filter((r) => r.record === "step")).toHaveLength(2)

    expect(redactHillclimbText(`API_KEY=${fakeOaKey}`)).not.toContain(fakeOaKey)
  })

  it("loads evals/golden-traces/corpus.jsonl and parses z1 --json events into ZeratulTrajectoryContractV1", () => {
    const corpus = loadGoldenCorpus(path.join(REPO_ROOT, "evals/golden-traces/corpus.jsonl"))
    expect(corpus.length).toBeGreaterThanOrEqual(4)
    const pkgTask = goldenEntryToTaskSpec(
      corpus.find((c) => c.id === "gt_20261229_pkg_inspect")!
    )

    const stdout = [
      JSON.stringify({ type: "round_s1_select", round: 1, latencyMs: 14.2, top: ["package.json"] }),
      JSON.stringify({
        type: "round_s1_action",
        round: 1,
        latencyMs: 11.1,
        zone: "zone2 LOCK read",
        detail: "(p=0.91, Δ=0.61)",
        scores: [
          { action: "read", score: 0.91 },
          { action: "grep", score: 0.3 },
          { action: "ANSWER", score: 0.05 }
        ]
      }),
      JSON.stringify({ type: "tool_exec", round: 1, tool: "read", latencyMs: 3.1, detail: "package.json", ok: true }),
      JSON.stringify({
        type: "round_s1_action",
        round: 2,
        latencyMs: 10.4,
        zone: "zone1 FORCE_ANSWER",
        detail: "(p=0.88, s1_tau_answer)"
      }),
      JSON.stringify({ type: "round_s1_verify", round: 2, latencyMs: 12.0, label: "VERIFIED", verdict: "ALLOW_STOP" }),
      JSON.stringify({
        type: "done",
        ok: true,
        rounds: 2,
        totalMs: 4200,
        s1Ms: 47.7,
        wmTokens: 1380,
        answer: "Core workspace scripts: check:packages, test:packages, and test:tear in package.json."
      })
    ].join("\n")

    const telemetry = parseExecutionEventsToContract({
      task: pkgTask,
      stdout,
      wallMs: 4200,
      repoRoot: REPO_ROOT,
      defaultModel: "psionic/zeratul",
      exitCode: 0
    })

    expect(telemetry.verifierPassed).toBe(true)
    expect(telemetry.contract.passedAllGates).toBe(true)
    expect(telemetry.contract.gatesPassed).toBe(6)
    expect(telemetry.contract.ceilingScore).toBeGreaterThanOrEqual(90)
    expect(telemetry.contractInput.zone12Coverage).toBe(1)
    expect(telemetry.contractInput.localToolP95Ms).toBe(3)
    expect(telemetry.contractInput.gaCostUsd).toBe(0)
  })
})
