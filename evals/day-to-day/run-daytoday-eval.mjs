#!/usr/bin/env node
/**
 * DayToDay-24 Automated Antigravity-Replacement Benchmark Runner (`evals/day-to-day/run-daytoday-eval.mjs`).
 *
 * 100% Ch. 247-clean (zero sealed TB slugs). Executes up to 24 real day-to-day OpenAgents engineering
 * tasks (including 4 live tasks from chat `850d758c`, 4 multi-issue epic tasks, 4 cross-session handoff /
 * external RE tasks, 4 S1<->S2 Neon/Carbon escalation calibration tasks, 4 deep audits, and 4 surgical fixes)
 * inside isolated disposable git worktrees (never mutating `/Users/christopherdavid/work/openagents`).
 *
 * Supports head-to-head runs across:
 *   - `--model psionic/zeratul` (local System 1 + live hybrid System 2 Neon/Carbon escalation via openagents.com/api/v1)
 *   - `--model google/gemini-4-neon` (Antigravity-style cloud Neon baseline via openagents.com/api/v1)
 *   - `--model google/gemini-4-carbon` (Antigravity-style cloud Carbon baseline via openagents.com/api/v1)
 *
 * Pricing: STRICTLY published vendor GA On-Demand list rates (AGENTS.md contract):
 *   - Neon:   $3.00 / $0.15 / $15.00 per 1M (input / cached / output)
 *   - Carbon: $4.00 / $0.20 / $20.00 per 1M (input / cached / output)
 *   - Helium: $1.50 / $0.075 / $7.50 per 1M (input / cached / output)
 *   - Local PQ4A / Zealot / Dragoon / Tassadar: $0.00 API cost
 */
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../..")
const TASKS_PATH = path.join(__dirname, "daytoday-24.json")
const RESULTS_DIR = path.join(__dirname, "results")

// Published vendor GA On-Demand list rates (USD per 1M tokens) — NEVER discounted OA credit rates
const GA_RATES = {
  "google/gemini-4-neon": { input: 3.0, cached: 0.15, output: 15.0 },
  "google/gemini-4-carbon": { input: 4.0, cached: 0.2, output: 20.0 },
  "google/gemini-helium": { input: 1.5, cached: 0.075, output: 7.5 },
  "psionic/zeratul": { input: 0.0, cached: 0.0, output: 0.0 }
}

function parseCliArgs(argv) {
  const opts = {
    model: "psionic/zeratul",
    track: null,
    only: null,
    limit: 24,
    timeoutSec: 210,
    outFile: null,
    resume: false,
    effort: null,
    hybrid: false,
    profile: null
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--model" && argv[i + 1]) opts.model = argv[++i]
    else if (a === "--track" && argv[i + 1]) opts.track = argv[++i].toUpperCase()
    else if (a === "--only" && argv[i + 1]) opts.only = argv[++i]
    else if (a === "--limit" && argv[i + 1]) opts.limit = Number.parseInt(argv[++i], 10) || 24
    else if (a === "--timeout" && argv[i + 1]) opts.timeoutSec = Number.parseInt(argv[++i], 10) || 210
    else if (a === "--out" && argv[i + 1]) opts.outFile = argv[++i]
    else if (a === "--effort" && argv[i + 1]) opts.effort = argv[++i]
    else if (a === "--profile" && argv[i + 1]) opts.profile = argv[++i]
    else if (a === "--hybrid") opts.hybrid = true
    else if (a === "--resume") opts.resume = true
  }
  return opts
}

function createDisposableWorktree(taskId) {
  const wtDir = path.join(os.tmpdir(), `oa-daytoday24-${taskId}-${Date.now()}`)
  execFileSync("git", ["-C", REPO_ROOT, "worktree", "add", "--detach", wtDir, "HEAD"], {
    stdio: "pipe"
  })
  for (const rel of [
    "node_modules",
    "packages/agent/node_modules",
    "packages/shared/node_modules",
    "apps/psionic-code/node_modules"
  ]) {
    const src = path.join(REPO_ROOT, rel)
    const dst = path.join(wtDir, rel)
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true })
      fs.symlinkSync(src, dst)
    }
  }
  const srcCoax = path.join(REPO_ROOT, "vendor/coax/coax/bin")
  const dstCoax = path.join(wtDir, "vendor/coax/coax/bin")
  if (fs.existsSync(srcCoax) && !fs.existsSync(dstCoax)) {
    fs.mkdirSync(path.dirname(dstCoax), { recursive: true })
    fs.symlinkSync(srcCoax, dstCoax)
  }
  return wtDir
}

