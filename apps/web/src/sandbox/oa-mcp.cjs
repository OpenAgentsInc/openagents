#!/usr/bin/env node
// Firm reason: 5 (Thin CommonJS CLI & module delegation shim to canonical apps/web/public/oa-mcp.cjs, #14322).
"use strict"
const cli = require("../../public/oa-mcp.cjs")
module.exports = cli
if (require.main === module) {
  cli.runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  }).catch((err) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    process.exitCode = 1
  })
}
