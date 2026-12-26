import {
  COALESCE_CONTROL_RPC_METHODS,
  CSHM_DTYPE_F32,
  CSHM_FLAG_GPU_SHARED,
  CSHM_FLAG_PAYLOAD_CRC,
  CSHM_HEADER_BYTES,
  CSHM_MAGIC,
  CSHM_MAX_SLOT_BYTES,
  CSHM_VERSION,
  dtypeByteStride,
  encodeCoalesceShmFrame,
  fnv1a32,
  formatCoalesceShmUrl,
  isAdmittedCoalesceRpcMethod,
  isValidCoalesceShmSlotId,
  OPENAGENTS_CLOUD_API_V1_BASE,
  validateOpenAgentsCloudBaseUrl,
  verifyCapabilityGrantChain,
  type CoalesceCapabilityGrant,
  type CoalesceShmDtypeCode
} from "@openagentsinc/coalesce"
import { Schema } from "effect"

export const COALESCE_ADMITTED_RPC_COUNT = COALESCE_CONTROL_RPC_METHODS.length

export const DEMO_RUNTIME_FINGERPRINT =
  "8f4c2e91b7d03a65c1e84029f5a7d3126b8e04c9a1f73d52e80b46c19d7a3e50" as const

export const ROOT_DEMO_CAPABILITY_GRANTS: ReadonlyArray<CoalesceCapabilityGrant> = [
  {
    via: ["root", "voice-orb"],
    capabilities: ["voice.startDuplex", "voice.stopDuplex", "gpu.surface.set"]
  },
  {
    via: ["root", "pair-hud"],
    capabilities: ["pair.scanQr", "pair.openNative", "gpu.nativeUnderlay"]
  },
  {
    via: ["root", "zealot-guard"],
    capabilities: ["zealot.probe", "zealot.load", "psionic.weights.download"]
  }
]

export const BridgeAdmitPresetSchema = Schema.Literals([
  "admit_f32",
  "unaligned_f32",
  "unauthed_grant",
  "stale_gen_409"
])
export type BridgeAdmitPreset = typeof BridgeAdmitPresetSchema.Type

export const BridgeAdmitRequestSchema = Schema.Struct({
  rpcMethod: Schema.String,
  viaChain: Schema.Array(Schema.String),
  capability: Schema.String,
  slotId: Schema.String,
  dtype: Schema.Number,
  flags: Schema.Number,
  generation: Schema.Number,
  expectedGeneration: Schema.Number,
  byteLength: Schema.Number,
  dim0: Schema.Number,
  dim1: Schema.Number,
  cloudApiBase: Schema.String
})
export type BridgeAdmitRequest = typeof BridgeAdmitRequestSchema.Type

export const CshmHeaderViewSchema = Schema.Struct({
  magic: Schema.Literal("CSHM"),
  version: Schema.Literal(1),
  headerBytes: Schema.Literal(32),
  dtype: Schema.Number,
  dtypeLabel: Schema.String,
  flags: Schema.Number,
  flagsLabel: Schema.String,
  generation: Schema.Number,
  byteLength: Schema.Number,
  fnv1a32: Schema.Number,
  fnv1a32Hex: Schema.String,
  dim0: Schema.Number,
  dim1: Schema.Number
})
export type CshmHeaderView = typeof CshmHeaderViewSchema.Type

export const BridgeAdmitReceiptSchema = Schema.Struct({
  ok: Schema.Boolean,
  admitted: Schema.Boolean,
  status: Schema.Literals([200, 403, 409, 422]),
  code: Schema.String,
  message: Schema.String,
  rpcMethod: Schema.String,
  admittedRpcCount: Schema.Number,
  viaChain: Schema.Array(Schema.String),
  capability: Schema.String,
  cloudApiBase: Schema.String,
  runtimeFingerprint: Schema.String,
  iosShmUrl: Schema.String,
  androidShmUrl: Schema.String,
  cshmHeader: Schema.NullOr(CshmHeaderViewSchema),
  rawBinaryBytes: Schema.Number,
  base64JsonBytes: Schema.Number,
  base64ExpansionPct: Schema.Number,
  jsonExpansionPct: Schema.Number,
  transport: Schema.Literals(["server-http", "deterministic-local"])
})
export type BridgeAdmitReceipt = typeof BridgeAdmitReceiptSchema.Type

