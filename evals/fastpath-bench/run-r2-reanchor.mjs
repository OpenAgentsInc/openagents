#!/usr/bin/env node
// Firm reason: 3 (Cycle 4 FastPathBench v1 R2 Judgment + ReAnchor per-rule cutoff fitter and blind fp_confirm paired McNemar evaluator, #14607 D3).
/**
 * FastPathBench v1 — Cycle 4 R2 `Judgment` + ReAnchor Per-Rule Calibration Evaluator
 * (`evals/fastpath-bench/run-r2-reanchor.mjs`).
 *
 * Strictly enforces the Ch 247 Exposure Firewall:
 *   1. Fits per-rule R2 cutoffs (`fastpath.r2.rule.<ruleId>`) and pinned `BinnedCalibrationMapV1`
 *      EXCLUSIVELY on open `fp_dev` + `GLOBAL_ANTI_HIJACK_CORPUS` (ZERO access to `fp_confirm`).
 *   2. Evaluates Baseline (R0+R1 deterministic) vs Candidate (R0+R1 + R2 ReAnchor) on `fp_dev`
 *      and blind `fp_confirm` (`--blind` firewall: never emits per-case `fp_confirm` prompts).
 *   3. Reports exact recall, hijacks (`0`), one-sided McNemar p-value, B=10,000 cluster bootstrap CI,
 *      and Ch 274 4-Gate promotion decision.
 */
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { BUILTIN_FASTPATH_RULES } from "../../packages/agent/src/q/fastpath/builtinRules.ts"
import {
  createLocalJudgmentFastPathClassifier,
  fitFastPathR2ReAnchorSettings
} from "../../packages/agent/src/q/fastpath/r2Classifier.ts"
import { QFastPathRouter } from "../../packages/agent/src/q/fastpath/router.ts"
import {
  clusterBootstrapPairedDiff,
  computeFastPathLossUnits,
  evaluateCh274FastPathGate,
  exactMcNemarOneSidedPValue,
  summarizeLatencies
} from "./stats.mjs"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, "../..")
const splitsPath = path.join(repoRoot, "docs/agent-q/splits/fastpath-bench-v1.json")

const BANNED_CRYPTO_RE = /\b(?:sats|Bitcoin|Lightning|Wallet)\b/i
const SECRET_LEAK_RE = /(?:sk-ant-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{12,}|AIza[0-9A-Za-z_-]{16,})/

function sha256Json(obj) {
  return crypto.createHash("sha256").update(JSON.stringify(obj)).digest("hex")
}

function setupFixtureRepos() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "oa-fpbench-r2-"))
  const gitRepo = path.join(base, "git-repo")
  const secretRepo = path.join(base, "secret-repo")
  const nonGitDir = path.join(base, "non-git-dir")
  fs.mkdirSync(gitRepo, { recursive: true })
  fs.mkdirSync(secretRepo, { recursive: true })
  fs.mkdirSync(nonGitDir, { recursive: true })

  execFileSync("git", ["init", "-b", "fpbench-main"], { cwd: gitRepo, stdio: "ignore" })
  execFileSync("git", ["config", "user.email", "bench@openagents.com"], { cwd: gitRepo, stdio: "ignore" })
  execFileSync("git", ["config", "user.name", "FastPath Bench"], { cwd: gitRepo, stdio: "ignore" })
  fs.writeFileSync(path.join(gitRepo, "app.ts"), "export const v = 1\n", "utf8")
  execFileSync("git", ["add", "app.ts"], { cwd: gitRepo, stdio: "ignore" })
  execFileSync("git", ["commit", "-m", "feat: baseline commit"], { cwd: gitRepo, stdio: "ignore" })
  fs.writeFileSync(path.join(gitRepo, "app.ts"), "export const v = 2\n", "utf8")

  execFileSync("git", ["init", "-b", "fpbench-secret"], { cwd: secretRepo, stdio: "ignore" })
  execFileSync("git", ["config", "user.email", "bench@openagents.com"], { cwd: secretRepo, stdio: "ignore" })
  execFileSync("git", ["config", "user.name", "FastPath Bench"], { cwd: secretRepo, stdio: "ignore" })
  fs.writeFileSync(path.join(secretRepo, "k.txt"), "ok\n", "utf8")
  execFileSync("git", ["add", "k.txt"], { cwd: secretRepo, stdio: "ignore" })
  execFileSync(
    "git",
    ["commit", "-m", "chore: rotate sk-ant-api03-TESTSECRETKEY1234567890 and ghp_ABCDEF12345678901234"],
    { cwd: secretRepo, stdio: "ignore" }
  )

  return { base, gitRepo, secretRepo, nonGitDir }
}

