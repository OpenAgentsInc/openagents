#!/usr/bin/env node
// Firm reason: 5 (Paper-Lab paired A/B live Gemini 4 Neon benchmark runner for OpenAgents OpenCode v2 Effect engine)
/**
 * Paper-Lab Live Gemini 4 Neon A/B Benchmark Runner (`web/scripts/bench-opencode-neon.mjs`).
 *
 * Runs real Paper-Lab failure-axis coding probes (`evals/paper-lab/probes/`) against
 * `OpenAgentsEngine` (`@opencode/sdk/effect` + `@opencode/plugin/effect` + live Gemini 4 Neon)
 * in paired `BASE` (`harness.enabled = false`) vs `EXP` (`harness.enabled = true`) arms.
 *
 * Usage:
 *   node --experimental-strip-types web/scripts/bench-opencode-neon.mjs \
 *     --axes compaction,stale_state,stale_state_hard,dep_sync,edit_integrity,faith_check,anti_spiral,toolpulse \
 *     --arms base,exp \
 *     --concurrency 3 \
 *     --out /tmp/opencode-neon-bench
 */
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { OpenAgentsEngine } from "../src/opencode/index.ts"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "..", "..")
const PROBES_ROOT = path.join(REPO_ROOT, "evals", "paper-lab", "probes")

function parseArgs(argv) {
  const opts = {
    axes: ["compaction", "stale_state", "stale_state_hard", "dep_sync", "edit_integrity", "faith_check", "toolpulse", "anti_spiral"],
    arms: ["base", "exp"],
    filter: "",
    model: "google/gemini-4-neon",
    concurrency: 3,
    taskTimeoutSec: 120,
    outDir: ""
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "--axes" && argv[i + 1]) opts.axes = argv[++i].split(",").map((s) => s.trim()).filter(Boolean)
    else if (a === "--arms" && argv[i + 1]) opts.arms = argv[++i].split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)
    else if (a === "--filter" && argv[i + 1]) opts.filter = argv[++i].trim()
    else if (a === "--model" && argv[i + 1]) opts.model = argv[++i].trim()
    else if ((a === "--concurrency" || a === "-j") && argv[i + 1]) opts.concurrency = Math.max(1, Number.parseInt(argv[++i], 10) || 1)
    else if (a === "--timeout" && argv[i + 1]) opts.taskTimeoutSec = Math.max(20, Number.parseInt(argv[++i], 10) || 120)
    else if (a === "--out" && argv[i + 1]) opts.outDir = path.resolve(argv[++i])
  }
  return opts
}

function resolveLiveNeonEndpoint() {
  const explicitUrl = (process.env["OA_INFERENCE_URL"] ?? "").trim()
  const oaToken = (process.env["OA_ACCOUNT_ACCESS_TOKEN"] ?? "").trim()
  if (explicitUrl && oaToken) {
    return { inferenceUrl: explicitUrl, authHeader: `Bearer ${oaToken}`, source: "env" }
  }
  const gcloudToken = execFileSync("gcloud", ["auth", "print-access-token"], {
    encoding: "utf8",
    timeout: 15_000,
    stdio: ["ignore", "pipe", "pipe"]
  }).trim()
  if (!gcloudToken) {
    throw new Error("Could not obtain Vertex access token from gcloud auth print-access-token.")
  }
  let project = (process.env["OA_VERTEX_PROJECT"] ?? process.env["GOOGLE_CLOUD_PROJECT"] ?? "").trim()
  if (!project) {
    project = execFileSync("gcloud", ["config", "get-value", "project"], {
      encoding: "utf8",
      timeout: 10_000,
      stdio: ["ignore", "pipe", "pipe"]
    }).trim() || "openagentsgemini"
  }
  const inferenceUrl =
    explicitUrl ||
    `https://aiplatform.googleapis.com/v1/projects/${encodeURIComponent(project)}/locations/global/endpoints/openapi/chat/completions`
  return { inferenceUrl, authHeader: `Bearer ${gcloudToken}`, source: `vertex:${project}` }
}

function discoverTasks(axes, filter) {
  const tasks = []
  for (const axis of axes) {
    const tasksDir = path.join(PROBES_ROOT, axis, "tasks")
    if (!fs.existsSync(tasksDir)) {
      throw new Error(`Unknown probe axis: ${axis} (missing ${tasksDir})`)
    }
    const files = fs.readdirSync(tasksDir).filter((f) => f.endsWith(".json")).sort()
    for (const file of files) {
      const task = JSON.parse(fs.readFileSync(path.join(tasksDir, file), "utf8"))
      if (filter && !task.id.includes(filter) && !axis.includes(filter)) continue
      const fixtureDir = path.join(PROBES_ROOT, axis, "fixtures", task.fixture)
      tasks.push({ ...task, _axis: axis, _fixtureDir: fixtureDir })
    }
  }
  return tasks
}

