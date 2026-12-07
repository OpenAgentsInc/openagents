#!/usr/bin/env node
// Firm reason: 5 (Thin CLI & ESM module shim forwarding to canonical apps/web/public/oa-pro.cjs, #14383).
import { createRequire } from "node:module"
import path from "node:path"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const oaPro = require("../public/oa-pro.cjs")

export const { installProPluginBundle, resolveProAuth, runCli } = oaPro

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))

if (isDirectRun) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((err) => {
      process.stderr.write(`oa-pro error: ${err instanceof Error ? err.message : String(err)}\n`)
      process.exitCode = 1
    })
}
