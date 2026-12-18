#!/usr/bin/env node
// Firm reason: 6 (Approved evals/ TypeScript/Node ESM CLI — Computes and renders Terminal-Bench accuracy-vs-cost Pareto frontiers from experiment_ledger.jsonl and/or batch summary.json files).
/**
 * Terminal-Bench Accuracy-vs-Cost Pareto Frontier CLI
 * (`evals/terminal-bench/pareto-frontier.mjs`).
 *
 * Usage:
 *   node --experimental-strip-types evals/terminal-bench/pareto-frontier.mjs \
 *     --split tb2_anchor12_dev \
 *     --summaries ~/.openagents/tbench/runs/pareto-20261218 \
 *     --md-out evals/terminal-bench/baselines/pareto-frontier.md \
 *     --svg-out evals/terminal-bench/baselines/pareto-frontier.svg
 */
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const REPO_ROOT = path.resolve(__dirname, "..", "..")

const {
  computeTBenchParetoFrontier,
  renderTBenchParetoMarkdown,
  renderTBenchParetoSvg
} = await import("../../packages/agent/src/tbench/tbenchPareto.ts")

const expandHome = (p) =>
  p === "~" ? os.homedir() : p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p

const parseArgs = (argv) => {
  const opts = {
    ledger: path.join(REPO_ROOT, "evals", "terminal-bench", "baselines", "experiment_ledger.jsonl"),
    noLedger: false,
    summaries: [],
    split: "",
    tbGitCommit: "",
    xAxis: "cost",
    costMode: "total",
    alpha: 0.05,
    imputeLocalGpuHourlyUsd: undefined,
    json: false,
    jsonOut: "",
    mdOut: "",
    svgOut: ""
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    const next = () => argv[++i] ?? ""
    if (a === "--ledger") opts.ledger = path.resolve(expandHome(next()))
    else if (a === "--no-ledger") opts.noLedger = true
    else if (a === "--summaries") {
      for (const item of next().split(",").map((s) => s.trim()).filter(Boolean)) {
        opts.summaries.push(path.resolve(expandHome(item)))
      }
    } else if (a === "--split") opts.split = next().trim()
    else if (a === "--tb-commit") opts.tbGitCommit = next().trim()
    else if (a === "--x-axis") opts.xAxis = next().trim() === "latency" ? "latency" : "cost"
    else if (a === "--cost-mode") {
      const m = next().trim()
      opts.costMode = m === "api" || m === "compute" ? m : "total"
    } else if (a === "--alpha") {
      const v = Number(next())
      if (Number.isFinite(v) && v > 0 && v < 1) opts.alpha = v
    } else if (a === "--impute-gpu-hourly-usd") {
      const v = Number(next())
      if (Number.isFinite(v) && v >= 0) opts.imputeLocalGpuHourlyUsd = v
    } else if (a === "--json") opts.json = true
    else if (a === "--json-out") opts.jsonOut = path.resolve(next())
    else if (a === "--md-out") opts.mdOut = path.resolve(next())
    else if (a === "--svg-out") opts.svgOut = path.resolve(next())
    else if (a === "--help" || a === "-h") {
      console.log(
        [
          "Usage: pareto-frontier.mjs [options]",
          "  --ledger <path>                  Path to experiment_ledger.jsonl (default: evals/terminal-bench/baselines/experiment_ledger.jsonl)",
          "  --no-ledger                      Only read --summaries files (ignore ledger)",
          "  --summaries <p1,p2,...>          Batch summary JSON files or directories containing *.json summaries",
          "  --split <name>                   Filter to one suiteSplit (e.g. tb2_anchor12_dev, tb41_dev_canary8)",
          "  --tb-commit <sha>                Filter to one pinned Terminal-Bench upstream commit",
          "  --x-axis <cost|latency>          X-axis metric (default: cost)",
          "  --cost-mode <total|api|compute>  Which USD cost component to plot (default: total)",
          "  --alpha <float>                  McNemar significance threshold (default: 0.05)",
          "  --impute-gpu-hourly-usd <rate>   Impute computeCost = (tAgentSec/3600)*rate for $0 local runs",
          "  --json / --json-out <path>       Emit JSON Pareto report",
          "  --md-out <path>                  Write Markdown scorecard",
          "  --svg-out <path>                 Write SVG Pareto scatter plot"
        ].join("\n")
      )
      process.exit(0)
    }
  }
  return opts
}

