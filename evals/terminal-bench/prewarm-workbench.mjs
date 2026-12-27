#!/usr/bin/env node
/**
 * Pre-warm local Docker/Colima/Podman images for the curated Terminal-Bench Workbench
 * tasks so `/tbench <slug>` launches in <2s inside Psionic Code Desktop & CLI.
 *
 * Usage:
 *   node --experimental-strip-types evals/terminal-bench/prewarm-workbench.mjs --preset starter6
 *   node --experimental-strip-types evals/terminal-bench/prewarm-workbench.mjs --preset smoke4
 *   node --experimental-strip-types evals/terminal-bench/prewarm-workbench.mjs --preset all15 --no-verifier
 *   node --experimental-strip-types evals/terminal-bench/prewarm-workbench.mjs --slugs interleaved-vigenere,uefi-bootkit
 *   node --experimental-strip-types evals/terminal-bench/prewarm-workbench.mjs --status --json
 */
import process from "node:process"
import { TBenchWorkbenchService } from "../../apps/psionic-code/src/server/tbenchWorkbenchRoutes.ts"

function parseArgs(argv) {
  let preset = "starter6"
  let slugs = undefined
  let includeVerifier = true
  let concurrency = 2
  let statusOnly = false
  let asJson = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === "--preset" && i + 1 < argv.length) {
      preset = argv[++i]
    } else if (arg.startsWith("--preset=")) {
      preset = arg.slice("--preset=".length)
    } else if (arg === "--slugs" && i + 1 < argv.length) {
      slugs = argv[++i]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    } else if (arg.startsWith("--slugs=")) {
      slugs = arg
        .slice("--slugs=".length)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    } else if (arg === "--no-verifier") {
      includeVerifier = false
    } else if (arg === "--concurrency" && i + 1 < argv.length) {
      concurrency = Number(argv[++i]) || 2
    } else if (arg === "--status") {
      statusOnly = true
    } else if (arg === "--json") {
      asJson = true
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "Usage: node --experimental-strip-types evals/terminal-bench/prewarm-workbench.mjs [options]",
          "  --preset <starter6|smoke4|all15>  Curated task preset (default: starter6)",
          "  --slugs <a,b,c>                   Explicit comma-separated task slugs",
          "  --no-verifier                     Skip separate verifier image pre-build",
          "  --concurrency <1|2>               Max parallel docker builds (default: 2)",
          "  --status                          Only inspect warm/cold status without building",
          "  --json                            Emit machine-readable JSON"
        ].join("\n")
      )
      process.exit(0)
    }
  }
  return { preset, slugs, includeVerifier, concurrency, statusOnly, asJson }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const svc = new TBenchWorkbenchService({ autoStartColima: !opts.statusOnly })

  if (opts.statusOnly) {
    const snap = await svc.getCatalogSnapshot({ refresh: true })
    if (opts.asJson) {
      console.log(JSON.stringify(snap, null, 2))
    } else {
      console.log(
        `Runtime: ${snap.runtimeReady ? snap.runtimeEndpoint : `OFFLINE (${snap.runtimeError ?? "unknown"})`} · Warm: ${snap.warmCount}/${snap.totalCount}`
      )
      for (const t of snap.tasks) {
        const star = t.starterPresetOrder !== undefined ? `#${t.starterPresetOrder}` : "  "
        const badge = t.warmStatus === "warm" ? `WARM${t.imageSizeLabel ? ` (${t.imageSizeLabel})` : ""}` : t.warmStatus.toUpperCase()
        console.log(`  ${star}  ${t.slug.padEnd(34)} ${badge.padEnd(18)} [${t.suite.toUpperCase()} · ${t.domain}]`)
      }
    }
    return
  }

  const validPreset =
    opts.preset === "starter6" || opts.preset === "smoke4" || opts.preset === "all15"
      ? opts.preset
      : "starter6"

  const { job, done } = svc.startPrewarm({
    preset: opts.slugs ? undefined : validPreset,
    slugs: opts.slugs,
    includeVerifier: opts.includeVerifier,
    concurrency: opts.concurrency
  })

  if (!opts.asJson) {
    console.log(
      `Pre-warming ${job.totalCount} Terminal-Bench task(s) [job=${job.jobId}, verifier=${opts.includeVerifier}, concurrency=${opts.concurrency}]:`
    )
    for (const t of job.tasks) {
      console.log(`  - ${t.slug}`)
    }
  }

  const result = await done
  const after = await svc.getCatalogSnapshot({ refresh: true })

  if (opts.asJson) {
    console.log(JSON.stringify({ job: result, catalog: after }, null, 2))
  } else {
    console.log(`\nPre-warm complete: ${result.warmCount}/${result.totalCount} warm (catalog total ${after.warmCount}/${after.totalCount})`)
    for (const t of result.tasks) {
      const sec = t.durationMs !== undefined ? `${(t.durationMs / 1000).toFixed(1)}s` : "-"
      console.log(
        `  ${t.status === "warm" ? "OK " : "ERR"} ${t.slug.padEnd(34)} ${sec.padStart(6)}  ${t.error ?? t.phase ?? ""}`
      )
    }
  }

  const hasErrors = result.tasks.some((t) => t.status === "error")
  process.exitCode = hasErrors ? 1 : 0
}

await main()
