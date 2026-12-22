#!/usr/bin/env node
/**
 * Verifies 1:1 literal RPC parity between `packages/shared/src/mobile-bridge.ts`,
 * `apps/psionic-mobile/src/bridge.ts`, `#authority` `runtime/local/mobile/psionic-mobile-core.coax`,
 * and `MobileBridgeHost.swift`.
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const sharedBridge = fs.readFileSync(
  path.join(repoRoot, "packages/shared/src/mobile-bridge.ts"),
  "utf8"
)
const tsBridge = fs.readFileSync(path.join(repoRoot, "apps/psionic-mobile/src/bridge.ts"), "utf8")
const coaxCore = fs.readFileSync(
  path.join(repoRoot, "runtime/local/mobile/psionic-mobile-core.coax"),
  "utf8"
)
const swiftHost = fs.readFileSync(
  path.join(repoRoot, "apps/psionic-mobile/ios/Sources/MobileBridgeHost.swift"),
  "utf8"
)

const REQUIRED_RPCS = ["boot.getInitSnapshot", "boot.markInteractive", "core.ping", "device.haptic"]

const missing = []
for (const rpc of REQUIRED_RPCS) {
  if (!sharedBridge.includes(`"${rpc}"`)) missing.push(`shared mobile-bridge.ts missing "${rpc}"`)
  if (!tsBridge.includes(`"${rpc}"`)) missing.push(`TS bridge missing "${rpc}"`)
  if (!coaxCore.includes(`"${rpc}"`)) missing.push(`Coax #authority core missing "${rpc}"`)
  if (!swiftHost.includes(`"${rpc}"`)) missing.push(`Swift MobileBridgeHost missing "${rpc}"`)
}

if (missing.length > 0) {
  console.error("[check-psionic-mobile-bridge] FAILED:\n  - " + missing.join("\n  - "))
  process.exit(1)
}

console.log(
  `[check-psionic-mobile-bridge] OK — ${REQUIRED_RPCS.length} mobile bridge RPCs locked across shared, TS, Coax #authority, and Swift.`
)
