#!/usr/bin/env node
/**
 * Unified OpenAgents Eval Suite Runner (`pnpm eval:all`).
 *
 * Runs the core live `gemini-decision-1` behavioral suite by default:
 *   - eval:routing        (16 live turn-routing cases)
 *
 * Optional flags:
 *   --include-worker      Also runs `eval:truthfulness` against real `oa-worker`
 *   --live                Passes `--live` to worker evals (exercises Cloud Run `oa-sandbox-bridge`)
 */
import { spawn } from "node:child_process"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, "..")

const args = new Set(process.argv.slice(2))
const includeWorker = args.has("--include-worker")
const isLive = args.has("--live")

const suites = [
  {
    name: "eval:routing",
    cmd: process.execPath,
    args: ["--experimental-strip-types", "scripts/eval-turn-routing.mjs"]
  }
]

if (includeWorker) {
  suites.push({
    name: "eval:truthfulness",
    cmd: process.execPath,
    args: [
      "--experimental-strip-types",
      "evals/multirepo-truthfulness.eval.ts",
      ...(isLive ? ["--live"] : [])
    ]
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
