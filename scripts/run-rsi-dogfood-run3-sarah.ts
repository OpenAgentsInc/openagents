/**
 * OpenAgents RSI Dogfood Run #3 (`rsi:sarah-ep289-launch`) — Standalone Node 24 CLI Entrypoint.
 *
 * Usage:
 *   node scripts/run-rsi-dogfood-run3-sarah.ts [--dry-run] [--out docs/rsi/baselines/dogfood-run3-sarah-289-receipt.json]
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
    if (specifier.startsWith("@openagentsinc/")) {
      const rest = specifier.slice("@openagentsinc/".length)
      const slashIdx = rest.indexOf("/")
      const pkgName = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest
      const rawSub = slashIdx >= 0 ? rest.slice(slashIdx + 1) : ""
      const subCandidates = rawSub
        ? [rawSub, `${rawSub}.ts`, `src/${rawSub}`, `src/${rawSub}.ts`]
        : ["src/index.ts", "index.ts"]
      for (const sub of subCandidates) {
        const candidatePath = path.join(REPO_ROOT, "packages", pkgName, sub)
        if (fs.existsSync(candidatePath) && fs.statSync(candidatePath).isFile()) {
          return nextResolve(pathToFileURL(candidatePath).href, context)
        }
      }
    }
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
        const subCandidates =
          slashIdx >= 0 ? [rest.slice(slashIdx + 1)] : ["src/index.ts", "index.ts"]
        for (const sub of subCandidates) {
          const candidatePath = path.join(REPO_ROOT, "packages", pkgName, sub)
          if (fs.existsSync(candidatePath)) {
            return nextResolve(pathToFileURL(candidatePath).href, context)
          }
        }
      }
      if (!specifier.startsWith(".") && !specifier.startsWith("file:") && !specifier.startsWith("node:")) {
        try {
          return nextResolve(specifier, { ...context, parentURL: WEB_PARENT_URL })
        } catch {
          // Fall through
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

  const { runRsiDogfoodRun3Sarah } = await import("../evals/rsi-dogfood/run-dogfood-run3-sarah.ts")
  const receipt = await runRsiDogfoodRun3Sarah({ dryRun, receiptOutPath })
  process.stdout.write(
    `${JSON.stringify(
      {
        runId: receipt.runId,
        totalRunSpendUsd: receipt.budgetSummary.totalRunSpendUsd,
        ...receipt.sarahEp289Summary,
        promotionReceipt: receipt.loops[0]?.shift2Champion.promotionReceipt
      },
      null,
      2
    )}\n`
  )
}
