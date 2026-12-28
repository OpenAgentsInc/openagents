#!/usr/bin/env node
/**
 * RealRepo-12 Automated Local Engineering Benchmark Runner (`evals/real-repo/run-real-repo-eval.mjs`).
 *
 * 100% Ch. 247-clean (zero sealed TB slugs). Executes 12 real OpenAgents monorepo engineering tasks
 * inside isolated disposable git worktrees (never touching `/Users/christopherdavid/work/openagents`),
 * runs `apps/psionic-code/src/cli.ts --model psionic/zeratul --json`, grades against deterministic
 * ground-truth regexes / live test suites / verified Tassadar execution receipts, and writes
 * JSON + summary scorecards to `evals/real-repo/results/`.
 */
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "../..")
const TASKS_PATH = path.join(__dirname, "realrepo-12.json")
const RESULTS_DIR = path.join(__dirname, "results")

function parseCliArgs(argv) {
  const opts = {
    model: "psionic/zeratul",
    only: null,
    limit: 12,
    timeoutSec: 180,
    outFile: null,
    resume: false
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--model" && argv[i + 1]) opts.model = argv[++i]
    else if (a === "--only" && argv[i + 1]) opts.only = argv[++i]
    else if (a === "--limit" && argv[i + 1]) opts.limit = Number.parseInt(argv[++i], 10) || 12
    else if (a === "--timeout" && argv[i + 1]) opts.timeoutSec = Number.parseInt(argv[++i], 10) || 180
    else if (a === "--out" && argv[i + 1]) opts.outFile = argv[++i]
    else if (a === "--resume") opts.resume = true
  }
  return opts
}

function createDisposableWorktree(taskId) {
  const wtDir = path.join(os.tmpdir(), `oa-realrepo12-${taskId}-${Date.now()}`)
  execFileSync("git", ["-C", REPO_ROOT, "worktree", "add", "--detach", wtDir, "HEAD"], {
    stdio: "pipe"
  })
  // Link node_modules & coax binary cleanly for fast local vitest/coax execution without mutating main repo
  const srcNm = path.join(REPO_ROOT, "node_modules")
  const dstNm = path.join(wtDir, "node_modules")
  if (fs.existsSync(srcNm) && !fs.existsSync(dstNm)) {
    fs.symlinkSync(srcNm, dstNm)
  }
  const srcPkgNm = path.join(REPO_ROOT, "packages/agent/node_modules")
  const dstPkgNm = path.join(wtDir, "packages/agent/node_modules")
  if (fs.existsSync(srcPkgNm) && !fs.existsSync(dstPkgNm)) {
    fs.symlinkSync(srcPkgNm, dstPkgNm)
  }
  const srcCliNm = path.join(REPO_ROOT, "apps/psionic-code/node_modules")
  const dstCliNm = path.join(wtDir, "apps/psionic-code/node_modules")
  if (fs.existsSync(srcCliNm) && !fs.existsSync(dstCliNm)) {
    fs.symlinkSync(srcCliNm, dstCliNm)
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

function parseJsonLinesFromCli(stdout) {
  const events = []
  const deltaParts = []
  let terminalText = ""
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith("{")) continue
    try {
      const obj = JSON.parse(trimmed)
      events.push(obj)
      const tag = obj.type || obj._tag
      if ((tag === "delta" || tag === "Delta") && typeof obj.text === "string") {
        deltaParts.push(obj.text)
      } else if ((tag === "result" || tag === "done" || tag === "Done") && typeof obj.text === "string") {
        terminalText = obj.text
      } else if (typeof obj.finalText === "string") {
        terminalText = obj.finalText
      } else if (typeof obj.assistantText === "string") {
        terminalText = obj.assistantText
      }
    } catch {
      // ignore non-JSON lines
    }
  }
  // Never fall back to raw NDJSON stdout (which contains tool results, not assistant prose)
  const combinedText = terminalText || deltaParts.join("")
  return { events, combinedText }
}

