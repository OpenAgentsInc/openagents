/**
 * OpenAgents RSI Launch Phase L3 (Step 3/5 — Issue `#14620`):
 * Dogfood Run #2 — Standalone Node 24 CLI Entrypoint.
 *
 * Usage:
 *   node scripts/run-rsi-dogfood-run2.ts [--dry-run] [--out docs/rsi/baselines/dogfood-run2-receipt.json]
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
      if (specifier.startsWith("@openagentsinc/")) {
        const rest = specifier.slice("@openagentsinc/".length)
        const slashIdx = rest.indexOf("/")
        const pkgName = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest
        const subPath = slashIdx >= 0 ? rest.slice(slashIdx + 1) : "src/index.ts"
        const candidatePath = path.join(REPO_ROOT, "packages", pkgName, subPath)
        if (fs.existsSync(candidatePath)) {
          return nextResolve(pathToFileURL(candidatePath).href, context)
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
    outIdx >= 0 && process.argv[outIdx + 1]
      ? path.resolve(process.argv[outIdx + 1]!)
      : undefined

  const { runRsiDogfoodRun2 } = await import("../evals/rsi-dogfood/run-dogfood-run2.ts")
  const receipt = await runRsiDogfoodRun2({ dryRun, receiptOutPath })
  process.stdout.write(
    `${JSON.stringify(
      {
        runId: receipt.runId,
        totalRunSpendUsd: receipt.budgetSummary.totalRunSpendUsd,
        bloatWordsBefore: receipt.wordinessRepoDelta.baseline.bloatWords,
        bloatWordsAfter: receipt.wordinessRepoDelta.champion.bloatWords,
        wallsBefore: receipt.wordinessRepoDelta.baseline.wallCount,
        wallsAfter: receipt.wordinessRepoDelta.champion.wallCount,
        routerBaselineBps: receipt.cloudRouterSummary.baselineAccuracyBps,
        routerChampionBps: receipt.cloudRouterSummary.championAccuracyBps,
        routerSureProbAfter: receipt.cloudRouterSummary.reanchorCapabilitySureAfter,
        docsDriftDecision: receipt.docsSyncSummary.driftDecision,
        docsNoopLlmCalls: receipt.docsSyncSummary.cleanNoopLlmCalls
      },
      null,
      2
    )}\n`
  )
}