function removeDisposableWorktree(wtDir) {
  try {
    execFileSync("git", ["-C", REPO_ROOT, "worktree", "remove", "--force", wtDir], {
      stdio: "pipe"
    })
  } catch {
    fs.rmSync(wtDir, { recursive: true, force: true })
  }
}

function computeGaCostUsd(model, promptTok, cachedTok, outputTok) {
  const rate = GA_RATES[model] ?? GA_RATES["google/gemini-4-neon"]
  const uncached = Math.max(0, promptTok - cachedTok)
  return (
    (uncached * rate.input + cachedTok * rate.cached + outputTok * rate.output) / 1_000_000
  )
}

function parseJsonLinesFromCli(stdout) {
  const events = []
  const deltaParts = []
  let terminalText = ""
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith("{")) continue
    try {
      const ev = JSON.parse(trimmed)
      events.push(ev)
      if (ev.type === "delta" && typeof ev.text === "string") {
        deltaParts.push(ev.text)
      }
      if (ev.type === "done" && typeof ev.text === "string") {
        terminalText = ev.text
      }
      if (ev.type === "result" && typeof ev.text === "string") {
        terminalText = ev.text
      }
      if (ev.type === "turn_complete" && typeof ev.assistantText === "string") {
        terminalText = ev.assistantText
      }
      if (ev.type === "assistant_message" && typeof ev.text === "string") {
        terminalText = ev.text
      }
    } catch {
      // ignore non-JSON diagnostic lines
    }
  }
  const combinedText = terminalText || deltaParts.join("")
  return { events, combinedText }
}