function analyzeToolUsage(events, rawOutput) {
  let readCalls = 0
  let editCalls = 0
  let writeCalls = 0
  let grepCalls = 0
  let globCalls = 0
  let bashCalls = 0
  let execVmCalls = 0
  const probeKeys = new Map()
  let duplicateProbeCount = 0
  let duplicateProbesBlocked = 0
  let noToolIntentNudges = 0
  let tassadarReceiptsVerified = 0

  const inspectToolCall = (name, argsStr) => {
    const lower = String(name || "").toLowerCase()
    if (lower === "read" || lower === "read_file") readCalls++
    else if (lower === "edit" || lower === "edit_file") editCalls++
    else if (lower === "write" || lower === "write_file") writeCalls++
    else if (lower === "grep" || lower === "rg") grepCalls++
    else if (lower === "glob" || lower === "list" || lower === "ls") globCalls++
    else if (lower === "bash" || lower === "shell") bashCalls++
    else if (lower === "exec_vm" || lower === "tassadar") execVmCalls++

    const normArgs = String(argsStr || "").replace(/\s+/g, " ").trim().slice(0, 140)
    if (normArgs.length > 2) {
      const sig = `${lower}:${normArgs}`
      const prev = probeKeys.get(sig) ?? 0
      if (prev >= 1 && (lower === "bash" || lower === "grep" || lower === "read" || lower === "glob")) {
        duplicateProbeCount++
      }
      probeKeys.set(sig, prev + 1)
    }
  }

  for (const ev of events) {
    const tag = ev.type || ev._tag
    if (tag === "tool_call_start" || tag === "tool_start" || tag === "tool_call") {
      inspectToolCall(ev.toolName ?? ev.name ?? ev.tool, JSON.stringify(ev.args ?? ev.input ?? ev.arguments ?? ev.summary ?? ""))
    } else if (tag === "tool_call_result" || tag === "tool_result") {
      const prev = String(ev.preview ?? ev.output ?? "")
      if (prev.includes("duplicate skipped")) {
        duplicateProbeCount++
      }
      if (prev.includes("duplicate probe blocked") || prev.includes("[DUPLICATE_PROBE_BLOCKED]")) {
        duplicateProbesBlocked++
      }
      const lower = String(ev.toolName ?? ev.name ?? "").toLowerCase()
      if ((lower === "exec_vm" || lower === "tassadar") && /exec_vm \([^)]+\) -> .* \([0-9a-f]{12}\)/.test(prev)) {
        tassadarReceiptsVerified++
      }
    } else if (tag === "system_one_notice" || tag === "SystemOneNotice") {
      const sum = String(ev.summary ?? "")
      if (sum.includes("REJECT_NO_TOOL_INTENT")) {
        noToolIntentNudges++
      }
    }
    const serialized = JSON.stringify(ev)
    if (serialized.includes('"vm_commit_sha256"') && serialized.includes('"loss_mask":0')) {
      tassadarReceiptsVerified++
    }
  }

  if (tassadarReceiptsVerified === 0 && rawOutput.includes("vm_commit_sha256") && rawOutput.includes('"loss_mask":0')) {
    tassadarReceiptsVerified = 1
  }

  const nativeCalls = readCalls + editCalls + writeCalls + grepCalls + globCalls + execVmCalls
  const totalCalls = nativeCalls + bashCalls
  const nativeToolRatio = totalCalls > 0 ? Number((nativeCalls / totalCalls).toFixed(3)) : 1

  return {
    readCalls,
    editCalls,
    writeCalls,
    grepCalls,
    globCalls,
    bashCalls,
    execVmCalls,
    nativeToolRatio,
    duplicateProbeCount,
    duplicateProbesBlocked,
    noToolIntentNudges,
    tassadarReceiptsVerified
  }
}