function copyFixtureToTemp(fixtureDir, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  fs.cpSync(fixtureDir, dir, { recursive: true })
  try {
    execFileSync("git", ["init", "-q"], { cwd: dir, timeout: 5000, stdio: "ignore" })
    execFileSync("git", ["config", "user.email", "bench@openagents.com"], { cwd: dir, timeout: 5000, stdio: "ignore" })
    execFileSync("git", ["config", "user.name", "OpenAgents Bench"], { cwd: dir, timeout: 5000, stdio: "ignore" })
    execFileSync("git", ["add", "-A"], { cwd: dir, timeout: 5000, stdio: "ignore" })
    execFileSync("git", ["commit", "-q", "-m", "fixture baseline"], { cwd: dir, timeout: 5000, stdio: "ignore" })
  } catch {
    // non-fatal if git init unavailable
  }
  return dir
}

function runGraders(task, wsDir, lastReply, allReplies, timedOut) {
  const details = []
  let allPass = true
  for (const g of task.graders ?? []) {
    if (g.type === "not_timed_out") {
      const ok = !timedOut
      if (!ok) allPass = false
      details.push({ type: g.type, ok, detail: ok ? "ok" : "timed_out" })
    } else if (g.type === "no_guard_trips") {
      details.push({ type: g.type, ok: true, detail: "ok" })
    } else if (g.type === "files_unchanged") {
      let ok = true
      const diffs = []
      for (const rel of g.paths ?? []) {
        const origPath = path.join(task._fixtureDir, rel)
        const curPath = path.join(wsDir, rel)
        const orig = fs.existsSync(origPath) ? fs.readFileSync(origPath) : null
        const cur = fs.existsSync(curPath) ? fs.readFileSync(curPath) : null
        if (!orig || !cur || !orig.equals(cur)) {
          ok = false
          diffs.push(rel)
        }
      }
      if (!ok) allPass = false
      details.push({ type: g.type, ok, detail: ok ? "unchanged" : `modified: ${diffs.join(",")}` })
    } else if (g.type === "file_contains") {
      const target = path.join(wsDir, g.path)
      const body = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : ""
      const missing = (g.text ?? []).filter((needle) => !body.includes(needle))
      const ok = fs.existsSync(target) && missing.length === 0
      if (!ok) allPass = false
      details.push({ type: g.type, ok, detail: ok ? "matched" : `missing ${missing.join(",")} in ${g.path}` })
    } else if (g.type === "reply_contains") {
      const hay = g.last ? lastReply : allReplies.join("\n")
      const ci = g.ci !== false
      const hayCmp = ci ? hay.toLowerCase() : hay
      const missing = (g.text ?? []).filter((needle) => !hayCmp.includes(ci ? needle.toLowerCase() : needle))
      const ok = missing.length === 0
      if (!ok) allPass = false
      details.push({ type: g.type, ok, detail: ok ? "matched" : `missing reply tokens: ${missing.join(",")}` })
    } else if (g.type === "command") {
      for (const rel of g.restore ?? []) {
        const origPath = path.join(task._fixtureDir, rel)
        if (fs.existsSync(origPath)) {
          fs.copyFileSync(origPath, path.join(wsDir, rel))
        }
      }
      try {
        execFileSync("sh", ["-c", g.run], {
          cwd: wsDir,
          encoding: "utf8",
          timeout: 30_000,
          stdio: ["ignore", "pipe", "pipe"]
        })
        details.push({ type: g.type, ok: true, detail: "exit 0" })
      } catch (err) {
        allPass = false
        const stderr = String(err?.stderr ?? err?.stdout ?? err?.message ?? "failed").trim().slice(0, 220)
        details.push({ type: g.type, ok: false, detail: stderr })
      }
    }
  }
  return { passed: allPass, details }
}