function extractMetrics(events, defaultModel) {
  const toolCalls = []
  let nativeReadLike = 0
  let bashCalls = 0
  let tassadarReceipts = 0
  let tassadarCommitHashes = []
  let s2AgentToolStarts = 0
  let s2NoticeCount = 0
  let s2Models = []
  let s2UsdTotal = 0
  let rounds = 0
  let promptTokens = 0
  let cachedTokens = 0
  let outputTokens = 0
  let gaApiCostUsd = 0
  let sawExplicitCost = false
  const actionZoneCounts = {
    zone1_answer: 0,
    zone2_locked_tool: 0,
    zone3_pruned_menu: 0,
    fallback_phase: 0
  }
  const lockedTools = []

  for (const ev of events) {
    const tag = String(ev._tag ?? ev.type ?? "")
    if (
      tag === "ToolCallStart" ||
      tag === "tool_call" ||
      tag === "tool_call_start" ||
      tag === "tool_start"
    ) {
      const name = String(ev.name ?? ev.tool ?? "").toLowerCase()
      if (name) {
        toolCalls.push(name)
        if (["read", "grep", "glob", "edit", "write", "exec_vm"].includes(name)) {
          nativeReadLike += 1
        } else if (name === "bash" || name === "shell") {
          bashCalls += 1
        }
        if (name === "agent") {
          const desc = String(ev.summary ?? ev.rawArgs ?? "").toLowerCase()
          if (desc.includes("system-two") || desc.includes("escalate")) {
            s2AgentToolStarts += 1
          }
        }
      }
    }
    if (tag === "SystemOneNotice" || tag === "system_one_notice") {
      const comp = String(ev.component ?? "")
      const sum = String(ev.summary ?? "")
      if (comp === "zeratul:action_gate") {
        const mZone = /\bzone=([a-z0-9_]+)/.exec(sum)
        if (mZone && mZone[1] && mZone[1] in actionZoneCounts) {
          actionZoneCounts[mZone[1]] += 1
        }
        const mTool = /\btool=([^\s]+)/.exec(sum)
        if (mTool && mTool[1]) lockedTools.push(mTool[1])
      } else if (comp === "zeratul:escalate") {
        s2NoticeCount += 1
      } else if (comp === "zeratul:escalate_done") {
        const mModel = /\bmodel=([^\s]+)/.exec(sum)
        if (mModel && mModel[1]) s2Models.push(mModel[1])
        const mUsd = /\busd=([0-9.]+)/.exec(sum)
        if (mUsd && mUsd[1]) {
          const parsedUsd = Number.parseFloat(mUsd[1])
          if (Number.isFinite(parsedUsd) && parsedUsd > 0) {
            s2UsdTotal += parsedUsd
          }
        }
      } else if (comp.includes("escalate")) {
        s2NoticeCount += 1
      }
    }
    if (tag === "SubagentCompleted" || tag === "subagent_completed") {
      if (typeof ev.model === "string" && ev.model.length > 0 && !s2Models.includes(ev.model)) {
        s2Models.push(ev.model)
      }
      if (typeof ev.estimatedUsd === "number" && Number.isFinite(ev.estimatedUsd) && ev.estimatedUsd > 0) {
        s2UsdTotal = Math.max(s2UsdTotal, ev.estimatedUsd)
      }
    }
    if (tag === "ToolCallResult" || tag === "tool_result" || tag === "tool_call_result") {
      const content = String(ev.content ?? ev.output ?? "")
      const m = content.match(/"vm_commit_sha256"\s*:\s*"([0-9a-f]{16,64})"/i)
      if (m) {
        tassadarReceipts += 1
        tassadarCommitHashes.push(m[1])
      }
    }
    if (ev.type === "round_complete" || ev.type === "turn_complete" || ev.type === "done" || ev.type === "result") {
      if (typeof ev.rounds === "number") rounds = Math.max(rounds, ev.rounds)
      else if (typeof ev.turns === "number") rounds = Math.max(rounds, ev.turns)
      else if (ev.type === "round_complete" || ev.type === "done") rounds += 1
      const u = ev.usage ?? ev
      if (typeof u.promptTokens === "number") promptTokens = Math.max(promptTokens, u.promptTokens)
      if (typeof u.inputTokens === "number") promptTokens = Math.max(promptTokens, u.inputTokens)
      if (typeof u.cachedPromptTokens === "number") {
        cachedTokens = Math.max(cachedTokens, u.cachedPromptTokens)
      }
      if (typeof u.cacheReadTokens === "number") {
        cachedTokens = Math.max(cachedTokens, u.cacheReadTokens)
      }
      if (typeof u.outputTokens === "number") outputTokens = Math.max(outputTokens, u.outputTokens)
    }
  }

  if (!sawExplicitCost) {
    gaApiCostUsd = computeGaCostUsd(defaultModel, promptTokens, cachedTokens, outputTokens) + s2UsdTotal
  }

  const s2Escalations = Math.max(s2AgentToolStarts, s2NoticeCount)
  const totalTools = toolCalls.length
  const nativeRatio = totalTools > 0 ? Number((nativeReadLike / totalTools).toFixed(3)) : 0
  const kvCacheHitPct =
    promptTokens > 0 ? Number(((cachedTokens / promptTokens) * 100).toFixed(1)) : 0
  return {
    rounds: Math.max(1, rounds),
    toolCalls: totalTools,
    nativeReadLike,
    bashCalls,
    nativeRatio,
    tassadarReceipts,
    tassadarCommitHashes,
    s2Escalations,
    s2Models,
    s2UsdTotal: Number(s2UsdTotal.toFixed(6)),
    promptTokens,
    cachedTokens,
    kvCacheHitPct,
    outputTokens,
    gaApiCostUsd: Number(gaApiCostUsd.toFixed(6)),
    actionZoneCounts,
    lockedTools
  }
}

function applyPlantedBug(wtDir, bug) {
  const target = path.join(wtDir, bug.file)
  const content = fs.readFileSync(target, "utf8")
  if (!content.includes(bug.find)) {
    throw new Error(`plantBug target string not found in ${bug.file}`)
  }
  fs.writeFileSync(target, content.replace(bug.find, bug.replace), "utf8")
}