const collectSummaryFiles = (inputs) => {
  const files = []
  for (const p of inputs) {
    if (!fs.existsSync(p)) continue
    const st = fs.statSync(p)
    if (st.isFile() && p.endsWith(".json")) {
      files.push(p)
    } else if (st.isDirectory()) {
      const entries = fs.readdirSync(p, { withFileTypes: true })
      for (const e of entries) {
        const full = path.join(p, e.name)
        if (e.isFile() && e.name.endsWith(".json")) {
          files.push(full)
        } else if (e.isDirectory()) {
          const nested = path.join(full, "summary.json")
          if (fs.existsSync(nested)) files.push(nested)
        }
      }
    }
  }
  return [...new Set(files)].sort()
}

const summaryJsonToPoint = (s, imputeGpuRate) => {
  if (!s || s.schema !== "openagents.agent-q.tbench-batch-summary.v1") return null
  const activeTasks = Number(s.activeTasks ?? 0)
  if (activeTasks <= 0) return null
  const kTrials = Math.max(1, Number(s.kTrials ?? 1))
  const totalTrials = activeTasks * kTrials
  const meanTAgentSec = Number(s.meanTAgentSec ?? 0)
  let apiCostPerTask =
    s.totalApiCostUsd !== undefined
      ? Number(s.totalApiCostUsd) / totalTrials
      : Number(s.meanCostPerTaskUsd ?? Number(s.totalCostUsd ?? 0) / totalTrials)
  let computeCostPerTask =
    s.totalComputeCostUsd !== undefined ? Number(s.totalComputeCostUsd) / totalTrials : 0
  if (apiCostPerTask === 0 && computeCostPerTask === 0 && imputeGpuRate && imputeGpuRate > 0) {
    computeCostPerTask = (meanTAgentSec / 3600) * imputeGpuRate
  }
  const costPerTaskUsd = apiCostPerTask + computeCostPerTask
  const perTaskOutcomes = {}
  if (Array.isArray(s.perTaskResults) && s.perTaskResults.length > 0) {
    for (const row of s.perTaskResults) {
      if (row && typeof row.taskSlug === "string") {
        perTaskOutcomes[row.taskSlug] = Number(row.passAt1 ?? (row.passes > 0 ? 1 : 0))
      }
    }
  }
  return {
    id: String(s.expId),
    model: String(s.model || "qwen4-35b-a3b"),
    effort: String(s.effort || "default"),
    provider: String(s.provider || "unknown"),
    suiteSplit: String(s.split || "unknown"),
    activeTasks,
    kTrials,
    passAt1: Number(s.passAt1 ?? 0),
    passAtK: Number(s.passAtK ?? s.passAt1 ?? 0),
    costPerTaskUsd,
    apiCostPerTaskUsd: apiCostPerTask,
    computeCostPerTaskUsd: computeCostPerTask,
    totalCostUsd: costPerTaskUsd * totalTrials,
    meanTAgentSec,
    meanTurns: Number(s.meanTurns ?? 0),
    promptTokens: Number(s.totalPromptTokens ?? 0),
    cachedPromptTokens: Number(s.totalCachedPromptTokens ?? 0),
    decodeTokens: Number(s.totalDecodeTokens ?? 0),
    ...(Object.keys(perTaskOutcomes).length > 0 ? { perTaskOutcomes } : {})
  }
}

const inferSplitTaskCount = (split) => {
  switch (split) {
    case "tb41_dev_canary8":
      return 8
    case "tb41_dev":
      return 23
    case "tb41_confirm":
      return 15
    case "tb41_vault":
      return 12
    case "tb2_anchor12_dev":
      return 12
    case "tb2_vault10_holdout":
      return 10
    default:
      return 1
  }
}

