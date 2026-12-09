#!/usr/bin/env node
/**
 * OpenAgents Native ReAnchor CLI (`scripts/oa-reanchor.mjs`, Issue #14606 D2).
 *
 * Fits decision settings offline at $0.00 API cost over recorded JSONL decision traces
 * using coordinate-wise midpoint search + 5-fold SHA-256 group CV + task-cluster bootstrap CI,
 * emitting an immutable `DecisionSettingsArtifactV1` JSON file.
 *
 * Usage:
 *   node scripts/oa-reanchor.mjs fit \
 *     --traces PATH.jsonl \
 *     --metric f1|expected_loss|accuracy|recall_at_precision:0.8 \
 *     --out ARTIFACT.json \
 *     [--setting NAME] [--fp-cost 1] [--fn-cost 1] [--positive true] \
 *     [--dataset-rev REV] [--resamples 500] [--seed 42] [--calibration-out CAL.json]
 */
import fs from "node:fs"
import path from "node:path"
import process from "node:process"
import { fitBinnedCalibrationMap } from "../packages/shared/src/decision-calibration.ts"
import { computeQuestionSetDigest } from "../packages/shared/src/decision-settings.ts"
import { fitReAnchor, parseReAnchorMetric } from "../packages/shared/src/reanchor.ts"
import { sha256Hex } from "../packages/shared/src/sha256.ts"

const printUsage = () => {
  console.error(
    [
      "Usage:",
      "  node scripts/oa-reanchor.mjs fit --traces FILE --metric f1|expected_loss|accuracy|recall_at_precision:FLOOR --out ARTIFACT.json",
      "",
      "Options:",
      "  --traces FILE            Input JSONL file of recorded DecisionTraceRecordV1 rows",
      "  --metric METRIC          f1 | accuracy | expected_loss | recall_at_precision:FLOOR (default: f1)",
      "  --out FILE               Output path for DecisionSettingsArtifactV1 JSON",
      "  --calibration-out FILE   Optional output path for fitted BinnedCalibrationMapV1 JSON",
      "  --setting NAME           Setting name to fit (default: inferred from traces or 'router.fallback')",
      "  --positive LABEL         Positive label for binary metrics (default: 'true')",
      "  --fp-cost NUM            False-positive cost for expected_loss (default: 1)",
      "  --fn-cost NUM            False-negative cost for expected_loss (default: 1)",
      "  --dataset-rev REV        Dataset revision identifier (default: sha256:<traces-digest>)",
      "  --resamples N            Task-cluster bootstrap resamples (default: 500)",
      "  --seed N                 Deterministic bootstrap RNG seed (default: 42)"
    ].join("\n")
  )
}

const parseArgs = (argv) => {
  const [command, ...rest] = argv
  const flags = {}
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]
    if (!token.startsWith("--")) {
      throw new Error(`Unexpected positional argument "${token}"`)
    }
    const key = token.slice(2)
    const next = rest[i + 1]
    if (next === undefined || next.startsWith("--")) {
      flags[key] = "true"
    } else {
      flags[key] = next
      i += 1
    }
  }
  return { command, flags }
}

const inferAnswerFromTrace = (row, positiveLabel) => {
  if (row.answer && typeof row.answer === "object" && typeof row.answer.kind === "string") {
    return row.answer
  }
  const rawProbs = row.rawProbs
  if (!rawProbs || typeof rawProbs !== "object") {
    throw new Error(`Trace "${row.id ?? "unknown"}" is missing both \`answer\` and \`rawProbs\``)
  }
  const prob = rawProbs[positiveLabel]
  if (typeof prob !== "number" || !Number.isFinite(prob)) {
    throw new Error(`Trace "${row.id ?? "unknown"}" is missing finite rawProbs["${positiveLabel}"]`)
  }
  return { kind: "bool", probability: prob }
}

const inferSpecFromAnswer = (settingName, answer) => {
  if (answer.kind === "bool") {
    return { name: settingName, spec: { kind: "threshold" } }
  }
  if (answer.kind === "score") {
    const levels = Array.isArray(answer.levels)
      ? [...answer.levels].sort((a, b) => a - b)
      : Object.keys(answer.probabilities ?? {})
          .map(Number)
          .filter(Number.isFinite)
          .sort((a, b) => a - b)
    return { name: settingName, spec: { kind: "cuts", levels } }
  }
  if (answer.kind === "choice") {
    const options = Object.keys(answer.probabilities ?? {}).sort()
    return { name: settingName, spec: { kind: "weights", options } }
  }
  throw new Error(`Unsupported answer kind "${String(answer.kind)}"`)
}

