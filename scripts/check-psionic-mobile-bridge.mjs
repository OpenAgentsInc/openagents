#!/usr/bin/env node
/**
 * Verifies 1:1 literal RPC parity across all 6 mobile bridge targets:
 * - `protocols/proto/mobile/mobile-bridge-rpc-v1.json`
 * - `packages/shared/src/mobile-bridge.ts`
 * - `apps/psionic-mobile/src/bridge.ts`
 * - `#authority` `runtime/local/mobile/psionic-mobile-core.coax`
 * - `apps/psionic-mobile/ios/Sources/MobileBridgeHost.swift`
 * - `apps/psionic-mobile/android/app/src/main/java/com/openagents/psioniccode/MobileBridgeHost.kt`
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const protoJson = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "protocols/proto/mobile/mobile-bridge-rpc-v1.json"), "utf8")
)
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
const kotlinHost = fs.readFileSync(
  path.join(
    repoRoot,
    "apps/psionic-mobile/android/app/src/main/java/com/openagents/psioniccode/MobileBridgeHost.kt"
  ),
  "utf8"
)

const REQUIRED_RPCS = protoJson.contracts?.[0]?.methods ?? []
if (!Array.isArray(REQUIRED_RPCS) || REQUIRED_RPCS.length === 0) {
  console.error("[check-psionic-mobile-bridge] FAILED: empty methods in mobile-bridge-rpc-v1.json")
  process.exit(1)
}

const missing = []
for (const rpc of REQUIRED_RPCS) {
  if (!sharedBridge.includes(`"${rpc}"`)) missing.push(`shared mobile-bridge.ts missing "${rpc}"`)
  if (!tsBridge.includes(`"${rpc}"`)) missing.push(`TS bridge missing "${rpc}"`)
  if (!coaxCore.includes(`"${rpc}"`)) missing.push(`Coax #authority core missing "${rpc}"`)
  if (!swiftHost.includes(`"${rpc}"`)) missing.push(`Swift MobileBridgeHost missing "${rpc}"`)
  if (!kotlinHost.includes(`"${rpc}"`)) missing.push(`Kotlin MobileBridgeHost missing "${rpc}"`)
}

if (missing.length > 0) {
  console.error("[check-psionic-mobile-bridge] FAILED:\n  - " + missing.join("\n  - "))
  process.exit(1)
}

console.log(
  `[check-psionic-mobile-bridge] OK — ${REQUIRED_RPCS.length} mobile bridge RPCs locked across proto, shared, TS, Coax #authority, Swift, and Kotlin.`
)