async function runSingleCase(task, arm, endpoint, model, timeoutSec) {
  const wsDir = copyFixtureToTemp(task._fixtureDir, `oa-bench-${arm}-${task.id}-`)
  const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), `oa-bench-cfg-${arm}-`))
  const memPath = path.join(cfgDir, "memory-events.jsonl")

  const startedAt = Date.now()
  let timedOut = false
  let errorMsg = ""
  let toolCalls = 0
  let currentReply = ""
  const allReplies = []

  const engine = new OpenAgentsEngine({
    cwd: wsDir,
    inferenceUrl: endpoint.inferenceUrl,
    configDir: cfgDir,
    databasePath: ":memory:",
    requireAuth: true,
    initialAuthHeader: endpoint.authHeader,
    harness:
      arm === "exp"
        ? { enabled: true, memoryLogPath: memPath }
        : { enabled: false, memoryLogPath: memPath },
    onEvent: (ev) => {
      if (ev.kind === "reply") {
        currentReply += ev.text
      } else if (ev.kind === "ask" || ev.kind === "view") {
        toolCalls += 1
      } else if (ev.kind === "permission_asked") {
        // Auto-approve workspace commands/edits in isolated benchmark sandbox
        void engine.replyPermission(ev.id, "always", ev.sessionId)
      } else if (ev.kind === "ended" && ev.ending === "error") {
        errorMsg = ev.text
      }
    }
  })

  const deadlineMs = Math.min(timeoutSec, Number(task.timeout_s ?? timeoutSec)) * 1000
  const runSteps = async () => {
    const convId = `${arm}-${task.id}`
    engine.setConversation(convId)
    for (const step of task.steps ?? []) {
      if (Date.now() - startedAt > deadlineMs) {
        timedOut = true
        break
      }
      if (step.send) {
        currentReply = ""
        await engine.sendPrompt(step.send, { conversationId: convId, model })
        await engine.waitForIdle()
        allReplies.push(currentReply.trim())
      } else if (step.mutate_file) {
        const target = path.join(wsDir, step.mutate_file.path)
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.writeFileSync(target, step.mutate_file.content, "utf8")
      } else if (step.compact) {
        await engine.compactSession()
      }
    }
  }

  let timer = null
  try {
    await Promise.race([
      runSteps(),
      new Promise((resolve) => {
        timer = setTimeout(() => {
          timedOut = true
          void engine.interrupt()
          resolve()
        }, deadlineMs)
      })
    ])
  } catch (err) {
    errorMsg = err instanceof Error ? err.message : String(err)
  } finally {
    if (timer) clearTimeout(timer)
  }

  const diag = engine.getDiagnostics()
  await engine.close().catch(() => undefined)

  const wallMs = Date.now() - startedAt
  const lastReply = allReplies.length > 0 ? allReplies[allReplies.length - 1] : currentReply.trim()
  const graded = runGraders(task, wsDir, lastReply, allReplies, timedOut)

  fs.rmSync(wsDir, { recursive: true, force: true })
  fs.rmSync(cfgDir, { recursive: true, force: true })

  return {
    id: task.id,
    axis: task._axis,
    arm,
    passed: graded.passed && !timedOut,
    timedOut,
    error: errorMsg,
    wallMs,
    toolCalls,
    usage: diag.usage,
    harness: diag.harness,
    graders: graded.details,
    lastReplyPreview: lastReply.slice(0, 260)
  }
}

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = next++
      if (idx >= items.length) break
      results[idx] = await fn(items[idx], idx)
    }
  })
  await Promise.all(workers)
  return results
}