const main = () => {
  const { command, flags } = parseArgs(process.argv.slice(2))
  if (!command || command === "--help" || command === "-h") {
    printUsage()
    process.exit(command ? 0 : 1)
  }
  if (command !== "fit") {
    console.error(`Unknown command "${command}". Expected "fit".`)
    printUsage()
    process.exit(1)
  }

  const tracesPath = flags.traces
  const outPath = flags.out
  if (!tracesPath || !outPath) {
    console.error("Missing required --traces or --out flag.")
    printUsage()
    process.exit(1)
  }

  const positiveLabel = flags.positive ?? "true"
  const metric = parseReAnchorMetric(flags.metric ?? "f1", {
    positive: positiveLabel,
    fpCost: flags["fp-cost"] !== undefined ? Number(flags["fp-cost"]) : 1,
    fnCost: flags["fn-cost"] !== undefined ? Number(flags["fn-cost"]) : 1
  })
  const resamples = flags.resamples !== undefined ? Number(flags.resamples) : 500
  const seed = flags.seed !== undefined ? Number(flags.seed) : 42

  const rawContent = fs.readFileSync(tracesPath, "utf8")
  const lines = rawContent
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

  if (lines.length === 0) {
    throw new Error(`Trace file "${tracesPath}" contains zero records`)
  }

  const records = lines.map((line, index) => {
    try {
      return JSON.parse(line)
    } catch (err) {
      throw new Error(`Invalid JSON on line ${index + 1} of ${tracesPath}: ${String(err)}`)
    }
  })

  const first = records[0]
  const settingName = flags.setting ?? first.settingName ?? "router.fallback"
  const modelIdentity = String(first.modelIdentity ?? "").trim()
  if (!modelIdentity) {
    throw new Error("Trace records must declare a non-empty `modelIdentity`")
  }
  const questionSetDigest =
    String(first.questionSetDigest ?? "").trim() ||
    computeQuestionSetDigest([
      {
        id: settingName,
        kind: "bool",
        instructions: settingName
      }
    ])

  const startThreshold =
    typeof first.threshold === "number" && Number.isFinite(first.threshold) ? first.threshold : 0.5

  const examples = records.map((row, index) => {
    if (String(row.modelIdentity ?? "") !== modelIdentity) {
      throw new Error(
        `Refusing mixed modelIdentity on line ${index + 1}: "${row.modelIdentity}" !== "${modelIdentity}"`
      )
    }
    if (String(row.questionSetDigest ?? questionSetDigest) !== questionSetDigest) {
      throw new Error(
        `Refusing mixed questionSetDigest on line ${index + 1}: "${row.questionSetDigest}" !== "${questionSetDigest}"`
      )
    }
    const answer = inferAnswerFromTrace(row, positiveLabel)
    return {
      id: String(row.id ?? `row-${index}`),
      group: String(row.groupId ?? row.group ?? `group-${index}`),
      task: String(row.taskId ?? row.task ?? row.groupId ?? `task-${index}`),
      answers: { [settingName]: answer },
      label: String(row.outcome ?? row.label ?? "")
    }
  })

  const firstAnswer = examples[0].answers[settingName]
  const spec = inferSpecFromAnswer(settingName, firstAnswer)
  const start = firstAnswer.kind === "bool" ? { [settingName]: { threshold: startThreshold } } : {}
  const datasetRev = flags["dataset-rev"] ?? `sha256:${sha256Hex(rawContent).slice(0, 16)}`

  const fit = fitReAnchor({
    specs: [spec],
    start,
    examples,
    metric,
    modelIdentity,
    questionSetDigest,
    datasetRev,
    bootstrapResamples: resamples,
    bootstrapSeed: seed
  })

  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true })
  fs.writeFileSync(outPath, `${JSON.stringify(fit.artifact, null, 2)}\n`, "utf8")

  if (flags["calibration-out"]) {
    const calMap = fitBinnedCalibrationMap({
      traces: records.map((r, idx) => ({
        ...r,
        threshold: typeof r.threshold === "number" ? r.threshold : startThreshold,
        modelIdentity,
        questionSetDigest,
        outcome: String(r.outcome ?? r.label ?? ""),
        groupId: String(r.groupId ?? r.group ?? `group-${idx}`)
      })),
      modelIdentity,
      questionSetDigest,
      positiveLabel
    })
    const calPath = flags["calibration-out"]
    fs.mkdirSync(path.dirname(path.resolve(calPath)), { recursive: true })
    fs.writeFileSync(calPath, `${JSON.stringify(calMap, null, 2)}\n`, "utf8")
    console.log(
      `Calibration map written: ${calPath} (ECE ${calMap.eceBefore.toFixed(4)} -> ${calMap.eceAfter.toFixed(4)}, Brier ${calMap.brierBefore.toFixed(4)} -> ${calMap.brierAfter.toFixed(4)})`
    )
  }

  const cv = fit.artifact.cvSummary
  const ci = fit.artifact.bootstrapCi
  console.log(`ReAnchor fit complete ($0.00 API cost)`)
  console.log(`  modelIdentity:     ${fit.artifact.modelIdentity}`)
  console.log(`  questionSetDigest: ${fit.artifact.questionSetDigest}`)
  console.log(`  datasetRev:        ${fit.artifact.datasetRev}`)
  console.log(`  optimizer:         ${fit.artifact.optimizer}`)
  console.log(`  metric:            ${fit.artifact.metric}`)
  console.log(`  setting:           ${settingName}`)
  console.log(`  before:            ${JSON.stringify(fit.before[settingName])}`)
  console.log(`  after:             ${JSON.stringify(fit.after[settingName])}`)
  console.log(`  train:             ${cv.trainBefore.toFixed(4)} -> ${cv.trainAfter.toFixed(4)} (${cv.examples} examples, ${cv.groups} groups)`)
  console.log(`  ${cv.folds}-fold CV:         ${cv.cvBefore.toFixed(4)} -> ${cv.cvAfter.toFixed(4)} (accepted ${cv.acceptedSteps}/${cv.totalSteps})`)
  console.log(
    `  bootstrap 95% CI:  diff ${ci.difference >= 0 ? "+" : ""}${ci.difference.toFixed(4)} [${ci.differenceInterval[0].toFixed(4)}, ${ci.differenceInterval[1].toFixed(4)}] (${ci.resamples} resamples over ${ci.tasks} tasks)`
  )
  console.log(`  artifactDigest:    ${fit.artifact.artifactDigest}`)
  console.log(`  written:           ${outPath}`)
}

try {
  main()
} catch (error) {
  console.error(`oa-reanchor failed: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
