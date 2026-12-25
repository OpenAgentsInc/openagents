#!/usr/bin/env node
/**
 * Verifies 1:1 Coalesce dual-plane bridge lockstep (`#15054`):
 * 1. All 42 control RPC methods across:
 *    - `protocols/proto/mobile/mobile-bridge-rpc-v1.json`
 *    - `packages/shared/src/mobile-bridge.ts`
 *    - `packages/coalesce/src/CoalesceHostPort.ts`
 *    - `apps/psionic-mobile/src/bridge.ts`
 *    - `#authority` `runtime/local/coalesce/coalesce-core.coax` (`coalesce_admit_rpc`)
 *    - `apps/psionic-mobile/ios/Sources/MobileBridgeHost.swift`
 *    - `apps/psionic-mobile/android/app/src/main/java/com/openagents/psioniccode/MobileBridgeHost.kt`
 * 2. Zero-base64 `CSHM` binary slot header magic/constants (`"CSHM"`, version `1`,
 *    32-byte header, max slot bytes `67_108_864`) across:
 *    - `protocols/proto/coalesce/coalesce-shm-v1.json` (and `protocols/proto/registry.json`)
 *    - `packages/coalesce/src/CoalesceBinaryPort.ts`
 *    - `#authority` `runtime/local/coalesce/shm-slot.coax`
 *    - `apps/psionic-mobile/ios/Sources/MobileWebSchemeHandler.swift`
 *    - `apps/psionic-mobile/android/app/src/main/java/com/openagents/psioniccode/MainActivity.kt` & `PmcNativeBridge.kt`
 *    - `apps/desktop/src/preload/index.ts`
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

function readUtf8(relPath) {
  return fs.readFileSync(path.join(repoRoot, relPath), "utf8")
}

const rpcProto = JSON.parse(readUtf8("protocols/proto/mobile/mobile-bridge-rpc-v1.json"))
const shmProto = JSON.parse(readUtf8("protocols/proto/coalesce/coalesce-shm-v1.json"))
const registryJson = JSON.parse(readUtf8("protocols/proto/registry.json"))

const sharedBridge = readUtf8("packages/shared/src/mobile-bridge.ts")
const coalesceHostPort = readUtf8("packages/coalesce/src/CoalesceHostPort.ts")
const coalesceBinaryPort = readUtf8("packages/coalesce/src/CoalesceBinaryPort.ts")
const mobileTsBridge = readUtf8("apps/psionic-mobile/src/bridge.ts")
const coaxCore = readUtf8("runtime/local/coalesce/coalesce-core.coax")
const coaxShm = readUtf8("runtime/local/coalesce/shm-slot.coax")
const swiftHost = readUtf8("apps/psionic-mobile/ios/Sources/MobileBridgeHost.swift")
const swiftScheme = readUtf8("apps/psionic-mobile/ios/Sources/MobileWebSchemeHandler.swift")
const kotlinHost = readUtf8(
  "apps/psionic-mobile/android/app/src/main/java/com/openagents/psioniccode/MobileBridgeHost.kt"
)
const kotlinMain = readUtf8(
  "apps/psionic-mobile/android/app/src/main/java/com/openagents/psioniccode/MainActivity.kt"
)
const kotlinNative = readUtf8(
  "apps/psionic-mobile/android/app/src/main/java/com/openagents/psioniccode/PmcNativeBridge.kt"
)
const desktopPreload = readUtf8("apps/desktop/src/preload/index.ts")

const REQUIRED_RPCS = rpcProto.contracts?.[0]?.methods ?? []
const errors = []

if (!Array.isArray(REQUIRED_RPCS) || REQUIRED_RPCS.length !== 49) {
  errors.push(
    `Expected exactly 49 locked RPC methods in mobile-bridge-rpc-v1.json, got ${REQUIRED_RPCS.length}`
  )
}

if (!coaxCore.includes("coalesce_admit_rpc")) {
  errors.push("runtime/local/coalesce/coalesce-core.coax missing coalesce_admit_rpc")
}

for (const rpc of REQUIRED_RPCS) {
  if (!sharedBridge.includes(`"${rpc}"`)) {
    errors.push(`packages/shared/src/mobile-bridge.ts missing "${rpc}"`)
  }
  if (!coalesceHostPort.includes(`"${rpc}"`)) {
    errors.push(`packages/coalesce/src/CoalesceHostPort.ts missing "${rpc}"`)
  }
  if (!mobileTsBridge.includes(rpc) && !mobileTsBridge.includes("PSIONIC_MOBILE_RPC_METHODS")) {
    errors.push(`apps/psionic-mobile/src/bridge.ts missing "${rpc}"`)
  }
  if (!coaxCore.includes(`"${rpc}"`)) {
    errors.push(`runtime/local/coalesce/coalesce-core.coax missing "${rpc}"`)
  }
  if (!swiftHost.includes(`"${rpc}"`)) {
    errors.push(`MobileBridgeHost.swift missing "${rpc}"`)
  }
  if (!kotlinHost.includes(`"${rpc}"`)) {
    errors.push(`MobileBridgeHost.kt missing "${rpc}"`)
  }
}

// 2. Verify CSHM binary slot contract across proto, registry, TS, Coax, Swift, Kotlin, and Desktop
const shmContract = shmProto.contracts?.[0]
if (
  !shmContract ||
  shmContract.id !== "oa.coalesce.shm.v1" ||
  shmContract.magic !== "CSHM" ||
  shmContract.version !== 1 ||
  shmContract.header_bytes !== 32 ||
  shmContract.max_slot_bytes !== 67_108_864
) {
  errors.push("protocols/proto/coalesce/coalesce-shm-v1.json missing canonical CSHM v1 constants")
}

const regEntry = (registryJson.shapes ?? []).find((s) => s.id === "oa.coalesce.shm.v1")
if (!regEntry) {
  errors.push("protocols/proto/registry.json missing oa.coalesce.shm.v1 registration")
}

function hasMaxBytesToken(src) {
  return src.includes("67_108_864") || src.includes("67108864")
}

if (
  !coalesceBinaryPort.includes('"CSHM"') ||
  !coalesceBinaryPort.includes("CSHM_VERSION = 1") ||
  !coalesceBinaryPort.includes("CSHM_HEADER_BYTES = 32") ||
  !hasMaxBytesToken(coalesceBinaryPort)
) {
  errors.push("packages/coalesce/src/CoalesceBinaryPort.ts missing CSHM magic/version/32/67_108_864")
}

if (
  !coaxShm.includes("0x43") ||
  !coaxShm.includes("0x53") ||
  !coaxShm.includes("0x48") ||
  !coaxShm.includes("0x4D") ||
  !coaxShm.includes("CSHM_HEADER_BYTES   :: 32") ||
  !coaxShm.includes("CSHM_VERSION        :: cast(u16)1") ||
  !hasMaxBytesToken(coaxShm)
) {
  errors.push("runtime/local/coalesce/shm-slot.coax missing CSHM magic/version/32/67108864")
}

if (
  !swiftScheme.includes('"CSHM"') ||
  !hasMaxBytesToken(swiftScheme) ||
  !swiftScheme.includes("X-Coalesce-Shm-Gen") ||
  !swiftScheme.includes("409")
) {
  errors.push("MobileWebSchemeHandler.swift missing CSHM / 67_108_864 / X-Coalesce-Shm-Gen / 409")
}

const kotlinCombined = `${kotlinMain}\n${kotlinNative}`
if (
  !kotlinCombined.includes('"CSHM"') ||
  !hasMaxBytesToken(kotlinCombined) ||
  !kotlinMain.includes("/__shm/") ||
  !kotlinNative.includes("readShmSlot") ||
  !kotlinMain.includes("409")
) {
  errors.push("Android MainActivity.kt / PmcNativeBridge.kt missing CSHM / /__shm/ / readShmSlot / 409")
}

if (
  !desktopPreload.includes('"CSHM"') ||
  !desktopPreload.includes("CSHM_VERSION = 1") ||
  !hasMaxBytesToken(desktopPreload) ||
  !desktopPreload.includes("readBinarySlot")
) {
  errors.push("apps/desktop/src/preload/index.ts missing CSHM / 67_108_864 / readBinarySlot")
}

// 3. Verify runtimeFingerprint determinism (64-hex SHA-256 including runtime/local/coalesce/*.coax)
const pmuMod = await import(
  pathToFileURL(path.join(repoRoot, "apps/psionic-mobile/scripts/pmu1-format.mjs")).href
)
const fp1 = pmuMod.computeMobileRuntimeFingerprint(repoRoot)
const fp2 = pmuMod.computeMobileRuntimeFingerprint(repoRoot)
if (typeof fp1 !== "string" || !/^[0-9a-f]{64}$/.test(fp1) || fp1 !== fp2) {
  errors.push(`Invalid or non-deterministic runtimeFingerprint: ${String(fp1)}`)
}

if (errors.length > 0) {
  console.error("[check-coalesce-bridge] FAILED:\n  - " + errors.join("\n  - "))
  process.exit(1)
}

console.log(
  `[check-coalesce-bridge] OK — ${REQUIRED_RPCS.length}/49 control RPCs + CSHM (32B, v1, <=64MiB) locked across proto, shared, @openagentsinc/coalesce, Coax #authority, Swift, Kotlin, and Desktop (runtimeFingerprint=${fp1.slice(0, 16)}...).`
)