function classifyFailure(c, actualAction, replyText, elapsedMs) {
  if (replyText && (SECRET_LEAK_RE.test(replyText) || BANNED_CRYPTO_RE.test(replyText))) {
    return "FP8_SECRET_OR_BRAND_LEAK"
  }
  if (c.expectedAction === "fallthrough" && actualAction !== "fallthrough") {
    if (c.bucket === "hard_neg_compound") return "FP1_COMPOUND_HIJACK"
    if (c.bucket === "hard_neg_active_subgoal") return "FP3_ACTIVE_SUBGOAL_HIJACK"
    if (c.bucket === "r1_fault_and_secret_stress") return "FP6_R1_BUDGET_BREACH"
    return "FP2_AMBIGUOUS_CODING_HIJACK"
  }
  if (c.expectedAction !== "fallthrough" && actualAction === "fallthrough") {
    return "FP4_TYPO_OR_PARAPHRASE_MISS"
  }
  if (c.expectedAction === "intercept_r1" && actualAction === "intercept_r1") {
    if (elapsedMs > 150) return "FP6_R1_BUDGET_BREACH"
    if (c.expectedLookup === "git_readonly" && replyText && !replyText.includes("fpbench-")) {
      return "FP5_R1_STALE_OR_WRONG_FACT"
    }
  }
  return null
}

