#!/usr/bin/env node
/**
 * Launcher for the pure Effect v4 stdio MCP server (`src/mcp/stdioEntry.ts`).
 * Registers a tiny Node 24 `module.registerHooks` resolver so extensionless
 * TypeScript imports inside `confect/_generated/*` resolve cleanly under
 * `node --experimental-strip-types`.
 */
import fs from "node:fs"
import module from "node:module"
import { fileURLToPath, pathToFileURL } from "node:url"
import path from "node:path"

if (typeof module.registerHooks === "function") {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context)
      } catch (err) {
        if (
          (specifier.startsWith("./") || specifier.startsWith("../")) &&
          !specifier.endsWith(".ts") &&
          !specifier.endsWith(".js") &&
          !specifier.endsWith(".mjs") &&
          !specifier.endsWith(".json") &&
          context.parentURL?.startsWith("file:")
        ) {
          const parentDir = path.dirname(fileURLToPath(context.parentURL))
          const candidateTs = path.resolve(parentDir, `${specifier}.ts`)
          if (fs.existsSync(candidateTs)) {
            return nextResolve(pathToFileURL(candidateTs).href, context)
          }
          const candidateIndexTs = path.resolve(parentDir, specifier, "index.ts")
          if (fs.existsSync(candidateIndexTs)) {
            return nextResolve(pathToFileURL(candidateIndexTs).href, context)
          }
        }
        throw err
      }
    }
  })
}

await import("../src/mcp/stdioEntry.ts")