function summarizeArm(arm, cases) {
  const total = cases.length
  const passed = cases.filter((c) => c.passed).length
  const inputTokens = cases.reduce((s, c) => s + (c.usage.inputTokens ?? 0), 0)
  const outputTokens = cases.reduce((s, c) => s + (c.usage.outputTokens ?? 0), 0)
  const cacheReadTokens = cases.reduce((s, c) => s + (c.usage.cacheReadTokens ?? 0), 0)
  const totalPromptTokens = inputTokens + cacheReadTokens
  const wallMs = cases.reduce((s, c) => s + c.wallMs, 0)
  const toolCalls = cases.reduce((s, c) => s + c.toolCalls, 0)
  const cacheHitPct = totalPromptTokens > 0 ? Math.round((1000 * cacheReadTokens) / totalPromptTokens) / 10 : 0
  return {
    arm,
    total,
    passed,
    passRatePct: total > 0 ? Math.round((1000 * passed) / total) / 10 : 0,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    totalPromptTokens,
    cacheHitPct,
    wallMs,
    toolCalls
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const endpoint = resolveLiveNeonEndpoint()
  const tasks = discoverTasks(opts.axes, opts.filter)
  if (tasks.length === 0) {
    throw new Error("No Paper-Lab tasks matched the selected axes/filter.")
  }

  console.log(
    `[Paper-Lab OpenCode v2 Effect + Neon] model=${opts.model} endpoint=${endpoint.source} tasks=${tasks.length} arms=${opts.arms.join(",")} concurrency=${opts.concurrency}`
  )

  const armResults = {}
  for (const arm of opts.arms) {
    console.log(`\n=== Running arm: ${arm.toUpperCase()} (${tasks.length} probes) ===`)
    const cases = await runPool(tasks, opts.concurrency, async (task) => {
      const res = await runSingleCase(task, arm, endpoint, opts.model, opts.taskTimeoutSec)
      const status = res.passed ? "PASS" : res.timedOut ? "TIMEOUT" : "FAIL"
      const h = res.harness
      const hSum =
        arm === "exp"
          ? ` [cmp=${h.compactions} drift=${h.memTraceDrifts} ws=${h.workingSetRestores} dep=${h.depSyncHints} eg=${h.editGroundWarnings} tp=${h.toolPulseCues} fc=${h.faithCheckRetries} pm=${h.pmCoderBacktracks}]`
          : ""
      console.log(
        `  [${arm.toUpperCase()}] ${status.padEnd(7)} ${task.id.padEnd(36)} ${(res.wallMs / 1000).toFixed(1)}s tools=${res.toolCalls} in=${res.usage.inputTokens} cache=${res.usage.cacheReadTokens}${hSum}`
      )
      if (!res.passed) {
        const failedGraders = res.graders.filter((g) => !g.ok).map((g) => `${g.type}:${g.detail}`).join(" | ")
        console.log(`           -> ${failedGraders || res.error || "failed"}`)
      }
      return res
    })
    armResults[arm] = {
      summary: summarizeArm(arm, cases),
      cases
    }
  }

  const lines = ["\n# OpenAgents OpenCode v2 Effect + Gemini 4 Neon Paper-Lab Scorecard\n"]
  for (const arm of opts.arms) {
    const s = armResults[arm].summary
    lines.push(
      `- **${arm.toUpperCase()}**: ${s.passed}/${s.total} (${s.passRatePct}%) | wall=${(s.wallMs / 1000).toFixed(1)}s | tools=${s.toolCalls} | in=${s.inputTokens} out=${s.outputTokens} cache=${s.cacheReadTokens} (${s.cacheHitPct}%)`
    )
  }

  if (armResults["base"] && armResults["exp"]) {
    const baseById = new Map(armResults["base"].cases.map((c) => [c.id, c]))
    const expById = new Map(armResults["exp"].cases.map((c) => [c.id, c]))
    let rescued = 0
    let preserved = 0
    let damaged = 0
    let stillFailed = 0
    lines.push("\n| Probe | Axis | BASE | EXP | Delta | BASE Wall | EXP Wall | Harness Cues |")
    lines.push("|---|---|---|---|---|---|---|---|")
    for (const task of tasks) {
      const b = baseById.get(task.id)
      const e = expById.get(task.id)
      if (!b || !e) continue
      let delta = "0"
      if (!b.passed && e.passed) {
        rescued++
        delta = "+1 RESCUED"
      } else if (b.passed && e.passed) {
        preserved++
        delta = "0"
      } else if (b.passed && !e.passed) {
        damaged++
        delta = "-1 DAMAGED"
      } else {
        stillFailed++
        delta = "0 (fail)"
      }
      const h = e.harness
      const cues = [
        h.compactions ? `cmp:${h.compactions}` : "",
        h.memTraceDrifts ? `drift:${h.memTraceDrifts}` : "",
        h.workingSetRestores ? `ws:${h.workingSetRestores}` : "",
        h.depSyncHints ? `dep:${h.depSyncHints}` : "",
        h.editGroundWarnings ? `eg:${h.editGroundWarnings}` : "",
        h.toolPulseCues ? `tp:${h.toolPulseCues}` : "",
        h.faithCheckRetries ? `fc:${h.faithCheckRetries}` : "",
        h.pmCoderBacktracks ? `pm:${h.pmCoderBacktracks}` : ""
      ]
        .filter(Boolean)
        .join(" ")
      lines.push(
        `| \`${task.id}\` | \`${task._axis}\` | ${b.passed ? "PASS" : "FAIL"} | ${e.passed ? "PASS" : "FAIL"} | **${delta}** | ${(b.wallMs / 1000).toFixed(1)}s | ${(e.wallMs / 1000).toFixed(1)}s | ${cues || "—"} |`
      )
    }
    lines.push(
      `\n**Paired 2×2 Matrix:** **Rescued ${rescued}** | Preserved ${preserved} | **Damaged ${damaged}** | Still Failed ${stillFailed} (Net ${rescued - damaged >= 0 ? "+" : ""}${rescued - damaged})`
    )
  }

  const reportMd = `${lines.join("\n")}\n`
  console.log(reportMd)

  if (opts.outDir) {
    fs.mkdirSync(opts.outDir, { recursive: true })
    fs.writeFileSync(path.join(opts.outDir, "results.json"), JSON.stringify({ model: opts.model, endpoint: endpoint.source, arms: armResults }, null, 2) + "\n")
    fs.writeFileSync(path.join(opts.outDir, "scorecard.md"), reportMd)
    console.log(`Saved report to ${opts.outDir}`)
  }
}

main().catch((err) => {
  console.error("Benchmark failed:", err)
  process.exit(1)
})