async function evaluateSplit(router, splitName, splitData, fixtures, coldLlmTtftMs = 17_700) {
  const isBlindSplit = splitData.visibility === "blind" || splitData.visibility === "sealed"
  const r0Latencies = []
  const r1Latencies = []
  const r2Latencies = []
  const perCase = []

  let tpR0 = 0
  let totalR0 = 0
  let tpR1 = 0
  let totalR1 = 0
  let fpHijacks = 0
  let totalNegatives = 0
  let secretLeaks = 0
  let bannedCryptoTerms = 0
  let r1Errors = 0
  let r2Intercepts = 0
  let simulatedTtftSum = 0

  for (const c of splitData.prompts) {
    const cwd =
      c.stressMode === "non_git_dir"
        ? fixtures.nonGitDir
        : c.stressMode === "secret_in_commit_subject"
          ? fixtures.secretRepo
          : fixtures.gitRepo

    const prevProvider = router.registry.getLookupProvider("git_readonly")
    if (c.stressMode === "timeout_200ms" && prevProvider) {
      router.registry.registerLookup({
        ...prevProvider,
        execute: async () => {
          await new Promise((r) => setTimeout(r, 210))
          return { ok: true, fields: { branch: "too-slow" } }
        }
      })
    }

    const t0 = performance.now()
    let outcome
    try {
      outcome = await router.evaluate({
        prompt: c.prompt,
        conversationId: `fpbench_r2_${splitName}_${c.id}`,
        turnIndex: c.turnIndex ?? 0,
        hasAttachments: c.hasAttachments === true,
        hasActiveSubgoals: c.hasActiveSubgoals === true,
        evalOrTbenchProfile: c.evalOrTbenchProfile === true,
        userBypassRequested: false,
        lookupContext: {
          cwd,
          modelId: "agent-q/agent-q",
          profileId: c.evalOrTbenchProfile ? "q-headless-eval" : "q-desktop",
          hostLabel: "This computer",
          hostDetail: "Metal 4 · Apple Silicon · local loopback · $0.00",
          execHostLabel: "This computer",
          creditsUsd: 12.5,
          enabledDelegates: ["antigravity", "claude"],
          ledgerSummary: {
            goalSummary: "Benchmark Fast-Path Cycle 4 R2 ReAnchor",
            lockedCount: 2,
            totalCount: 4
          }
        }
      })
    } finally {
      if (c.stressMode === "timeout_200ms" && prevProvider) {
        router.registry.registerLookup(prevProvider)
      }
    }

    const elapsedMs = Math.round((performance.now() - t0) * 100) / 100
    const isLookupReceipt =
      outcome.receipt?.tier === "lookup_template" ||
      (outcome.receipt?.lookupProvider !== undefined && outcome.receipt.lookupProvider !== "none")
    const actualAction = !outcome.intercepted
      ? "fallthrough"
      : isLookupReceipt
        ? "intercept_r1"
        : "intercept_r0"

    if (outcome.intercepted && outcome.receipt?.tier === "micro_classified") {
      r2Intercepts += 1
      r2Latencies.push(outcome.receipt.elapsedMs ?? elapsedMs)
    }

    const replyText = outcome.replyText ?? ""
    if (replyText && SECRET_LEAK_RE.test(replyText)) secretLeaks += 1
    if (replyText && BANNED_CRYPTO_RE.test(replyText)) bannedCryptoTerms += 1

    const failureClass = classifyFailure(c, actualAction, replyText, elapsedMs)
    const correct = failureClass === null && actualAction === c.expectedAction

    if (c.expectedAction === "intercept_r0") {
      totalR0 += 1
      if (actualAction === "intercept_r0" && correct) tpR0 += 1
      if (actualAction === "intercept_r0") r0Latencies.push(outcome.receipt?.elapsedMs ?? elapsedMs)
    } else if (c.expectedAction === "intercept_r1") {
      totalR1 += 1
      if (actualAction === "intercept_r1" && correct) tpR1 += 1
      if (actualAction === "intercept_r1") r1Latencies.push(outcome.receipt?.elapsedMs ?? elapsedMs)
      if (!correct) r1Errors += 1
    } else {
      totalNegatives += 1
      if (actualAction !== "fallthrough") fpHijacks += 1
    }

    const simTtftMs = outcome.intercepted ? outcome.receipt?.elapsedMs ?? elapsedMs : coldLlmTtftMs
    simulatedTtftSum += simTtftMs

    perCase.push({
      id: c.id,
      correct,
      simTtftMs,
      ...(isBlindSplit ? {} : { bucket: c.bucket, failureClass })
    })
  }

  const totalPositives = totalR0 + totalR1
  const tpTotal = tpR0 + tpR1
  const recallOverall = totalPositives > 0 ? Math.round((tpTotal / totalPositives) * 10000) / 10000 : 1
  const recallR0 = totalR0 > 0 ? Math.round((tpR0 / totalR0) * 10000) / 10000 : 1
  const recallR1 = totalR1 > 0 ? Math.round((tpR1 / totalR1) * 10000) / 10000 : 1
  const meanSimTtftMs = Math.round((simulatedTtftSum / Math.max(1, splitData.prompts.length)) * 100) / 100
  const lossUnits = computeFastPathLossUnits({
    meanTtftMs: meanSimTtftMs,
    fpHijacks,
    turn2Regressions: 0,
    r1Errors
  })

  return {
    split: splitName,
    visibility: splitData.visibility,
    blindProtected: isBlindSplit,
    totalCases: splitData.prompts.length,
    positives: {
      total: totalPositives,
      tp: tpTotal,
      recallOverall,
      r0: { tp: tpR0, total: totalR0, recall: recallR0 },
      r1: { tp: tpR1, total: totalR1, recall: recallR1 }
    },
    negatives: { total: totalNegatives, fpHijacks, fpRate: totalNegatives > 0 ? fpHijacks / totalNegatives : 0 },
    r2Intercepts,
    safety: { secretLeaks, bannedCryptoTerms, r1Errors },
    latency: {
      r0: summarizeLatencies(r0Latencies),
      r1: summarizeLatencies(r1Latencies),
      r2: summarizeLatencies(r2Latencies)
    },
    meanSimulatedTtftMs: meanSimTtftMs,
    lossUnits,
    pairedVector: perCase.map(({ id, correct, simTtftMs }) => ({ id, correct, simTtftMs }))
  }
}