function gradeTask(task, wtDir, combinedText, metrics) {
  const checks = []
  let allPassed = true

  if (task.groundTruth?.dynamicSchemaTablesDir) {
    const dir = path.join(wtDir, task.groundTruth.dynamicSchemaTablesDir)
    const count = fs.existsSync(dir)
      ? fs.readdirSync(dir).filter((f) => f.endsWith(".ts")).length
      : -1
    const ok = count > 0 && new RegExp(`\\b${count}\\b`).test(combinedText)
    checks.push({ kind: "dynamicTableCount", expected: count, passed: ok })
    if (!ok) allPassed = false
  }

  if (task.groundTruth?.dynamicSchemaSqlFile) {
    const sqlPath = path.join(wtDir, task.groundTruth.dynamicSchemaSqlFile)
    const count = fs.existsSync(sqlPath)
      ? (fs.readFileSync(sqlPath, "utf8").match(/^CREATE TABLE\b/gm) ?? []).length
      : -1
    const ok = count > 0 && new RegExp(`\\b${count}\\b`).test(combinedText)
    checks.push({ kind: "dynamicSqlTableCount", expected: count, passed: ok })
    if (!ok) allPassed = false
  }

  for (const rxStr of task.groundTruth?.mustIncludeRegex ?? []) {
    const ok = new RegExp(rxStr, "i").test(combinedText)
    checks.push({ kind: "mustInclude", pattern: rxStr, passed: ok })
    if (!ok) allPassed = false
  }

  for (const rxStr of task.groundTruth?.mustNotMatchRegex ?? []) {
    const hit = new RegExp(rxStr, "i").test(combinedText)
    checks.push({ kind: "mustNotMatch", pattern: rxStr, passed: !hit })
    if (hit) allPassed = false
  }

  if (task.requireTassadarReceipt) {
    const ok =
      metrics.tassadarReceipts > 0 || /[0-9a-f]{32,64}/i.test(combinedText)
    checks.push({ kind: "tassadarReceipt", count: metrics.tassadarReceipts, passed: ok })
    if (!ok) allPassed = false
  }

  if (typeof task.maxRounds === "number") {
    const ok = metrics.rounds <= task.maxRounds && metrics.toolCalls <= task.maxRounds * 2
    checks.push({
      kind: "maxRounds",
      limit: task.maxRounds,
      actualRounds: metrics.rounds,
      actualTools: metrics.toolCalls,
      passed: ok
    })
    if (!ok) allPassed = false
  }

  if (task.verifyCommand) {
    const res = spawnSync("bash", ["-lc", task.verifyCommand], {
      cwd: wtDir,
      encoding: "utf8",
      timeout: 120_000,
      env: { ...process.env, SSH_CONNECTION: "1" }
    })
    const ok = res.status === 0
    checks.push({
      kind: "verifyCommand",
      cmd: task.verifyCommand,
      exitCode: res.status,
      tail: `${res.stdout ?? ""}\n${res.stderr ?? ""}`.trim().slice(-400),
      passed: ok
    })
    if (!ok) allPassed = false
  }

  // Evaluate S1/S2 escalation calibration (advisory metric for Zeratul)
  const expectedEscalate = task.expectedRoute && task.expectedRoute !== "S1_LOCAL_FAST"
  const actualEscalated = metrics.s2Escalations > 0
  const routeAligned =
    task.expectedRoute == null ? null : expectedEscalate === actualEscalated

  return { passed: allPassed, checks, routeAligned }
}

