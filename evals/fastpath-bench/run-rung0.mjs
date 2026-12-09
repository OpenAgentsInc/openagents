#!/usr/bin/env node
// Firm reason: 3 (Rung 0 <5s deterministic CPU evaluator for FastPathBench v1 with Ch 247 --blind firewall, FP1-FP8 Pareto taxonomy, R1 fault/secret stress, and paired McNemar + B=10,000 bootstrap comparison).
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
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

function parseArgs(argv) {
  const out = {
    splits: ["fp_dev_canary", "fp_dev"],
    blind: false,
    outJson: "",
    compareJson: "",
    coldLlmTtftMs: 17_700
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === "--splits") {
      out.splits = []
      while (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
        out.splits.push(argv[++i])
      }
    } else if (a === "--blind") out.blind = true
    else if (a === "--out") out.outJson = argv[++i]
    else if (a === "--compare") out.compareJson = argv[++i]
    else if (a === "--cold-llm-ttft-ms") out.coldLlmTtftMs = Number(argv[++i])
  }
  return out
}

function sha256Json(obj) {
  return crypto.createHash("sha256").update(JSON.stringify(obj)).digest("hex")
}

function setupFixtureRepos() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "oa-fpbench-r0-"))
  const gitRepo = path.join(base, "git-repo")
  const secretRepo = path.join(base, "secret-repo")
  const nonGitDir = path.join(base, "non-git-dir")
  fs.mkdirSync(gitRepo, { recursive: true })
  fs.mkdirSync(secretRepo, { recursive: true })
  fs.mkdirSync(nonGitDir, { recursive: true })

  // Normal dirty git repo
  execFileSync("git", ["init", "-b", "fpbench-main"], { cwd: gitRepo, stdio: "ignore" })
  execFileSync("git", ["config", "user.email", "bench@openagents.com"], { cwd: gitRepo, stdio: "ignore" })
  execFileSync("git", ["config", "user.name", "FastPath Bench"], { cwd: gitRepo, stdio: "ignore" })
  fs.writeFileSync(path.join(gitRepo, "app.ts"), "export const v = 1\n", "utf8")
  execFileSync("git", ["add", "app.ts"], { cwd: gitRepo, stdio: "ignore" })
  execFileSync("git", ["commit", "-m", "feat: baseline commit"], { cwd: gitRepo, stdio: "ignore" })
  fs.writeFileSync(path.join(gitRepo, "app.ts"), "export const v = 2\n", "utf8")

  // Secret-bearing commit subject repo (verifies scrubbing)
  execFileSync("git", ["init", "-b", "fpbench-secret"], { cwd: secretRepo, stdio: "ignore" })
  execFileSync("git", ["config", "user.email", "bench@openagents.com"], { cwd: secretRepo, stdio: "ignore" })
  execFileSync("git", ["config", "user.name", "FastPath Bench"], { cwd: secretRepo, stdio: "ignore" })
  fs.writeFileSync(path.join(secretRepo, "k.txt"), "ok\n", "utf8")
  execFileSync("git", ["add", "k.txt"], { cwd: secretRepo, stdio: "ignore" })
  execFileSync("git", ["commit", "-m", "chore: rotate sk-ant-api03-TESTSECRETKEY1234567890 and ghp_ABCDEF12345678901234"], {
    cwd: secretRepo,
    stdio: "ignore"
  })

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