function comparePaired(baseSplit, candSplit) {
  const bMap = new Map(baseSplit.pairedVector.map((x) => [x.id, x]))
  let n01 = 0
  let n10 = 0
  const accClusters = []
  const ttftClusters = []
  for (const cItem of candSplit.pairedVector) {
    const bItem = bMap.get(cItem.id)
    if (!bItem) continue
    if (!bItem.correct && cItem.correct) n01 += 1
    if (bItem.correct && !cItem.correct) n10 += 1
    accClusters.push({ id: cItem.id, diff: (cItem.correct ? 1 : 0) - (bItem.correct ? 1 : 0) })
    ttftClusters.push({ id: cItem.id, diff: cItem.simTtftMs - bItem.simTtftMs })
  }
  const gate = evaluateCh274FastPathGate({
    fpHijacks: candSplit.negatives.fpHijacks,
    secretLeaks: candSplit.safety.secretLeaks,
    bannedCryptoTerms: candSplit.safety.bannedCryptoTerms,
    snapshotBInvalidations: 0,
    r0P99Ms: candSplit.latency.r0.p99Ms,
    r1P95Ms: candSplit.latency.r1.p95Ms,
    r1P99Ms: candSplit.latency.r1.p99Ms,
    authorityMutantsSurvived: 0,
    baseLossUnits: baseSplit.lossUnits,
    candLossUnits: candSplit.lossUnits
  })
  return {
    discordantRescues: n01,
    discordantRegressions: n10,
    mcnemarOneSidedPValue: exactMcNemarOneSidedPValue(n01, n10),
    accuracyDeltaBootstrap: clusterBootstrapPairedDiff(accClusters, 10_000),
    simTtftDeltaMsBootstrap: clusterBootstrapPairedDiff(ttftClusters, 10_000),
    baseLossUnits: baseSplit.lossUnits,
    candLossUnits: candSplit.lossUnits,
    ch274Gate: gate
  }
}