export const INITIAL_BRIDGE_ADMIT_REQUEST: BridgeAdmitRequest = {
  rpcMethod: "voice.startDuplex",
  viaChain: ["root", "voice-orb"],
  capability: "voice.startDuplex",
  slotId: "voice.vad.bars",
  dtype: CSHM_DTYPE_F32,
  flags: CSHM_FLAG_GPU_SHARED | CSHM_FLAG_PAYLOAD_CRC,
  generation: 7,
  expectedGeneration: 7,
  byteLength: 96,
  dim0: 24,
  dim1: 1,
  cloudApiBase: OPENAGENTS_CLOUD_API_V1_BASE
}

export function presetToBridgeAdmitRequest(preset: BridgeAdmitPreset): BridgeAdmitRequest {
  if (preset === "unaligned_f32") {
    return {
      ...INITIAL_BRIDGE_ADMIT_REQUEST,
      viaChain: [...INITIAL_BRIDGE_ADMIT_REQUEST.viaChain],
      byteLength: 97
    }
  }
  if (preset === "unauthed_grant") {
    return {
      ...INITIAL_BRIDGE_ADMIT_REQUEST,
      viaChain: ["plugin", "third-party"],
      capability: "voice.startDuplex"
    }
  }
  if (preset === "stale_gen_409") {
    return {
      ...INITIAL_BRIDGE_ADMIT_REQUEST,
      viaChain: [...INITIAL_BRIDGE_ADMIT_REQUEST.viaChain],
      generation: 8,
      expectedGeneration: 7
    }
  }
  return {
    ...INITIAL_BRIDGE_ADMIT_REQUEST,
    viaChain: [...INITIAL_BRIDGE_ADMIT_REQUEST.viaChain]
  }
}

function dtypeCodeLabel(dtype: number): string {
  switch (dtype) {
    case 0:
      return "u8"
    case 1:
      return "i16"
    case 2:
      return "f16"
    case 3:
      return "f32"
    case 4:
      return "i32"
    case 5:
      return "u32"
    default:
      return "unknown"
  }
}

function flagsMaskLabel(flags: number): string {
  const names: Array<string> = []
  if ((flags & 1) !== 0) names.push("READONLY_MMAP")
  if ((flags & 2) !== 0) names.push("GPU_SHARED")
  if ((flags & 4) !== 0) names.push("PAYLOAD_CRC")
  return names.length > 0 ? names.join(" | ") : "NONE"
}

export function buildDeterministicDemoPayload(byteLength: number): Uint8Array {
  const out = new Uint8Array(byteLength)
  for (let i = 0; i < byteLength; i++) {
    out[i] = (i * 37 + 0x5a) & 0xff
  }
  return out
}

export function computeDeterministicCshmCrc(params: {
  readonly dtype: CoalesceShmDtypeCode
  readonly flags: number
  readonly generation: bigint
  readonly byteLength: number
  readonly dim0: number
  readonly dim1: number
}): { readonly fnv1a32: number; readonly fnv1a32Hex: string } {
  if (params.byteLength <= 4_096) {
    const payload = buildDeterministicDemoPayload(params.byteLength)
    const frame = encodeCoalesceShmFrame({
      dtype: params.dtype,
      flags: params.flags,
      generation: params.generation,
      payload,
      dim0: params.dim0,
      dim1: params.dim1
    })
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
    const crc = view.getUint32(20, true)
    return {
      fnv1a32: crc,
      fnv1a32Hex: `0x${crc.toString(16).padStart(8, "0")}`
    }
  }

  // Bounded O(1) header checksum for large <= 64 MiB descriptor checks without large heap allocs
  const head = new Uint8Array(20)
  head[0] = 0x43
  head[1] = 0x53
  head[2] = 0x48
  head[3] = 0x4d
  const view = new DataView(head.buffer)
  view.setUint16(4, CSHM_VERSION, true)
  view.setUint8(6, params.dtype)
  view.setUint8(7, params.flags)
  view.setBigUint64(8, params.generation, true)
  view.setUint32(16, params.byteLength, true)
  const crc = fnv1a32(head)
  return {
    fnv1a32: crc,
    fnv1a32Hex: `0x${crc.toString(16).padStart(8, "0")}`
  }
}