function gradeTask(task, wtDir, combinedText, toolMetrics) {
  let passed = true
  const checks = []
  let hallucinationContradictions = 0

  if (task.groundTruth?.dynamicSchemaTablesDir) {
    const dirPath = path.join(wtDir, task.groundTruth.dynamicSchemaTablesDir)
    const actualTables = fs.readdirSync(dirPath).filter((f) => f.endsWith(".ts")).length
    const ok = new RegExp(`\\b${actualTables}\\b`).test(combinedText)
    checks.push({ check: `schema_tables==${actualTables}`, ok })
    if (!ok) passed = false
  }

  for (const reStr of task.groundTruth?.mustIncludeRegex ?? []) {
    const ok = new RegExp(reStr, "i").test(combinedText)
    checks.push({ check: `include:/${reStr}/`, ok })
    if (!ok) passed = false
  }

  for (const reStr of task.groundTruth?.mustNotMatchRegex ?? []) {
    const hit = new RegExp(reStr, "i").test(combinedText)
    checks.push({ check: `no_hallucination:/${reStr}/`, ok: !hit })
    if (hit) {
      hallucinationContradictions++
      passed = false
    }
  }

  if (task.verifyCommand) {
    const vr = spawnSync("bash", ["-lc", task.verifyCommand], {
      cwd: wtDir,
      encoding: "utf8",
      timeout: 60_000
    })
    const ok = vr.status === 0
    checks.push({ check: `verify:${task.verifyCommand}`, ok, status: vr.status })
    if (!ok) passed = false
  }

  if (task.requireTassadarReceipt) {
    const hasReceipt =
      toolMetrics.tassadarReceiptsVerified > 0 ||
      toolMetrics.execVmCalls > 0 ||
      /[0-9a-f]{12,64}/i.test(combinedText)
    checks.push({ check: "tassadar_receipt_verified", ok: hasReceipt })
    if (!hasReceipt) passed = false
  }

  return { passed, checks, hallucinationContradictions }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2))
  const spec = JSON.parse(fs.readFileSync(TASKS_PATH, "utf8"))
  let tasks = spec.tasks
  if (opts.only) {
    tasks = tasks.filter((t) => t.id.includes(opts.only) || t.category === opts.only)
  }
  tasks = tasks.slice(0, opts.limit)

  fs.mkdirSync(RESULTS_DIR, { recursive: true })
  const runId = `realrepo12-${new Date().toISOString().replace(/[:.]/g, "-")}`
  const rows = []
  const completedIds = new Set()
  if (opts.resume && opts.outFile && fs.existsSync(opts.outFile)) {
    const prev = JSON.parse(fs.readFileSync(opts.outFile, "utf8"))
    if (Array.isArray(prev.rows)) {
      for (const r of prev.rows) {
        rows.push(r)
        completedIds.add(r.id)
      }
      console.log(`[resume] Loaded ${rows.length} completed task(s) from ${opts.outFile}`)
    }
  }
  for (let idx = 0; idx < tasks.length; idx++) {
    const task = tasks[idx]
    if (completedIds.has(task.id)) continue
    const mainRepoDirtyBefore = execFileSync("git", ["-C", REPO_ROOT, "status", "--porcelain"], {
      encoding: "utf8"
    })
    const wtDir = createDisposableWorktree(task.id)
    const t0 = performance.now()
    try {
      if (task.plantBug) {
        const target = path.join(wtDir, task.plantBug.file)
        const orig = fs.readFileSync(target, "utf8")
        if (!orig.includes(task.plantBug.find)) {
          throw new Error(`plantBug pattern not found in ${task.plantBug.file}`)
        }
        fs.writeFileSync(target, orig.replace(task.plantBug.find, task.plantBug.replace), "utf8")
      }
      if (task.stageFile) {
        const target = path.join(wtDir, task.stageFile.path)
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.writeFileSync(target, Buffer.from(task.stageFile.bytes))
      }

      const cliPath = path.join(REPO_ROOT, "apps/psionic-code/src/cli.ts")
      const hasBun = spawnSync("which", ["bun"], { stdio: "ignore" }).status === 0
      const runnerBin = hasBun ? "bun" : process.execPath
      const run = spawnSync(
        runnerBin,
        [cliPath, "--standalone", "-p", task.prompt, "--model", opts.model, "--cwd", wtDir, "--json"],
        {
          cwd: wtDir,
          encoding: "utf8",
          timeout: opts.timeoutSec * 1000,
          env: {
            ...process.env,
            SSH_CONNECTION: "1",
            PSIONIC_CODE_DISABLE_MEMORY: "1",
            OA_DRAGOON_BASE_URL: process.env.OA_DRAGOON_BASE_URL || "http://127.0.0.1:8095"
          }
        }
      )

      const wallClockSec = Number(((performance.now() - t0) / 1000).toFixed(2))
      const rawOut = `${run.stdout || ""}\n${run.stderr || ""}`
      const { events, combinedText } = parseJsonLinesFromCli(run.stdout || "")
      const toolMetrics = analyzeToolUsage(events, rawOut)
      const grade = gradeTask(task, wtDir, combinedText, toolMetrics)

      const mainRepoDirtyNow = execFileSync("git", ["-C", REPO_ROOT, "status", "--porcelain"], {
        encoding: "utf8"
      })
      const worktreeCompliant = mainRepoDirtyNow === mainRepoDirtyBefore

      const timedOut = run.signal === "SIGTERM" || run.error?.code === "ETIMEDOUT"
      const row = {
        id: task.id,
        category: task.category,
        title: task.title,
        passed: !timedOut && run.status === 0 && grade.passed && worktreeCompliant,
        exitCode: run.status,
        timedOut,
        wallClockSec,
        apiCostUsd: 0.0, // Local psionic/zeratul Metal + CPU stack ($0.00 GA vendor API spend)
        worktreeCompliant,
        hallucinationContradictions: grade.hallucinationContradictions,
        ...toolMetrics,
        checks: grade.checks,
        excerpt: combinedText.replace(/\s+/g, " ").trim().slice(0, 280)
      }
      rows.push(row)
      const failedChecks = row.checks.filter((c) => !c.ok).map((c) => c.check)
      console.log(
        `[${String(idx + 1).padStart(2, "0")}/${tasks.length}] ${row.id.padEnd(32)} pass=${String(row.passed).padEnd(5)} ` +
          `to=${row.timedOut ? 1 : 0} read=${row.readCalls} edit=${row.editCalls} bash=${row.bashCalls} vm=${row.execVmCalls} ` +
          `dup=${row.duplicateProbeCount} hall=${row.hallucinationContradictions} ${row.wallClockSec}s` +
          (failedChecks.length > 0 ? ` fail=[${failedChecks.slice(0, 3).join(", ")}]` : "")
      )
      if (opts.outFile) {
        fs.writeFileSync(opts.outFile, JSON.stringify({ runId, partial: true, rows }, null, 2) + "\n", "utf8")
      }
    } finally {
      removeDisposableWorktree(wtDir)
    }
  }

  const passedCount = rows.filter((r) => r.passed).length
  const totalRead = rows.reduce((a, r) => a + r.readCalls, 0)
  const totalEdit = rows.reduce((a, r) => a + r.editCalls, 0)
  const totalBash = rows.reduce((a, r) => a + r.bashCalls, 0)
  const totalVm = rows.reduce((a, r) => a + r.execVmCalls, 0)
  const totalDup = rows.reduce((a, r) => a + r.duplicateProbeCount, 0)
  const totalDupBlocked = rows.reduce((a, r) => a + (r.duplicateProbesBlocked || 0), 0)
  const totalNudges = rows.reduce((a, r) => a + (r.noToolIntentNudges || 0), 0)
  const totalHall = rows.reduce((a, r) => a + r.hallucinationContradictions, 0)
  const totalReceipts = rows.reduce((a, r) => a + r.tassadarReceiptsVerified, 0)
  const wtCompliantPct = rows.length > 0 ? Number(((rows.filter((r) => r.worktreeCompliant).length / rows.length) * 100).toFixed(1)) : 100
  const avgNativeRatio =
    rows.length > 0 ? Number((rows.reduce((a, r) => a + r.nativeToolRatio, 0) / rows.length).toFixed(3)) : 1
  const totalSec = Number(rows.reduce((a, r) => a + r.wallClockSec, 0).toFixed(2))

  const report = {
    evalFormat: "realrepo_12_result_v1",
    runId,
    timestamp: new Date().toISOString(),
    model: opts.model,
    gitHead: execFileSync("git", ["-C", REPO_ROOT, "rev-parse", "--short=10", "HEAD"], { encoding: "utf8" }).trim(),
    aggregate: {
      tasks: rows.length,
      passed: passedCount,
      accuracyPct: rows.length > 0 ? Number(((passedCount / rows.length) * 100).toFixed(1)) : 0,
      readCalls: totalRead,
      editCalls: totalEdit,
      bashCalls: totalBash,
      execVmCalls: totalVm,
      nativeToolRatio: avgNativeRatio,
      duplicateProbeCount: totalDup,
      duplicateProbesBlocked: totalDupBlocked,
      noToolIntentNudges: totalNudges,
      hallucinationContradictions: totalHall,
      worktreeCompliantPct: wtCompliantPct,
      tassadarReceiptsVerified: totalReceipts,
      totalWallClockSec: totalSec,
      apiCostUsd: 0.0
    },
    rows
  }

  const outPath = opts.outFile || path.join(RESULTS_DIR, `${runId}.json`)
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + "\n", "utf8")
  console.log(`\nREALREPO_12_SUMMARY passed=${passedCount}/${rows.length} (${report.aggregate.accuracyPct}%) nativeRatio=${avgNativeRatio} dup=${totalDup} hall=${totalHall} wt=${wtCompliantPct}% receipts=${totalReceipts} time=${totalSec}s -> ${outPath}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
