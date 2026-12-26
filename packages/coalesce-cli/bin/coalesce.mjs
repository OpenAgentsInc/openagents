#!/usr/bin/env node
/**
 * Unified `coalesce` CLI executable entrypoint (`#15088`).
 *
 * Runs `./src/cli.ts` natively on Node >=24 using `node:module` `registerHooks`
 * (zero external `tsx` or `bun` dependency) so `.js` -> `.ts` internal package
 * specifiers and static UI asset imports resolve cleanly in subprocesses.
 */
import fs from "node:fs"
import { registerHooks } from "node:module"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const originalEmitWarning = process.emitWarning.bind(process)
process.emitWarning = ((warning, ...args) => {
  const msg = typeof warning === "string" ? warning : warning?.message ?? ""
  const warnType = typeof args[0] === "string" ? args[0] : warning?.name ?? ""
  if (warnType === "ExperimentalWarning" && msg.includes("SQLite")) {
    return
  }
  return originalEmitWarning(warning, ...args)
})

const cliPkgJsonUrl = pathToFileURL(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../package.json")
).href

const STATIC_ASSET_EXTENSIONS = [
  ".css",
  ".woff2",
  ".woff",
  ".ttf",
  ".otf",
  ".wgsl",
  ".coaxscene",
  ".png",
  ".svg",
  ".webp",
  ".ico"
]

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (err) {
      if (
        (specifier.startsWith("./") || specifier.startsWith("../")) &&
        context.parentURL?.startsWith("file:")
      ) {
        if (specifier.endsWith(".js")) {
          const tsCandidate = `${specifier.slice(0, -3)}.ts`
          try {
            return nextResolve(tsCandidate, context)
          } catch {
            // Fall through to original error
          }
        } else if (specifier.endsWith(".mjs")) {
          const mtsCandidate = `${specifier.slice(0, -4)}.mts`
          try {
            return nextResolve(mtsCandidate, context)
          } catch {
            // Fall through to original error
          }
        }
      }

      if (
        specifier === "effect" ||
        specifier.startsWith("effect/") ||
        specifier === "@openagentsinc/coalesce" ||
        specifier.startsWith("@openagentsinc/coalesce/") ||
        specifier === "@openagentsinc/shared" ||
        specifier.startsWith("@openagentsinc/shared/")
      ) {
        try {
          return nextResolve(specifier, { ...context, parentURL: cliPkgJsonUrl })
        } catch {
          // Fall through to original error
        }
      }

      if (specifier === "@openagentsinc/ui" || specifier.startsWith("@openagentsinc/ui/")) {
        const cliDir = path.dirname(fileURLToPath(cliPkgJsonUrl))
        const monorepoUiPkg = path.resolve(cliDir, "../ui/package.json")
        if (fs.existsSync(monorepoUiPkg)) {
          try {
            return nextResolve(specifier, {
              ...context,
              parentURL: pathToFileURL(monorepoUiPkg).href
            })
          } catch {
            // Fall through
          }
        }
      }

      throw err
    }
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:")) {
      const cleanUrl = url.split("?")[0] ?? url
      if (STATIC_ASSET_EXTENSIONS.some((ext) => cleanUrl.endsWith(ext))) {
        return {
          format: "module",
          shortCircuit: true,
          source: 'export default "";\n'
        }
      }
    }
    return nextLoad(url, context)
  }
})

const { runCli } = await import("../src/cli.ts")
const exitCode = await runCli(process.argv.slice(2))
process.exitCode = exitCode
