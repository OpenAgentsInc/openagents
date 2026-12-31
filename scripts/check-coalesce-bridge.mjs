#!/usr/bin/env node
/**
 * Verifies 1:1 Coalesce dual-plane bridge lockstep (`#15054`):
 * 1. All 49 control RPC methods across:
 *    - `protocols/proto/mobile/mobile-bridge-rpc-v1.json`
 *    - `packages/shared/src/mobile-bridge.ts`
 *    - `packages/coalesce/src/CoalesceHostPort.ts`
 *    - `#authority` `runtime/local/coalesce/coalesce-core.coax` (`coalesce_admit_rpc`)
 * 2. Zero-base64 `CSHM` binary slot header magic/constants (`"CSHM"`, version `1`,
 *    32-byte header, max slot bytes `67_108_864`) across:
 *    - `protocols/proto/coalesce/coalesce-shm-v1.json` (and `protocols/proto/registry.json`)
 *    - `packages/coalesce/src/CoalesceBinaryPort.ts`
 *    - `#authority` `runtime/local/coalesce/shm-slot.coax`
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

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
const coaxCore = readUtf8("runtime/local/coalesce/coalesce-core.coax")
const coaxShm = readUtf8("runtime/local/coalesce/shm-slot.coax")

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
  if (!coaxCore.includes(`"${rpc}"`)) {
    errors.push(`runtime/local/coalesce/coalesce-core.coax missing "${rpc}"`)
  }
}

// 2. Verify CSHM binary slot contract across proto, registry, TS, and Coax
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
  errors.push("runtime/local/coalesce/shm-slot.coax missing CSHM magic/version/32/67_108_864")
}

if (errors.length > 0) {
  console.error("[check-coalesce-bridge] FAILED:\n  - " + errors.join("\n  - "))
  process.exit(1)
}

console.log(
  `[check-coalesce-bridge] OK — ${REQUIRED_RPCS.length}/49 control RPCs + CSHM (32B, v1, <=64MiB) locked across proto, shared, @openagentsinc/coalesce, and Coax #authority.`
)
