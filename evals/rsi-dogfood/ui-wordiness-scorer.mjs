#!/usr/bin/env node
/**
 * Real OS Subprocess Scorer for Dogfood Loop A (`rsi:ui-wordiness`, Template `T1_repo_performance`).
 *
 * Reads RSI probe stdin JSON (`{ benchmarkId, slug, probeMode, trialIndex, caseIds }`),
 * maps each `t1_wl_NNN_<seed>` workload to its disjoint real UI file in `UI_BENCHMARK_FILES_36`,
 * runs `extractFromTypeScript` + `scoreString` + `summarizeRecords` from `scripts/wordiness-audit.mjs`,
 * and emits `openagents.rsi.score.v1` JSON (`direction: "minimize"`, `Wordiness Penalty (bps)`).
 */
import fs from "node:fs"
import path from "node:path"
import { RSI_SCORE_SCHEMA_ID } from "../../packages/shared/src/rsi-service.ts"
import {
  extractFromTypeScript,
  scoreString,
  summarizeRecords
} from "../../scripts/wordiness-audit.mjs"
import { UI_BENCHMARK_FILES_36 } from "./ui-compaction-rules.ts"

const classifySurface = (relPath) => {
  if (
    relPath === "apps/web/src/client/pages/LoginPage.ts" ||
    relPath === "apps/web/src/client/pages/SarahPage.ts" ||
    relPath.includes("/voice/Sarah")
  ) {
    return "website-marketing"
  }
  if (relPath.startsWith("packages/ui/")) return "ui-kit"
  return "web-app"
}

const resolveFileForCaseId = (caseId) => {
  const m = /^t1_wl_(\d{3})_/.exec(String(caseId))
  if (m) {
    const idx = Number.parseInt(m[1], 10) - 1
    if (idx >= 0 && idx < UI_BENCHMARK_FILES_36.length) {
      return UI_BENCHMARK_FILES_36[idx]
    }
  }
  if (UI_BENCHMARK_FILES_36.includes(caseId)) return caseId
  return null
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
const targetFiles =
  rawCaseIds.length > 0
    ? rawCaseIds.map(resolveFileForCaseId).filter((f) => typeof f === "string")
    : [...UI_BENCHMARK_FILES_36]

if (targetFiles.length === 0) {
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

let penaltyBpsSum = 0
let totalBloatWords = 0
let totalFillerHits = 0
let totalWallCount = 0
let totalVisibleWords = 0
let totalWordinessScore = 0

for (const relPath of targetFiles) {
  const fullPath = path.join(cwd, relPath)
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
  const extracted = extractFromTypeScript(fullPath, relPath, classifySurface(relPath), "ui")
  const scored = extracted.map(scoreString)
  const summary = summarizeRecords(scored)
  const filePenaltyBps = Math.min(10_000, summary.wordinessScore * 100)
  penaltyBpsSum += filePenaltyBps
  totalBloatWords += summary.bloatWords
  totalFillerHits += summary.fillerCount
  totalWallCount += summary.wallCount
  totalVisibleWords += summary.totalWords
  totalWordinessScore += summary.wordinessScore
}

const meanPenaltyBps = Math.round(penaltyBpsSum / targetFiles.length)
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
      files_scored: targetFiles.length
    }
  }) + "\n"
)