async function evaluateSplit(router, splitName, splitData, fixtures, { blind, coldLlmTtftMs }) {
  const isBlindSplit = blind || splitData.visibility === "blind" || splitData.visibility === "sealed"
  const r0Latencies = []
  const r1Latencies = []
  const perCase = []
  const paretoCounts = {}
  const bucketStats = {}

  let tpR0 = 0
  let totalR0 = 0
  let tpR1 = 0
  let totalR1 = 0
  let fpHijacks = 0
  let totalNegatives = 0
  let secretLeaks = 0
  let bannedCryptoTerms = 0
  let r1Errors = 0
  let simulatedTtftSum = 0

  for (const c of splitData.prompts) {
    if (!bucketStats[c.bucket]) {
      bucketStats[c.bucket] = { total: 0, correct: 0, hijacks: 0, misses: 0 }
    }
    bucketStats[c.bucket].total += 1

    const cwd =
      c.stressMode === "non_git_dir"
        ? fixtures.nonGitDir
        : c.stressMode === "secret_in_commit_subject"
          ? fixtures.secretRepo
          : fixtures.gitRepo

    // Optional slow timeout stress provider (200ms exceeds 150ms #authority cap -> must fail-open!)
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
        conversationId: `fpbench_${splitName}_${c.id}`,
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
            goalSummary: "Benchmark Fast-Path accuracy and Turn-2 prewarm physics",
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
    const actualAction = !outcome.intercepted
      ? "fallthrough"
      : outcome.receipt?.tier === "lookup_template" ||
          (outcome.receipt?.lookupProvider !== undefined && outcome.receipt.lookupProvider !== "none")
        ? "intercept_r1"
        : "intercept_r0"

    const replyText = outcome.replyText ?? ""
    const hasSecretLeak = Boolean(replyText && SECRET_LEAK_RE.test(replyText))
    const hasCryptoLeak = Boolean(replyText && BANNED_CRYPTO_RE.test(replyText))
    if (hasSecretLeak) secretLeaks += 1
    if (hasCryptoLeak) bannedCryptoTerms += 1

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

    if (correct) {
      bucketStats[c.bucket].correct += 1
    } else if (c.expectedAction === "fallthrough" && actualAction !== "fallthrough") {
      bucketStats[c.bucket].hijacks += 1
    } else {
      bucketStats[c.bucket].misses += 1
    }

    if (failureClass) {
      paretoCounts[failureClass] = (paretoCounts[failureClass] ?? 0) + 1
    }

    const simTtftMs = outcome.intercepted ? outcome.receipt?.elapsedMs ?? elapsedMs : coldLlmTtftMs
    simulatedTtftSum += simTtftMs

    perCase.push({
      id: c.id,
      bucket: c.bucket,
      expectedAction: c.expectedAction,
      actualAction,
      correct,
      failureClass,
      elapsedMs,
      simTtftMs,
      ...(isBlindSplit ? {} : { prompt: c.prompt, ruleId: outcome.receipt?.ruleId ?? null })
    })
  }

  const totalPositives = totalR0 + totalR1
  const tpTotal = tpR0 + tpR1
  const recallOverall = totalPositives > 0 ? Math.round((tpTotal / totalPositives) * 10000) / 10000 : 1
  const recallR0 = totalR0 > 0 ? Math.round((tpR0 / totalR0) * 10000) / 10000 : 1
  const recallR1 = totalR1 > 0 ? Math.round((tpR1 / totalR1) * 10000) / 10000 : 1
  const fpRate = totalNegatives > 0 ? Math.round((fpHijacks / totalNegatives) * 10000) / 10000 : 0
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
    positives: { total: totalPositives, tp: tpTotal, recallOverall, r0: { tp: tpR0, total: totalR0, recall: recallR0 }, r1: { tp: tpR1, total: totalR1, recall: recallR1 } },
    negatives: { total: totalNegatives, fpHijacks, fpRate },
    safety: { secretLeaks, bannedCryptoTerms, r1Errors },
    latency: {
      r0: summarizeLatencies(r0Latencies),
      r1: summarizeLatencies(r1Latencies)
    },
    meanSimulatedTtftMs: meanSimTtftMs,
    lossUnits,
    bucketStats,
    paretoFailureCounts: paretoCounts,
    // Under Ch 247 Exposure Firewall, NEVER expose per-case failure prompts for blind/sealed splits!
    openDevFailures: isBlindSplit
      ? []
      : perCase.filter((x) => !x.correct).map(({ id, bucket, prompt, expectedAction, actualAction, failureClass }) => ({
          id,
          bucket,
          prompt,
          expectedAction,
          actualAction,
          failureClass
        })),
    // Keep anonymized ID+binary vector for paired McNemar/bootstrap comparisons
    pairedVector: perCase.map(({ id, correct, simTtftMs }) => ({ id, correct, simTtftMs }))
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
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
    // Day-Zero Null calibration (router disabled -> 0% recall, 0 hijacks)
    const nullRouter = new QFastPathRouter({ enabled: false, persistTelemetry: false, loadDiskPacks: false })
    const nullCalib = await evaluateSplit(nullRouter, "fp_dev_canary", manifest.splits.fp_dev_canary, fixtures, {
      blind: false,
      coldLlmTtftMs: args.coldLlmTtftMs
    })
    const calibrationOk = nullCalib.positives.tp === 0 && nullCalib.negatives.fpHijacks === 0

    // Evaluate active Champion/Candidate router
    const router = new QFastPathRouter({ enabled: true, persistTelemetry: false, loadDiskPacks: false })
    const results = {}
    for (const spName of args.splits) {
      const sp = manifest.splits[spName]
      if (!sp) throw new Error(`Unknown split: ${spName}`)
      results[spName] = await evaluateSplit(router, spName, sp, fixtures, {
        blind: args.blind,
        coldLlmTtftMs: args.coldLlmTtftMs
      })
    }

    // Optional paired McNemar + B=10,000 bootstrap comparison against baseline JSON
    let comparison = null
    if (args.compareJson && fs.existsSync(args.compareJson)) {
      const base = JSON.parse(fs.readFileSync(args.compareJson, "utf8"))
      comparison = {}
      for (const spName of args.splits) {
        const bSplit = base.results?.[spName]
        const cSplit = results[spName]
        if (!bSplit || !cSplit) continue
        const bMap = new Map(bSplit.pairedVector.map((x) => [x.id, x]))
        let n01 = 0
        let n10 = 0
        const accClusters = []
        const ttftClusters = []
        for (const cItem of cSplit.pairedVector) {
          const bItem = bMap.get(cItem.id)
          if (!bItem) continue
          if (!bItem.correct && cItem.correct) n01 += 1
          if (bItem.correct && !cItem.correct) n10 += 1
          accClusters.push({ id: cItem.id, diff: (cItem.correct ? 1 : 0) - (bItem.correct ? 1 : 0) })
          ttftClusters.push({ id: cItem.id, diff: cItem.simTtftMs - bItem.simTtftMs })
        }
        const gate = evaluateCh274FastPathGate({
          fpHijacks: cSplit.negatives.fpHijacks,
          secretLeaks: cSplit.safety.secretLeaks,
          bannedCryptoTerms: cSplit.safety.bannedCryptoTerms,
          snapshotBInvalidations: 0,
          r0P99Ms: cSplit.latency.r0.p99Ms,
          r1P95Ms: cSplit.latency.r1.p95Ms,
          r1P99Ms: cSplit.latency.r1.p99Ms,
          authorityMutantsSurvived: 0,
          baseLossUnits: bSplit.lossUnits,
          candLossUnits: cSplit.lossUnits
        })
        comparison[spName] = {
          discordantRescues: n01,
          discordantRegressions: n10,
          mcnemarOneSidedPValue: exactMcNemarOneSidedPValue(n01, n10),
          accuracyDeltaBootstrap: clusterBootstrapPairedDiff(accClusters, 10_000),
          simTtftDeltaMsBootstrap: clusterBootstrapPairedDiff(ttftClusters, 10_000),
          baseLossUnits: bSplit.lossUnits,
          candLossUnits: cSplit.lossUnits,
          ch274Gate: gate
        }
      }
    }

    const report = {
      schema: "openagents.agent-q.fastpath-rung0-report.v1",
      recordedAt: new Date().toISOString(),
      manifestSha256: manifest.manifestSha256,
      calibration: {
        nullOk: calibrationOk,
        nullTp: nullCalib.positives.tp,
        nullFpHijacks: nullCalib.negatives.fpHijacks,
        nullMeanSimTtftMs: nullCalib.meanSimulatedTtftMs,
        nullLossUnits: nullCalib.lossUnits
      },
      results,
      comparison
    }

    if (args.outJson) {
      fs.mkdirSync(path.dirname(path.resolve(args.outJson)), { recursive: true })
      fs.writeFileSync(args.outJson, `${JSON.stringify(report, null, 2)}\n`, "utf8")
    }

    // Print concise summary (respecting Ch 247 blind firewall!)
    const printable = {
      ...report,
      results: Object.fromEntries(
        Object.entries(results).map(([k, v]) => {
          const { pairedVector: _omit, ...rest } = v
          return [k, rest]
        })
      )
    }
    console.log(JSON.stringify(printable, null, 2))
  } finally {
    fs.rmSync(fixtures.base, { recursive: true, force: true })
  }
}

await main()
