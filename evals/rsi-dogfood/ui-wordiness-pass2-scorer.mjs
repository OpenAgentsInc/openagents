#!/usr/bin/env node
/**
 * Real OS Subprocess Scorer for Dogfood Run #2 Loop 2 (`rsi:ui-wordiness-pass2`, Template `T1_repo_performance`).
 *
 * Reads RSI probe stdin JSON (`{ benchmarkId, slug, probeMode, trialIndex, caseIds }`),
 * maps each `t1_wl_NNN_<seed>` workload to its disjoint real UI target in `UI_PASS2_BENCHMARK_TARGETS_23`,
 * runs `extractFromTypeScript` / `extractFromAgentReadyData` + `scoreString` + `summarizeRecords`
 * from `scripts/wordiness-audit.mjs`, and emits `openagents.rsi.score.v1` JSON (`direction: "minimize"`).
 */
import fs from "node:fs"
import path from "node:path"
import { RSI_SCORE_SCHEMA_ID } from "../../packages/shared/src/rsi-service.ts"
import {
  extractFromAgentReadyData,
  extractFromTypeScript,
  scoreString,
  summarizeRecords
} from "../../scripts/wordiness-audit.mjs"
import { UI_PASS2_BENCHMARK_TARGETS_23 } from "./ui-compaction-pass2-rules.ts"

const classifySurfaceAndMode = (relPath) => {
  if (relPath.startsWith("apps/desktop/")) {
    return { surface: "desktop-native", mode: "desktop-native" }
  }
  if (relPath.startsWith("apps/gamebuilder/")) {
    return { surface: "gamebuilder", mode: "ui" }
  }
  if (relPath.startsWith("packages/ui/")) {
    return { surface: "ui-kit", mode: "ui" }
  }
  return { surface: "web-app", mode: "ui" }
}

const resolveTargetForCaseId = (caseId) => {
  const m = /^t1_wl_(\d{3})_/.exec(String(caseId))
  if (m) {
    const idx = Number.parseInt(m[1], 10) - 1
    if (idx >= 0 && idx < UI_PASS2_BENCHMARK_TARGETS_23.length) {
      return UI_PASS2_BENCHMARK_TARGETS_23[idx]
    }
  }
  const byId = UI_PASS2_BENCHMARK_TARGETS_23.find((t) => t.targetId === caseId)
  return byId ?? null
}

const stdinRaw = fs.readFileSync(0, "utf8").trim()
let req = {}
if (stdinRaw.length > 0) {
  try {
    req = JSON.parse(stdinRaw)
  } catch {
    process.stdout.write(
      JSON.stringify({
        schema: RSI_SCORE_SCHEMA_ID,
        passed: false,
        score_bps: 10_000,
        golden_regressed: false,
        harness_errors: 1
      }) + "\n"
    )
    process.exit(2)
  }
}

if (req.probeMode === "broken_golden_probe" || req.probeMode === "null_probe") {
  process.stdout.write(
    JSON.stringify({
      schema: RSI_SCORE_SCHEMA_ID,
      passed: false,
      score_bps: 10_000,
      golden_regressed: true,
      harness_errors: 0
    }) + "\n"
  )
  process.exit(1)
}

const cwd = process.cwd()
const rawCaseIds = Array.isArray(req.caseIds) && req.caseIds.length > 0 ? req.caseIds : []
const targets =
  rawCaseIds.length > 0
    ? rawCaseIds.map(resolveTargetForCaseId).filter((t) => t !== null)
    : [...UI_PASS2_BENCHMARK_TARGETS_23]

if (targets.length === 0) {
  process.stdout.write(
    JSON.stringify({
      schema: RSI_SCORE_SCHEMA_ID,
      passed: false,
      score_bps: 10_000,
      golden_regressed: false,
      harness_errors: 1
    }) + "\n"
  )
  process.exit(2)
}

let cachedAgentReadyRecords = null
const getAgentReadyRecords = (fullPath, relPath) => {
  if (!cachedAgentReadyRecords) {
    cachedAgentReadyRecords = extractFromAgentReadyData(fullPath, relPath)
  }
  return cachedAgentReadyRecords
}

let penaltyBpsSum = 0
let totalBloatWords = 0
let totalFillerHits = 0
let totalWallCount = 0
let totalVisibleWords = 0
let totalWordinessScore = 0

for (const target of targets) {
  const fullPath = path.join(cwd, target.relPath)
  if (!fs.existsSync(fullPath)) {
    process.stdout.write(
      JSON.stringify({
        schema: RSI_SCORE_SCHEMA_ID,
        passed: false,
        score_bps: 10_000,
        golden_regressed: true,
        harness_errors: 0
      }) + "\n"
    )
    process.exit(0)
  }
  let extracted = []
  if (target.virtualAuditFile) {
    extracted = getAgentReadyRecords(fullPath, target.relPath).filter(
      (r) => r.file === target.virtualAuditFile
    )
  } else {
    const { surface, mode } = classifySurfaceAndMode(target.relPath)
    extracted = extractFromTypeScript(fullPath, target.relPath, surface, mode)
  }
  const scored = extracted.map(scoreString)
  const summary = summarizeRecords(scored)
  const targetPenaltyBps = Math.min(10_000, summary.wordinessScore * 100)
  penaltyBpsSum += targetPenaltyBps
  totalBloatWords += summary.bloatWords
  totalFillerHits += summary.fillerCount
  totalWallCount += summary.wallCount
  totalVisibleWords += summary.totalWords
  totalWordinessScore += summary.wordinessScore
}

const meanPenaltyBps = Math.round(penaltyBpsSum / targets.length)
process.stdout.write(
  JSON.stringify({
    schema: RSI_SCORE_SCHEMA_ID,
    passed: true,
    score_bps: meanPenaltyBps,
    golden_regressed: false,
    harness_errors: 0,
    metrics: {
      bloat_words: totalBloatWords,
      filler_hits: totalFillerHits,
      wall_count: totalWallCount,
      visible_words: totalVisibleWords,
      wordiness_score: totalWordinessScore,
      targets_scored: targets.length
    }
  }) + "\n"
)