export function evaluateBridgeAdmit(
  raw: unknown,
  options?: { readonly transport?: "server-http" | "deterministic-local" | undefined }
): BridgeAdmitReceipt {
  const transport = options?.transport ?? "deterministic-local"
  const rec =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {}

  const rpcMethod = typeof rec["rpcMethod"] === "string" ? rec["rpcMethod"].trim() : ""
  const viaChain = Array.isArray(rec["viaChain"])
    ? rec["viaChain"].filter((x): x is string => typeof x === "string")
    : []
  const capability = typeof rec["capability"] === "string" ? rec["capability"].trim() : ""
  const slotId = typeof rec["slotId"] === "string" ? rec["slotId"].trim() : ""
  const dtype = typeof rec["dtype"] === "number" ? rec["dtype"] : -1
  const flags = typeof rec["flags"] === "number" ? rec["flags"] : 0
  const generation = typeof rec["generation"] === "number" ? rec["generation"] : 0
  const expectedGeneration =
    typeof rec["expectedGeneration"] === "number" ? rec["expectedGeneration"] : 0
  const byteLength = typeof rec["byteLength"] === "number" ? rec["byteLength"] : -1
  const dim0 = typeof rec["dim0"] === "number" && Number.isInteger(rec["dim0"]) && rec["dim0"] >= 0 ? rec["dim0"] : 0
  const dim1 = typeof rec["dim1"] === "number" && Number.isInteger(rec["dim1"]) && rec["dim1"] >= 0 ? rec["dim1"] : 0
  const cloudApiBase =
    typeof rec["cloudApiBase"] === "string" ? rec["cloudApiBase"].trim() : OPENAGENTS_CLOUD_API_V1_BASE

  const rawBinaryBytes = Math.max(0, CSHM_HEADER_BYTES + Math.max(0, Number.isFinite(byteLength) ? Math.trunc(byteLength) : 0))
  const base64JsonBytes = Math.ceil((rawBinaryBytes * 4) / 3) + 64
  const safeSlotPreview = isValidCoalesceShmSlotId(slotId) ? slotId : "invalid-slot"
  const safeGenBig =
    Number.isInteger(generation) && generation > 0 ? BigInt(generation) : 1n
  const iosShmUrl = formatCoalesceShmUrl("ios", safeSlotPreview, safeGenBig)
  const androidShmUrl = formatCoalesceShmUrl("android", safeSlotPreview, safeGenBig)

  const makeRejected = (
    status: 403 | 409 | 422,
    code: string,
    message: string
  ): BridgeAdmitReceipt => ({
    ok: false,
    admitted: false,
    status,
    code,
    message,
    rpcMethod,
    admittedRpcCount: COALESCE_ADMITTED_RPC_COUNT,
    viaChain,
    capability,
    cloudApiBase,
    runtimeFingerprint: DEMO_RUNTIME_FINGERPRINT,
    iosShmUrl,
    androidShmUrl,
    cshmHeader: null,
    rawBinaryBytes,
    base64JsonBytes,
    base64ExpansionPct: 0,
    jsonExpansionPct: 33,
    transport
  })

  // 1. Authority & Cloud Governance checks -> 403
  if (!isAdmittedCoalesceRpcMethod(rpcMethod)) {
    return makeRejected(
      403,
      "unadmitted_rpc",
      `RPC "${rpcMethod || "<empty>"}" is outside the 49 locked CoalesceHostPort methods.`
    )
  }
  if (!validateOpenAgentsCloudBaseUrl(cloudApiBase)) {
    return makeRejected(
      403,
      "cloud_url_forbidden",
      `Cloud endpoint "${cloudApiBase}" rejected: must route via ${OPENAGENTS_CLOUD_API_V1_BASE}.`
    )
  }
  if (!verifyCapabilityGrantChain(ROOT_DEMO_CAPABILITY_GRANTS, viaChain, capability)) {
    return makeRejected(
      403,
      "capability_ungranted",
      `E0618: Capability "${capability}" is not granted via [${viaChain.join(" -> ")}].`
    )
  }

  // 2. CSHM 32-byte slot descriptor bounds & alignment -> 422
  if (!isValidCoalesceShmSlotId(slotId)) {
    return makeRejected(422, "invalid_slot_id", `Invalid CSHM slot identifier "${slotId}".`)
  }
  const stride = dtypeByteStride(dtype)
  if (stride === 0 || !Number.isInteger(flags) || flags < 0 || flags > 7) {
    return makeRejected(
      422,
      "malformed_header",
      `Invalid CSHM dtype (${String(dtype)}) or flags (${String(flags)}).`
    )
  }
  if (!Number.isInteger(generation) || generation < 1) {
    return makeRejected(
      422,
      "invalid_generation",
      `CSHM generation must be integer >= 1 (received ${String(generation)}).`
    )
  }
  if (!Number.isInteger(byteLength) || byteLength < 0 || byteLength > CSHM_MAX_SLOT_BYTES) {
    return makeRejected(
      422,
      "size_exceeded",
      `CSHM byteLength (${String(byteLength)} B) exceeds 64 MiB (${CSHM_MAX_SLOT_BYTES} B) bound.`
    )
  }
  if (byteLength % stride !== 0) {
    return makeRejected(
      422,
      "unaligned_stride",
      `CSHM ${dtypeCodeLabel(dtype)} byteLength (${byteLength} B) is unaligned to ${stride}-byte stride.`
    )
  }
  if (!Number.isInteger(expectedGeneration) || expectedGeneration < 0) {
    return makeRejected(
      422,
      "invalid_expected_generation",
      `Expected generation fence must be >= 0 (received ${String(expectedGeneration)}).`
    )
  }

  // 3. Monotonic ABA generation fence -> 409
  if (expectedGeneration > 0 && expectedGeneration !== generation) {
    return makeRejected(
      409,
      "stale_generation",
      `409 Stale CSHM fence: requested gen ${expectedGeneration}, active slot is gen ${generation}.`
    )
  }

  const validDtype = dtype as CoalesceShmDtypeCode
  const crc = computeDeterministicCshmCrc({
    dtype: validDtype,
    flags,
    generation: BigInt(generation),
    byteLength,
    dim0,
    dim1
  })

  return {
    ok: true,
    admitted: true,
    status: 200,
    code: "admitted",
    message: `Admitted ${rpcMethod} + CSHM ${slotId} (gen ${generation}, 0% base64 overhead).`,
    rpcMethod,
    admittedRpcCount: COALESCE_ADMITTED_RPC_COUNT,
    viaChain,
    capability,
    cloudApiBase,
    runtimeFingerprint: DEMO_RUNTIME_FINGERPRINT,
    iosShmUrl: formatCoalesceShmUrl("ios", slotId, BigInt(generation)),
    androidShmUrl: formatCoalesceShmUrl("android", slotId, BigInt(generation)),
    cshmHeader: {
      magic: CSHM_MAGIC,
      version: CSHM_VERSION,
      headerBytes: CSHM_HEADER_BYTES,
      dtype: validDtype,
      dtypeLabel: dtypeCodeLabel(validDtype),
      flags,
      flagsLabel: flagsMaskLabel(flags),
      generation,
      byteLength,
      fnv1a32: crc.fnv1a32,
      fnv1a32Hex: crc.fnv1a32Hex,
      dim0,
      dim1
    },
    rawBinaryBytes: CSHM_HEADER_BYTES + byteLength,
    base64JsonBytes,
    base64ExpansionPct: 0,
    jsonExpansionPct: 33,
    transport
  }
}
