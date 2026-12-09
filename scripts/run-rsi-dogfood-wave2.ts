/**
 * OpenAgents RSI Phase R9 (Step 4/5 — Issue `#14596`):
 * Dogfood Run #1 — Standalone Node 24 CLI Entrypoint.
 *
 * Usage:
 *   node scripts/run-rsi-dogfood-wave2.ts [--dry-run] [--out docs/rsi/baselines/dogfood-run1-receipt.json]
 */
import fs from "node:fs"
import { registerHooks } from "node:module"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, "..")
const WEB_PARENT_URL = pathToFileURL(path.join(REPO_ROOT, "apps/web/package.json")).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      const resolved = nextResolve(specifier, context)
      if (resolved.url.endsWith(".json") && resolved.importAttributes?.type !== "json") {
        return {
          ...resolved,
          importAttributes: { ...resolved.importAttributes, type: "json" }
        }
      }
      return resolved
    } catch (err) {
      if (
        (specifier.startsWith("./") || specifier.startsWith("../")) &&
        context.parentURL?.startsWith("file://") &&
        !/\.(?:[cm]?[jt]sx?|json|node)$/i.test(specifier)
      ) {
        const parentDir = path.dirname(fileURLToPath(context.parentURL))
        for (const candidate of [
          `${specifier}.ts`,
          `${specifier}.mts`,
          `${specifier}/index.ts`
        ]) {
          const fullPath = path.resolve(parentDir, candidate)
          if (fs.existsSync(fullPath)) {
            return nextResolve(pathToFileURL(fullPath).href, context)
          }
        }
      }
      if (!specifier.startsWith(".") && !specifier.startsWith("file:") && !specifier.startsWith("node:")) {
        try {
          return nextResolve(specifier, { ...context, parentURL: WEB_PARENT_URL })
        } catch {
          // Fall through to original resolution error
        }
      }
      throw err
    }
  }
})

const isMain =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const dryRun = process.argv.includes("--dry-run")
  const outIdx = process.argv.indexOf("--out")
  const receiptOutPath =
    outIdx >= 0 && process.argv[outIdx + 1] ? path.resolve(process.argv[outIdx + 1]!) : undefined

  const { runRsiDogfoodWave2 } = await import("../evals/rsi-dogfood/run-dogfood-run1.ts")
  await runRsiDogfoodWave2({ dryRun, receiptOutPath })
    .then((receipt) => {
      const uiLoop = receipt.loops[0]!
      const opLoop = receipt.loops[1]!
      const d = receipt.wordinessRepoDelta
      process.stdout.write(
        [
          `=== OpenAgents RSI Dogfood Run #1 Complete (${receipt.runId}) ===`,
          `Total Spend: ${receipt.budgetSummary.totalRunSpendUsd} / $20.00 combined (${uiLoop.totalSpentUsd} + ${opLoop.totalSpentUsd}; per-loop cap ${receipt.budgetSummary.perLoopMonthlyCapUsd})`,
          `Loop A (${uiLoop.systemTag}): Baseline ${uiLoop.shift2Champion.promotionReceipt.previousScoreBps} -> Champion ${uiLoop.shift2Champion.promotionReceipt.newChampionScoreBps} bps | Confirm rescues=${uiLoop.shift2Champion.promotionReceipt.rescuesN01}, regressions=${uiLoop.shift2Champion.promotionReceipt.regressionsN10}, p=${uiLoop.shift2Champion.promotionReceipt.pMcNemarOneSided.toFixed(6)}`,
          `  Repo Wordiness: words ${d.baseline.totalWords} -> ${d.champion.totalWords} (${d.delta.visibleWordsDelta}), bloat ${d.baseline.bloatWords} -> ${d.champion.bloatWords} (${d.delta.bloatWordsDelta}), walls ${d.baseline.wallCount} -> ${d.champion.wallCount} (${d.delta.wallCountDelta}), fillers ${d.baseline.fillerCount} -> ${d.champion.fillerCount} (${d.delta.fillerHitsDelta}), score ${d.baseline.wordinessScore} -> ${d.champion.wordinessScore} (${d.delta.wordinessScoreDelta}) across ${d.delta.filesImprovedCount} files`,
          `Loop B (${opLoop.systemTag}): Baseline ${opLoop.shift2Champion.promotionReceipt.previousScoreBps} -> Champion ${opLoop.shift2Champion.promotionReceipt.newChampionScoreBps} bps | Confirm rescues=${opLoop.shift2Champion.promotionReceipt.rescuesN01}, regressions=${opLoop.shift2Champion.promotionReceipt.regressionsN10}, p=${opLoop.shift2Champion.promotionReceipt.pMcNemarOneSided.toFixed(6)}`,
          `  ReAnchor silence_bias: ${receipt.companyAgentBenchSummary.reanchorSilenceBiasBefore} -> ${receipt.companyAgentBenchSummary.reanchorSilenceBiasAfter} ($0.00 LLM tokens) | Suite A: ${(receipt.companyAgentBenchSummary.suiteAMemoryHarnessAcc * 100).toFixed(1)}% vs ${(receipt.companyAgentBenchSummary.suiteASimpleSearchAcc * 100).toFixed(1)}% | Suite B Elo: ${receipt.companyAgentBenchSummary.suiteBColleagueLoraElo.toFixed(1)}`
        ].join("\n") + "\n"
      )
    })
    .catch((err: unknown) => {
      process.stderr.write(`RSI Dogfood Run #1 failed: ${String(err)}\n`)
      process.exitCode = 1
    })
}