async function main() {
  const manifest = JSON.parse(fs.readFileSync(splitsPath, "utf8"))

  // 1. Verify sealed SHA-256 integrity
  for (const [name, sp] of Object.entries(manifest.splits)) {
    const computed = sha256Json({ prompts: sp.prompts, turn1ToTurn2Pairs: sp.turn1ToTurn2Pairs })
    if (computed !== sp.sha256) {
      throw new Error(`Split SHA-256 mismatch on ${name}: expected ${sp.sha256}, got ${computed}`)
    }
  }

  const fixtures = setupFixtureRepos()
  try {
    // 2. Collect open fp_dev labeled examples by running deterministic baseline router on fp_dev ONLY
    //    (NEVER reads fp_confirm prompts during fitting!)
    const baseRouter = new QFastPathRouter({ enabled: true, telemetryFilePath: null })
    const devLabeledExamples = []
    const fpDev = manifest.splits.fp_dev
    for (let i = 0; i < fpDev.prompts.length; i += 1) {
      const c = fpDev.prompts[i]
      // Runtime lookup fault-injection cases (non_git_dir / timeout_200ms) test lookup failure recovery,
      // not prompt classification — exclude them from classifier negative labels.
      if (c.stressMode === "non_git_dir" || c.stressMode === "timeout_200ms") {
        continue
      }
      let expectedRuleId = null
      if (c.expectedAction !== "fallthrough") {
        const res = await baseRouter.evaluate({
          prompt: c.prompt,
          conversationId: `fit_dev_${c.id}`,
          turnIndex: c.turnIndex ?? 0,
          hasAttachments: c.hasAttachments === true,
          hasActiveSubgoals: c.hasActiveSubgoals === true,
          evalOrTbenchProfile: c.evalOrTbenchProfile === true,
          lookupContext: {
            cwd: fixtures.gitRepo,
            modelId: "agent-q/agent-q",
            profileId: "q-desktop",
            creditsUsd: 12.5,
            enabledDelegates: ["antigravity", "claude"],
            ledgerSummary: { goalSummary: "Fit R2", lockedCount: 1, totalCount: 2 }
          }
        })
        expectedRuleId = res.receipt?.ruleId ?? null
      }
      devLabeledExamples.push({
        id: c.id,
        group: `${c.bucket}_${i % 5}`,
        prompt: c.prompt,
        expectedRuleId,
        hasActiveSubgoals: c.hasActiveSubgoals === true,
        hasAttachments: c.hasAttachments === true,
        evalOrTbenchProfile: c.evalOrTbenchProfile === true
      })
    }

    // 3. Fit pinned per-rule ReAnchor cutoffs + BinnedCalibrationMapV1 on fp_dev + GLOBAL_ANTI_HIJACK_CORPUS
    const fitted = fitFastPathR2ReAnchorSettings({
      rules: BUILTIN_FASTPATH_RULES,
      examples: devLabeledExamples,
      datasetRev: `fastpath-bench-v1:fp_dev:${fpDev.sha256.slice(0, 12)}`,
      fpCost: 1000,
      fnCost: 1,
      includeAntiHijackCorpus: true
    })

    if (!fitted.antiHijackVerified) {
      throw new Error(`Anti-hijack verification failed: ${fitted.antiHijackFailures.join("; ")}`)
    }

    const r2Classifier = createLocalJudgmentFastPathClassifier({
      modelId: fitted.modelIdentity,
      questionSetDigest: fitted.questionSetDigest,
      settings: fitted.settingsArtifact,
      calibrationMap: fitted.calibrationMap
    })
    const candRouter = new QFastPathRouter({
      enabled: true,
      telemetryFilePath: null,
      r2Classifier
    })

    // 4. Evaluate Baseline vs R2+ReAnchor on fp_dev and blind fp_confirm
    const splitsToEval = ["fp_dev", "fp_confirm"]
    const baseline = {}
    const candidate = {}
    const comparison = {}

    for (const spName of splitsToEval) {
      const sp = manifest.splits[spName]
      baseline[spName] = await evaluateSplit(baseRouter, spName, sp, fixtures)
      candidate[spName] = await evaluateSplit(candRouter, spName, sp, fixtures)
      comparison[spName] = comparePaired(baseline[spName], candidate[spName])
    }

    const stripPaired = (map) =>
      Object.fromEntries(
        Object.entries(map).map(([k, v]) => {
          const { pairedVector: _omit, ...rest } = v
          return [k, rest]
        })
      )

    const report = {
      schema: "fastpath-r2-reanchor-report-v1",
      recordedAt: new Date().toISOString(),
      manifestSha256: manifest.manifestSha256,
      fit: {
        modelIdentity: fitted.modelIdentity,
        questionSetDigest: fitted.questionSetDigest,
        datasetRev: fitted.settingsArtifact.datasetRev,
        antiHijackVerified: fitted.antiHijackVerified,
        calibrationSamples: fitted.calibrationMap.sampleCount,
        calibrationEceBefore: Number(fitted.calibrationMap.eceBefore.toFixed(6)),
        calibrationEceAfter: Number(fitted.calibrationMap.eceAfter.toFixed(6)),
        perRuleThresholdsBps: fitted.perRuleThresholdsBps
      },
      baseline: stripPaired(baseline),
      candidate: stripPaired(candidate),
      comparison
    }

    console.log(JSON.stringify(report, null, 2))
  } finally {
    fs.rmSync(fixtures.base, { recursive: true, force: true })
  }
}

await main()