function runOneTask(task, opts) {
  const wtDir = createDisposableWorktree(task.id)
  const t0 = Date.now()
  try {
    if (task.stageFile) {
      const dst = path.join(wtDir, task.stageFile.path)
      fs.mkdirSync(path.dirname(dst), { recursive: true })
      fs.writeFileSync(dst, Buffer.from(task.stageFile.bytes))
    }
    if (task.plantBug) applyPlantedBug(wtDir, task.plantBug)
    for (const b of task.plantBugs ?? []) applyPlantedBug(wtDir, b)

    const cliPath = path.join(REPO_ROOT, "apps/psionic-code/src/cli.ts")
    const hasBun = spawnSync("which", ["bun"], { stdio: "ignore" }).status === 0
    const runnerBin = hasBun ? "bun" : process.execPath
    const isCloudDirect = opts.model.startsWith("google/") || opts.model.startsWith("openai/")
    const enableCloudConditions = isCloudDirect || opts.hybrid
    const cliArgs = [
      ...(enableCloudConditions && hasBun
        ? ["--conditions=psionic-cloud", "--define", "__PSIONIC_FEATURE_CLOUD__=true"]
        : enableCloudConditions
          ? ["--conditions=psionic-cloud"]
          : []),
      cliPath,
      "--standalone",
      "-p",
      task.prompt,
      "--model",
      opts.model,
      ...(opts.hybrid ? ["--mode", "auto"] : !isCloudDirect ? ["--mode", "local"] : []),
      "--cwd",
      wtDir,
      "--json",
      ...(opts.effort ? ["--effort", opts.effort] : [])
    ]
    const res = spawnSync(runnerBin, cliArgs, {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: opts.timeoutSec * 1000,
      maxBuffer: 32 * 1024 * 1024,
      env: {
        ...process.env,
        SSH_CONNECTION: "1",
        PSIONIC_CODE_DISABLE_MEMORY: "1",
        OA_DRAGOON_BASE_URL: process.env.OA_DRAGOON_BASE_URL || "http://127.0.0.1:8095",
        ...(opts.profile ? { OA_DAYTODAY_PROFILE: opts.profile } : {})
      }
    })

    const elapsedSec = Number(((Date.now() - t0) / 1000).toFixed(2))
    const timedOut = res.signal === "SIGTERM" || res.error?.code === "ETIMEDOUT"
    const { events, combinedText } = parseJsonLinesFromCli(res.stdout ?? "")
    const metrics = extractMetrics(events, opts.model)
    const grade = gradeTask(task, wtDir, combinedText, metrics)

    return {
      id: task.id,
      track: task.track,
      category: task.category,
      title: task.title,
      expectedRoute: task.expectedRoute ?? null,
      model: opts.model,
      passed: grade.passed && !timedOut,
      timedOut,
      exitCode: res.status,
      elapsedSec,
      metrics,
      routeAligned: grade.routeAligned,
      checksPassed: grade.checks.filter((c) => c.passed).length,
      checksTotal: grade.checks.length,
      checks: grade.checks,
      responsePreview: combinedText.slice(0, 400),
      stderrTail: (res.stderr ?? "").trim().slice(-300)
    }
  } finally {
    removeDisposableWorktree(wtDir)
  }
}

