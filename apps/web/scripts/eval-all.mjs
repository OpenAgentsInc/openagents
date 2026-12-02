#!/usr/bin/env node
/**
 * Unified OpenAgents Eval Suite Runner (`pnpm eval:all`).
 *
 * Runs the core live `gemini-decision-1` and Projects v2 behavioral suites by default:
 *   - eval:routing        (16 live turn-routing cases)
 *   - eval:coordinator    (25 live coordinator routing + placement cases)
 *   - eval:memory         (18 live auto-memory distillation + 4 deterministic merge checks)
 *   - eval:projects       (7 full Projects v2 end-to-end parity scenarios)
 *
 * Optional flags:
 *   --include-worker      Also runs `eval:truthfulness` + `eval:projects-worker` against real `oa-worker`
 *   --live                Passes `--live` to worker evals (exercises Cloud Run `oa-sandbox-bridge`)
 *   --include-desktop     Also runs `eval:desktop` multi-host natural-language delegation eval
 *   --offline             Passes `--offline` to `eval:projects` (skips live Gemini Decisions calls in projects suite)
 */
import { spawn } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, "..")

const args = new Set(process.argv.slice(2))
const includeWorker = args.has("--include-worker")
const includeDesktop = args.has("--include-desktop")
const isLive = args.has("--live")
const isOffline = args.has("--offline")

const suites = [
  {
    name: "eval:routing",
    cmd: process.execPath,
    args: ["--experimental-strip-types", "scripts/eval-turn-routing.mjs"]
  },
  {
    name: "eval:coordinator",
    cmd: process.execPath,
    args: ["--experimental-strip-types", "scripts/eval-coordinator-routing.mjs"]
  },
  {
    name: "eval:memory",
    cmd: process.execPath,
    args: ["--experimental-strip-types", "scripts/eval-memory-distillation.mjs"]
  },
  {
    name: "eval:projects",
    cmd: process.execPath,
    args: [
      "--experimental-strip-types",
      "--import",
      "./scripts/ts-esm-hooks.mjs",
      "scripts/eval-projects-v2.mjs",
      ...(isOffline ? ["--offline"] : [])
    ]
  }
]

if (includeWorker) {
  suites.push(
    {
      name: "eval:truthfulness",
      cmd: process.execPath,
      args: [
        "--experimental-strip-types",
        "evals/multirepo-truthfulness.eval.ts",
        ...(isLive ? ["--live"] : [])
      ]
    },
    {
      name: "eval:projects-worker",
      cmd: process.execPath,
      args: [
        "--experimental-strip-types",
        "evals/projects-workspace.eval.ts",
        ...(isLive ? ["--live"] : [])
      ]
    }
  )
}

if (includeDesktop) {
  suites.push({
    name: "eval:desktop",
    cmd: process.execPath,
    args: ["scripts/eval-desktop-delegation.mjs"]
  })
}

const runSuite = (suite) =>
  new Promise((resolve) => {
    const startedAt = Date.now()
    console.log(`\n==================== ${suite.name} ====================`)
    const child = spawn(suite.cmd, suite.args, {
      cwd: repoRoot,
      stdio: "inherit",
      env: process.env
    })
    child.on("close", (code) => {
      resolve({
        name: suite.name,
        pass: code === 0,
        code: code ?? 1,
        ms: Date.now() - startedAt
      })
    })
    child.on("error", (err) => {
      console.error(`[${suite.name}] spawn error:`, err)
      resolve({
        name: suite.name,
        pass: false,
        code: 1,
        ms: Date.now() - startedAt
      })
    })
  })

async function main() {
  const results = []
  for (const suite of suites) {
    results.push(await runSuite(suite))
  }

  console.log("\n==================== UNIFIED EVAL SCORECARD ====================")
  let passedCount = 0
  let totalMs = 0
  for (const r of results) {
    if (r.pass) passedCount += 1
    totalMs += r.ms
    console.log(
      `  [${r.pass ? "PASS" : "FAIL"}] ${r.name.padEnd(22)} ${String(r.ms).padStart(6)}ms`
    )
  }
  console.log(
    `\nTotal: ${passedCount}/${results.length} suites passed (${Math.round((passedCount / results.length) * 100)}%) in ${(totalMs / 1000).toFixed(1)}s`
  )
  if (passedCount !== results.length) {
    process.exitCode = 1
  }
}

main().catch((err) => {
  console.error("[eval-all] fatal:", err)
  process.exit(1)
})