const ledgerRowToPoints = (row, imputeGpuRate) => {
  if (!row || row.schema !== "openagents.agent-q.experiment-ledger.v2") return []
  if (typeof row.passAt1 !== "number" || !row.suiteSplit) return []
  const points = []
  const makePoint = (idSuffix, suiteSplit, passAt1, meanTAgentSec, meanTurns, activeTasks) => {
    const kTrials = Math.max(1, Number(row.kTrials ?? 1))
    const totalTrials = Math.max(1, activeTasks * kTrials)
    const apiCostPerTask =
      row.apiCostUsd !== undefined
        ? Number(row.apiCostUsd) / totalTrials
        : row.costPerTaskUsd !== undefined
          ? Number(row.costPerTaskUsd)
          : Number(row.costUsd ?? 0) / totalTrials
    let computeCostPerTask =
      row.computeCostUsd !== undefined ? Number(row.computeCostUsd) / totalTrials : 0
    if (apiCostPerTask === 0 && computeCostPerTask === 0 && imputeGpuRate && imputeGpuRate > 0) {
      computeCostPerTask = (meanTAgentSec / 3600) * imputeGpuRate
    }
    const costPerTaskUsd = apiCostPerTask + computeCostPerTask
    return {
      id: `${String(row.expId || row.timestamp)}${idSuffix}`,
      model: String(row.model || row.hardwareTier || "qwen4-35b-a3b"),
      effort: String(row.effort || "default"),
      provider: String(row.provider || "local"),
      harnessCommit: String(row.candidateCommit || row.championCommit || "unknown"),
      hardwareTier: String(row.hardwareTier || "unknown"),
      suiteSplit,
      tbGitCommit: String(row.tbGitCommit || ""),
      activeTasks,
      kTrials,
      passAt1: Number(passAt1),
      passAtK: Number(idSuffix ? passAt1 : (row.passAt3 ?? passAt1)),
      costPerTaskUsd,
      apiCostPerTaskUsd: apiCostPerTask,
      computeCostPerTaskUsd: computeCostPerTask,
      totalCostUsd: costPerTaskUsd * totalTrials,
      meanTAgentSec,
      meanTurns,
      promptTokens: Number(row.promptTokens ?? 0),
      cachedPromptTokens: Number(row.cachedPromptTokens ?? 0),
      decodeTokens: Number(row.decodeTokens ?? 0)
    }
  }

  const splitStr = String(row.suiteSplit)
  points.push(
    makePoint(
      "",
      splitStr,
      Number(row.passAt1),
      Number(row.tAgentSec ?? 0),
      Number(row.turns ?? 0),
      Number(row.activeTasks ?? inferSplitTaskCount(splitStr))
    )
  )
  // Historical composite ledger rows also carry explicit `tb2AnchorPassAt1` metrics.
  if (
    typeof row.tb2AnchorPassAt1 === "number" &&
    splitStr !== "tb2_anchor12_dev" &&
    splitStr.includes("tb2_anchor12_dev")
  ) {
    points.push(
      makePoint(
        "::tb2_anchor12_dev",
        "tb2_anchor12_dev",
        Number(row.tb2AnchorPassAt1),
        Number(row.tb2AnchorTAgentSec ?? row.tAgentSec ?? 0),
        Number(row.tb2AnchorTurns ?? row.turns ?? 0),
        12
      )
    )
  }
  return points
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  const byId = new Map()

  if (!opts.noLedger && fs.existsSync(opts.ledger)) {
    const lines = fs.readFileSync(opts.ledger, "utf8").split(/\r?\n/).filter(Boolean)
    for (const line of lines) {
      try {
        for (const pt of ledgerRowToPoints(JSON.parse(line), opts.imputeLocalGpuHourlyUsd)) {
          byId.set(pt.id, pt)
        }
      } catch {
        // skip malformed line
      }
    }
  }

  for (const file of collectSummaryFiles(opts.summaries)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
      const pt = summaryJsonToPoint(parsed, opts.imputeLocalGpuHourlyUsd)
      if (pt) {
        // Prefer summary.json over ledger row because summary.json carries perTaskOutcomes
        const existing = byId.get(pt.id)
        byId.set(pt.id, existing ? { ...existing, ...pt } : pt)
      }
    } catch {
      // skip non-summary JSON files
    }
  }

  const report = computeTBenchParetoFrontier([...byId.values()], {
    ...(opts.split ? { split: opts.split } : {}),
    ...(opts.tbGitCommit ? { tbGitCommit: opts.tbGitCommit } : {}),
    xAxis: opts.xAxis,
    costMode: opts.costMode,
    significanceAlpha: opts.alpha
  })

  if (opts.jsonOut) {
    fs.mkdirSync(path.dirname(opts.jsonOut), { recursive: true })
    fs.writeFileSync(opts.jsonOut, `${JSON.stringify(report, null, 2)}\n`, "utf8")
  }
  const md = renderTBenchParetoMarkdown(report)
  if (opts.mdOut) {
    fs.mkdirSync(path.dirname(opts.mdOut), { recursive: true })
    fs.writeFileSync(opts.mdOut, md, "utf8")
  }
  if (opts.svgOut) {
    fs.mkdirSync(path.dirname(opts.svgOut), { recursive: true })
    fs.writeFileSync(opts.svgOut, renderTBenchParetoSvg(report), "utf8")
  }

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2))
  } else {
    console.log(md)
  }
}

main()