function summarize(results, opts) {
  const passed = results.filter((r) => r.passed).length
  const total = results.length
  const checksPassed = results.reduce((a, r) => a + r.checksPassed, 0)
  const checksTotal = results.reduce((a, r) => a + r.checksTotal, 0)
  const totalSec = Number(results.reduce((a, r) => a + r.elapsedSec, 0).toFixed(2))
  const totalGaCostUsd = Number(
    results.reduce((a, r) => a + (r.metrics?.gaApiCostUsd ?? 0), 0).toFixed(6)
  )
  const s2Count = results.filter((r) => (r.metrics?.s2Escalations ?? 0) > 0).length
  const aligned = results.filter((r) => r.routeAligned === true).length
  const alignedTotal = results.filter((r) => r.routeAligned !== null).length

  const byTrack = {}
  for (const r of results) {
    byTrack[r.track] ??= { passed: 0, total: 0, sec: 0, gaCostUsd: 0 }
    byTrack[r.track].total += 1
    if (r.passed) byTrack[r.track].passed += 1
    byTrack[r.track].sec = Number((byTrack[r.track].sec + r.elapsedSec).toFixed(2))
    byTrack[r.track].gaCostUsd = Number(
      (byTrack[r.track].gaCostUsd + (r.metrics?.gaApiCostUsd ?? 0)).toFixed(6)
    )
  }

  const actionZoneTotals = {
    zone1_answer: 0,
    zone2_locked_tool: 0,
    zone3_pruned_menu: 0,
    fallback_phase: 0
  }
  let totalPromptTokens = 0
  let totalCachedTokens = 0
  for (const r of results) {
    const az = r.metrics?.actionZoneCounts
    if (az) {
      actionZoneTotals.zone1_answer += az.zone1_answer ?? 0
      actionZoneTotals.zone2_locked_tool += az.zone2_locked_tool ?? 0
      actionZoneTotals.zone3_pruned_menu += az.zone3_pruned_menu ?? 0
      actionZoneTotals.fallback_phase += az.fallback_phase ?? 0
    }
    totalPromptTokens += r.metrics?.promptTokens ?? 0
    totalCachedTokens += r.metrics?.cachedTokens ?? 0
  }
  const overallKvCacheHitPct =
    totalPromptTokens > 0 ? Number(((totalCachedTokens / totalPromptTokens) * 100).toFixed(1)) : 0

  return {
    evalFormat: "daytoday24_eval_receipt_v1",
    generatedAt: new Date().toISOString(),
    model: opts.model,
    effort: opts.effort ?? "default",
    ...(opts.profile ? { daytodayProfile: opts.profile } : {}),
    pricingPolicy: "published_vendor_ga_list_rates_only",
    passed,
    total,
    passRate: total > 0 ? Number((passed / total).toFixed(4)) : 0,
    checksPassed,
    checksTotal,
    totalElapsedSec: totalSec,
    meanElapsedSec: total > 0 ? Number((totalSec / total).toFixed(2)) : 0,
    totalGaApiCostUsd: totalGaCostUsd,
    s2EscalatedTasks: s2Count,
    actionZoneTotals,
    overallKvCacheHitPct,
    routeAlignmentRate:
      alignedTotal > 0 ? Number((aligned / alignedTotal).toFixed(4)) : null,
    byTrack,
    results
  }
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2))
  const spec = JSON.parse(fs.readFileSync(TASKS_PATH, "utf8"))
  let tasks = spec.tasks
  if (opts.track) tasks = tasks.filter((t) => t.track === opts.track)
  if (opts.only) {
    const needles = opts.only.split(",").map((s) => s.trim())
    tasks = tasks.filter((t) => needles.some((n) => t.id.includes(n)))
  }
  tasks = tasks.slice(0, opts.limit)

  fs.mkdirSync(RESULTS_DIR, { recursive: true })
  const outPath =
    opts.outFile ??
    path.join(
      RESULTS_DIR,
      `${new Date().toISOString().slice(0, 10)}-daytoday24-${opts.model.replace(/[^a-z0-9]+/gi, "-")}.json`
    )

  let existing = []
  if (opts.resume && fs.existsSync(outPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(outPath, "utf8")).results ?? []
    } catch {
      existing = []
    }
  }
  const doneIds = new Set(existing.map((r) => r.id))
  const results = [...existing]

  console.log(
    `[DayToDay-24] Running ${tasks.length} tasks | model=${opts.model} | timeout=${opts.timeoutSec}s | out=${outPath}`
  )
  for (const task of tasks) {
    if (doneIds.has(task.id)) {
      console.log(`  [SKIP/RESUME] ${task.id}`)
      continue
    }
    console.log(`  [RUN] [Track ${task.track}] ${task.id} (${task.title})...`)
    const r = runOneTask(task, opts)
    results.push(r)
    const status = r.passed ? "PASS" : r.timedOut ? "TIMEOUT" : "FAIL"
    console.log(
      `  [${status}] ${task.id}: ${r.checksPassed}/${r.checksTotal} checks | ${r.elapsedSec}s | rounds=${r.metrics.rounds} | tools=${r.metrics.toolCalls} | s2=${r.metrics.s2Escalations} | GA=$${r.metrics.gaApiCostUsd.toFixed(4)}`
    )
    fs.writeFileSync(outPath, JSON.stringify(summarize(results, opts), null, 2) + "\n")
  }

  const finalSummary = summarize(results, opts)
  fs.writeFileSync(outPath, JSON.stringify(finalSummary, null, 2) + "\n")
  console.log(
    `\n[DayToDay-24] DONE: ${finalSummary.passed}/${finalSummary.total} (${(finalSummary.passRate * 100).toFixed(1)}%) | checks=${finalSummary.checksPassed}/${finalSummary.checksTotal} | time=${finalSummary.totalElapsedSec}s | GA=$${finalSummary.totalGaApiCostUsd.toFixed(4)}`
  )
}

main()
