#!/usr/bin/env node
// Firm reason: 5 (Thin CLI & ESM module shim forwarding to canonical apps/web/public/desktop-host-bridge.mjs, #14322).
import path from "node:path"
import { parseArgs, startDesktopHostBridge } from "../public/desktop-host-bridge.mjs"

export * from "../public/desktop-host-bridge.mjs"

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)

if (isDirectRun) {
  const opts = parseArgs(process.argv.slice(2))
  startDesktopHostBridge(opts).catch((err) => {
    console.error("[desktop-bridge] fatal:", err)
    process.exit(1)
  })
}
