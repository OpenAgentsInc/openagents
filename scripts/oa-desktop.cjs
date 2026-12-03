#!/usr/bin/env node
// Firm reason: 5 (Thin CommonJS CLI & module delegation shim to canonical apps/web/public/oa-desktop.cjs, #14322).
"use strict"
const cli = require("../apps/web/public/oa-desktop.cjs")
module.exports = cli
if (require.main === module) {
  cli.runCli(process.argv.slice(2)).then((code) => process.exit(code)).catch((err) => {
    process.stderr.write(`oa-desktop error: ${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  })
}
