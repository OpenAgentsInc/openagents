/**
 * Schema-Typed Control Plane (`CoalesceHostPort`), Root-Only Capability `Grant { via: [...] }`,
 * Unified `"PSB1"` Continuation Snapshot, and Pure Effect v4 `PMU1` 2-Strike OTA Supervisor (`#15054`, `#15081`).
 */
import {
  PSIONIC_MOBILE_PERSONAL_CAPABILITIES,
  PSIONIC_MOBILE_PMU1_SCHEMA_V1,
  type MobileBridgeRpcMethod,
  type MobileBridgeRpcParams,
  type MobileBridgeRpcResult,
  type MobileOtaApplyResult,
  type MobileOtaStageResult,
  type MobileOtaStatus,
  type MobilePersonalCapability
} from "@openagentsinc/shared/mobile-bridge.ts"
import { sha256Hex, utf8Encode } from "@openagentsinc/shared/sha256.ts"
import { Context, Effect, Schema, Semaphore } from "effect"

export const COALESCE_CONTROL_RPC_METHODS = [
  "boot.getInitSnapshot",
  "boot.markInteractive",
  "core.ping",
  "device.haptic",
  "hosts.list",
  "hosts.previewPair",
  "hosts.redeemPair",
  "hosts.remove",
  "hosts.race",
  "hosts.diagnose",
  "hosts.discoverLan",
  "media.pickAttachments",
  "media.listRecentPhotos",
  "media.pickRecentPhoto",
  "pair.scanQr",
  "search.fuzzyRank",
  "share.drainPending",
  "transport.request",
  "transport.openSse",
  "transport.closeSse",
  "ota.getStatus",
  "ota.checkAndStage",
  "ota.applyStaged",
  "auth.startOAuthPkce",
  "auth.passkeyPrf",
  "auth.cloudVault",
  "preview.open",
  "preview.close",
  "voice.startDuplex",
  "voice.stopDuplex",
  "liveActivity.update",
  "device.openExternalUrl",
  "device.shareFile",
  "zealot.getStatus",
  "zealot.download",
  "zealot.load",
  "zealot.unload",
  "zealot.deleteModel",
  "zealot.probe",
  "zealot.runBench",
  "gpu.surface.set",
  "pair.openNative",
  "voice.getStatus",
  "voice.prepareModel",
  "voice.deleteModel",
  "voice.dictationStart",
  "voice.dictationFinish",
  "voice.dictationCancel",
  "voice.setVocabulary"
] as const satisfies ReadonlyArray<MobileBridgeRpcMethod>

export type CoalesceControlRpcMethod = (typeof COALESCE_CONTROL_RPC_METHODS)[number]

const CONTROL_RPC_SET: ReadonlySet<string> = new Set<string>(COALESCE_CONTROL_RPC_METHODS)

export function isAdmittedCoalesceRpcMethod(method: string): method is CoalesceControlRpcMethod {
  return CONTROL_RPC_SET.has(method)
}

export const COALESCE_PERSONAL_CAPABILITIES = PSIONIC_MOBILE_PERSONAL_CAPABILITIES
export type CoalescePersonalCapability = MobilePersonalCapability

const PERSONAL_CAPABILITY_SET: ReadonlySet<string> = new Set<string>(COALESCE_PERSONAL_CAPABILITIES)

export function isAdmittedPersonalCapability(
  capability: string
): capability is CoalescePersonalCapability {
  return PERSONAL_CAPABILITY_SET.has(capability)
}

export const CoalesceControlErrorCode = Schema.Literals([
  "unadmitted_rpc",
  "capability_ungranted",
  "rpc_timeout",
  "host_rejected",
  "psb1_corrupt",
  "psb1_fingerprint_mismatch"
])
export type CoalesceControlErrorCode = typeof CoalesceControlErrorCode.Type

export class CoalesceHostPortError extends Schema.TaggedError<CoalesceHostPortError>()(
  "CoalesceHostPortError",
  {
    code: CoalesceControlErrorCode,
    method: Schema.optional(Schema.String),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

/**
 * Root-only transitive capability grant (`Grant { via: [...], capabilities: [...] }`).
 */
export interface CoalesceCapabilityGrant {
  readonly via: ReadonlyArray<string>
  readonly capabilities: ReadonlyArray<string>
}

export function verifyCapabilityGrantChain(
  grants: ReadonlyArray<CoalesceCapabilityGrant>,
  requestVia: ReadonlyArray<string>,
  capability: string
): boolean {
  if (requestVia.length === 0 || capability.trim().length === 0) return false
  for (const grant of grants) {
    if (grant.via.length !== requestVia.length) continue
    let chainMatch = true
    for (let i = 0; i < grant.via.length; i++) {
      if (grant.via[i] !== requestVia[i]) {
        chainMatch = false
        break
      }
    }
    if (chainMatch && grant.capabilities.includes(capability)) {
      return true
    }
  }
  return false
}

export function requireCapabilityGrant(
  grants: ReadonlyArray<CoalesceCapabilityGrant>,
  requestVia: ReadonlyArray<string>,
  capability: string
): Effect.Effect<void, CoalesceHostPortError> {
  if (verifyCapabilityGrantChain(grants, requestVia, capability)) {
    return Effect.void
  }
  return Effect.fail(
    new CoalesceHostPortError({
      code: "capability_ungranted",
      method: capability,
      message: `E0618: Capability "${capability}" is not granted via chain [${requestVia.join(" -> ")}].`
    })
  )
}

// ---- Unified "PSB1" Data-Only Continuation Snapshot & PMU1 Safe-Boundary Handoff ----

export const PMU1_WIRE_SCHEMA = PSIONIC_MOBILE_PMU1_SCHEMA_V1
export const DEFAULT_PRODUCTION_OTA_FEED_URL = "https://releases.openagents.com/psionic-mobile/ota"
export const DEFAULT_OTA_CHANNEL = "prod"

export const OTA_HEALTH_WINDOW_MS = 30_000 as const
export const OTA_MAX_QUARANTINE_STRIKES = 2 as const

export const PSB1_MAGIC = "PSB1" as const
export const PSB1_CONTINUATION_MAGIC = PSB1_MAGIC
export const PSB1_VERSION = 1 as const
export const PSB1_PREFIX_LEN = 16 as const
export const PSB1_HEADER_BYTES = PSB1_PREFIX_LEN

export interface CoalesceContinuationState {
  readonly schemaVersion: 1
  readonly runtimeFingerprint: string
  readonly schemaWatermark?: string | undefined
  readonly activeSessionId?: string | undefined
  readonly activeHostId?: string | undefined
  readonly activeSessionCursor?: string | undefined
  readonly composerDraft: string
  readonly scrollOffsetPt: number
  readonly scrollOffsetPx?: number | undefined
  readonly isFollowingTail: boolean
}

export interface OtaPsb1ContinuationState {
  readonly schemaVersion?: 1 | undefined
  readonly runtimeFingerprint?: string | undefined
  readonly composerDraft: string
  readonly scrollOffsetPx: number
  readonly scrollOffsetPt?: number | undefined
  readonly isFollowingTail?: boolean | undefined
  readonly activeSessionCursor: string
  readonly activeSessionId?: string | undefined
  readonly activeHostId?: string | undefined
  readonly schemaWatermark?: string | undefined
}

export function fnv1a64(bytes: Uint8Array): bigint {
  let h = 0xcbf29ce484222325n
  const prime = 0x00000100000001b3n
  const mask = 0xffff_ffff_ffff_ffffn
  for (let i = 0; i < bytes.byteLength; i++) {
    h ^= BigInt(bytes[i]!)
    h = (h * prime) & mask
  }
  return h
}

export const psb1Fnv1a64 = fnv1a64

function packPsb1Envelope(jsonBytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(PSB1_PREFIX_LEN + jsonBytes.byteLength)
  out[0] = 0x50 // 'P'
  out[1] = 0x53 // 'S'
  out[2] = 0x42 // 'B'
  out[3] = 0x31 // '1'
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)
  view.setUint16(4, PSB1_VERSION, true)
  view.setUint16(6, 0, true)
  view.setBigUint64(8, fnv1a64(jsonBytes), true)
  out.set(jsonBytes, PSB1_PREFIX_LEN)
  return out
}

export function encodePsb1Snapshot(state: CoalesceContinuationState): Uint8Array {
  const scrollPt = Number.isFinite(state.scrollOffsetPt) ? Math.trunc(state.scrollOffsetPt) : 0
  const normalized: CoalesceContinuationState = {
    schemaVersion: 1,
    runtimeFingerprint: state.runtimeFingerprint,
    schemaWatermark: state.schemaWatermark ?? PMU1_WIRE_SCHEMA,
    composerDraft: state.composerDraft,
    scrollOffsetPt: scrollPt,
    scrollOffsetPx: state.scrollOffsetPx ?? scrollPt,
    isFollowingTail: state.isFollowingTail,
    ...(state.activeSessionCursor !== undefined
      ? { activeSessionCursor: state.activeSessionCursor }
      : {}),
    ...(state.activeSessionId !== undefined ? { activeSessionId: state.activeSessionId } : {}),
    ...(state.activeHostId !== undefined ? { activeHostId: state.activeHostId } : {})
  }
  return packPsb1Envelope(new TextEncoder().encode(JSON.stringify(normalized)))
}

export function decodePsb1Snapshot(
  bytes: Uint8Array,
  expectedRuntimeFingerprint?: string | undefined,
  expectedSchemaWatermark: string = PMU1_WIRE_SCHEMA
): Effect.Effect<CoalesceContinuationState, CoalesceHostPortError> {
  if (
    bytes.byteLength <= PSB1_PREFIX_LEN ||
    bytes[0] !== 0x50 ||
    bytes[1] !== 0x53 ||
    bytes[2] !== 0x42 ||
    bytes[3] !== 0x31
  ) {
    return Effect.fail(
      new CoalesceHostPortError({
        code: "psb1_corrupt",
        message: "Invalid PSB1 magic or truncated header."
      })
    )
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const version = view.getUint16(4, true)
  const reserved = view.getUint16(6, true)
  if (version !== PSB1_VERSION || reserved !== 0) {
    return Effect.fail(
      new CoalesceHostPortError({
        code: "psb1_corrupt",
        message: `Unsupported PSB1 header version=${version} reserved=${reserved}`
      })
    )
  }
  const wantHash = view.getBigUint64(8, true)
  const payload = bytes.subarray(PSB1_PREFIX_LEN)
  if (fnv1a64(payload) !== wantHash) {
    return Effect.fail(
      new CoalesceHostPortError({
        code: "psb1_corrupt",
        message: "PSB1 fnv1a64 payload watermark mismatch."
      })
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(payload))
  } catch (cause) {
    return Effect.fail(
      new CoalesceHostPortError({
        code: "psb1_corrupt",
        message: "PSB1 JSON payload failed to parse.",
        cause
      })
    )
  }
  if (typeof parsed !== "object" || parsed === null) {
    return Effect.fail(
      new CoalesceHostPortError({
        code: "psb1_corrupt",
        message: "PSB1 continuation payload must be an object."
      })
    )
  }
  const rec = parsed as Record<string, unknown>
  const scrollPt =
    typeof rec["scrollOffsetPt"] === "number" && Number.isFinite(rec["scrollOffsetPt"])
      ? rec["scrollOffsetPt"]
      : typeof rec["scrollOffsetPx"] === "number" && Number.isFinite(rec["scrollOffsetPx"])
        ? rec["scrollOffsetPx"]
        : null
  if (
    rec["schemaVersion"] !== 1 ||
    typeof rec["runtimeFingerprint"] !== "string" ||
    typeof rec["composerDraft"] !== "string" ||
    scrollPt === null ||
    typeof rec["isFollowingTail"] !== "boolean"
  ) {
    return Effect.fail(
      new CoalesceHostPortError({
        code: "psb1_corrupt",
        message: "PSB1 continuation payload failed structural validation."
      })
    )
  }
  const watermark =
    typeof rec["schemaWatermark"] === "string" ? rec["schemaWatermark"] : PMU1_WIRE_SCHEMA
  if (watermark !== expectedSchemaWatermark) {
    return Effect.fail(
      new CoalesceHostPortError({
        code: "psb1_corrupt",
        message: `PSB1 schemaWatermark mismatch (${watermark} !== ${expectedSchemaWatermark}).`
      })
    )
  }
  if (
    expectedRuntimeFingerprint !== undefined &&
    rec["runtimeFingerprint"] !== expectedRuntimeFingerprint
  ) {
    return Effect.fail(
      new CoalesceHostPortError({
        code: "psb1_fingerprint_mismatch",
        message: `PSB1 runtimeFingerprint mismatch (${rec["runtimeFingerprint"]} != ${expectedRuntimeFingerprint}).`
      })
    )
  }
  return Effect.succeed({
    schemaVersion: 1,
    runtimeFingerprint: rec["runtimeFingerprint"],
    schemaWatermark: watermark,
    composerDraft: rec["composerDraft"],
    scrollOffsetPt: scrollPt,
    scrollOffsetPx:
      typeof rec["scrollOffsetPx"] === "number" && Number.isFinite(rec["scrollOffsetPx"])
        ? rec["scrollOffsetPx"]
        : scrollPt,
    isFollowingTail: rec["isFollowingTail"],
    ...(typeof rec["activeSessionCursor"] === "string"
      ? { activeSessionCursor: rec["activeSessionCursor"] }
      : {}),
    ...(typeof rec["activeSessionId"] === "string"
      ? { activeSessionId: rec["activeSessionId"] }
      : {}),
    ...(typeof rec["activeHostId"] === "string" ? { activeHostId: rec["activeHostId"] } : {})
  })
}

export function encodePsb1Continuation(state: OtaPsb1ContinuationState): Uint8Array {
  const scrollVal = Number.isFinite(state.scrollOffsetPt)
    ? Math.trunc(state.scrollOffsetPt!)
    : Number.isFinite(state.scrollOffsetPx)
      ? Math.trunc(state.scrollOffsetPx)
      : 0
  const normalized = {
    schemaVersion: 1 as const,
    runtimeFingerprint: typeof state.runtimeFingerprint === "string" ? state.runtimeFingerprint : "",
    composerDraft: String(state.composerDraft ?? ""),
    scrollOffsetPt: scrollVal,
    scrollOffsetPx: Number.isFinite(state.scrollOffsetPx) ? Math.trunc(state.scrollOffsetPx) : scrollVal,
    isFollowingTail: state.isFollowingTail ?? false,
    activeSessionCursor: String(state.activeSessionCursor ?? ""),
    schemaWatermark: state.schemaWatermark ?? PMU1_WIRE_SCHEMA,
    ...(state.activeSessionId !== undefined ? { activeSessionId: state.activeSessionId } : {}),
    ...(state.activeHostId !== undefined ? { activeHostId: state.activeHostId } : {})
  }
  return packPsb1Envelope(new TextEncoder().encode(JSON.stringify(normalized)))
}

export function decodePsb1Continuation(
  raw: Uint8Array | string,
  options?: {
    readonly expectedSchemaWatermark?: string | undefined
    readonly expectedRuntimeFingerprint?: string | undefined
  }
): OtaPsb1ContinuationState {
  const bytes = typeof raw === "string" ? new TextEncoder().encode(raw) : raw
  if (
    bytes.byteLength <= PSB1_HEADER_BYTES ||
    bytes[0] !== 0x50 ||
    bytes[1] !== 0x53 ||
    bytes[2] !== 0x42 ||
    bytes[3] !== 0x31
  ) {
    throw new CoalesceHostPortError({
      code: "psb1_corrupt",
      message: "Invalid PSB1 continuation header"
    })
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const version = view.getUint16(4, true)
  const reserved = view.getUint16(6, true)
  if (version !== 1 || reserved !== 0) {
    throw new CoalesceHostPortError({
      code: "psb1_corrupt",
      message: `Unsupported PSB1 continuation version=${version}`
    })
  }
  const expectedHash = view.getBigUint64(8, true)
  const payload = bytes.subarray(PSB1_HEADER_BYTES)
  if (fnv1a64(payload) !== expectedHash) {
    throw new CoalesceHostPortError({
      code: "psb1_corrupt",
      message: "PSB1 continuation fnv1a64 watermark mismatch"
    })
  }
  let parsedUnknown: unknown
  try {
    parsedUnknown = JSON.parse(new TextDecoder().decode(payload))
  } catch (cause) {
    throw new CoalesceHostPortError({
      code: "psb1_corrupt",
      message: "Malformed PSB1 continuation JSON",
      cause
    })
  }
  if (typeof parsedUnknown !== "object" || parsedUnknown === null) {
    throw new CoalesceHostPortError({
      code: "psb1_corrupt",
      message: "Malformed PSB1 continuation payload"
    })
  }
  const parsed = parsedUnknown as Record<string, unknown>
  if (typeof parsed["composerDraft"] !== "string") {
    throw new CoalesceHostPortError({
      code: "psb1_corrupt",
      message: "Malformed PSB1 continuation composerDraft"
    })
  }
  if (parsed["schemaVersion"] !== undefined && parsed["schemaVersion"] !== 1) {
    throw new CoalesceHostPortError({
      code: "psb1_corrupt",
      message: `Unsupported PSB1 schemaVersion=${String(parsed["schemaVersion"])}`
    })
  }
  const expectedWatermark = options?.expectedSchemaWatermark ?? PMU1_WIRE_SCHEMA
  const actualWatermark =
    typeof parsed["schemaWatermark"] === "string" ? parsed["schemaWatermark"] : ""
  if (actualWatermark !== expectedWatermark) {
    throw new CoalesceHostPortError({
      code: "psb1_corrupt",
      message: `PSB1 schemaWatermark mismatch (${actualWatermark} !== ${expectedWatermark})`
    })
  }
  const actualFp = typeof parsed["runtimeFingerprint"] === "string" ? parsed["runtimeFingerprint"] : ""
  if (
    options?.expectedRuntimeFingerprint !== undefined &&
    actualFp.length > 0 &&
    actualFp !== options.expectedRuntimeFingerprint
  ) {
    throw new CoalesceHostPortError({
      code: "psb1_fingerprint_mismatch",
      message: `PSB1 runtimeFingerprint mismatch (${actualFp} !== ${options.expectedRuntimeFingerprint})`
    })
  }
  const scrollPx =
    typeof parsed["scrollOffsetPx"] === "number" && Number.isFinite(parsed["scrollOffsetPx"])
      ? parsed["scrollOffsetPx"]
      : typeof parsed["scrollOffsetPt"] === "number" && Number.isFinite(parsed["scrollOffsetPt"])
        ? parsed["scrollOffsetPt"]
        : 0
  const scrollPt =
    typeof parsed["scrollOffsetPt"] === "number" && Number.isFinite(parsed["scrollOffsetPt"])
      ? parsed["scrollOffsetPt"]
      : scrollPx
  return {
    schemaVersion: 1,
    runtimeFingerprint: actualFp,
    composerDraft: parsed["composerDraft"],
    scrollOffsetPx: scrollPx,
    scrollOffsetPt: scrollPt,
    isFollowingTail: typeof parsed["isFollowingTail"] === "boolean" ? parsed["isFollowingTail"] : false,
    activeSessionCursor:
      typeof parsed["activeSessionCursor"] === "string" ? parsed["activeSessionCursor"] : "",
    schemaWatermark: actualWatermark,
    ...(typeof parsed["activeSessionId"] === "string"
      ? { activeSessionId: parsed["activeSessionId"] }
      : {}),
    ...(typeof parsed["activeHostId"] === "string" ? { activeHostId: parsed["activeHostId"] } : {})
  }
}

export function canApplySafeBoundaryOta(options: {
  readonly voiceActive: boolean
  readonly turnActive: boolean
  readonly approvalPending: boolean
  readonly hasUnsentDraft: boolean
  readonly psb1SnapshotPersisted?: boolean | undefined
}): boolean {
  const draftProtected = !options.hasUnsentDraft || options.psb1SnapshotPersisted === true
  return !options.voiceActive && !options.turnActive && !options.approvalPending && draftProtected
}

// ---- PMU1 Signed Web/WGSL/Scene OTA Engine (#15081) ----

export const FORBIDDEN_OTA_SEGMENT_SUFFIXES = [
  ".wasm",
  ".dylib",
  ".so",
  ".dex",
  ".jar",
  ".framework",
  ".xcframework",
  ".appex",
  ".apk",
  ".metallib"
] as const

export const ADMITTED_OTA_ASSET_EXTENSIONS = [
  ".js",
  ".mjs",
  ".css",
  ".html",
  ".json",
  ".wgsl",
  ".coaxscene",
  ".woff2",
  ".png",
  ".svg",
  ".webp",
  ".ico",
  ".txt",
  ".map",
  ".ttf",
  ".otf"
] as const

export function hasExecutableBinaryMagic(raw: Uint8Array): boolean {
  if (raw.byteLength < 4) return false
  const b0 = raw[0]!
  const b1 = raw[1]!
  const b2 = raw[2]!
  const b3 = raw[3]!
  if (b0 === 0x00 && b1 === 0x61 && b2 === 0x73 && b3 === 0x6d) return true // \x00asm
  if (b0 === 0x7f && b1 === 0x45 && b2 === 0x4c && b3 === 0x46) return true // \x7fELF
  if (b0 === 0xfe && b1 === 0xed && b2 === 0xfa && (b3 === 0xcf || b3 === 0xce)) return true // Mach-O 32/64 BE
  if ((b0 === 0xcf || b0 === 0xce) && b1 === 0xfa && b2 === 0xed && b3 === 0xfe) return true // Mach-O 32/64 LE
  if (b0 === 0xca && b1 === 0xfe && b2 === 0xba && (b3 === 0xbe || b3 === 0xbf)) return true // Mach-O Fat 32/64 BE
  if ((b0 === 0xbe || b0 === 0xbf) && b1 === 0xba && b2 === 0xfe && b3 === 0xca) return true // Mach-O Fat 32/64 LE
  if (b0 === 0x64 && b1 === 0x65 && b2 === 0x78 && b3 === 0x0a) return true // Android DEX
  return false
}

export function isAdmittedOtaAssetPath(relPath: string): boolean {
  if (typeof relPath !== "string" || relPath.length === 0 || relPath.length > 512) return false
  if (relPath.startsWith("/") || relPath.endsWith("/") || relPath.endsWith(".")) return false
  for (let i = 0; i < relPath.length; i++) {
    const code = relPath.charCodeAt(i)
    if (code <= 32 || code >= 127 || code === 92 || code === 37) return false
  }
  if (relPath.includes("..")) return false
  const lower = relPath.toLowerCase()
  const segments = lower.split("/")
  for (const seg of segments) {
    if (seg.length === 0 || seg === ".") return false
    for (const ext of FORBIDDEN_OTA_SEGMENT_SUFFIXES) {
      if (seg.endsWith(ext) || seg.includes(`${ext}.`)) return false
    }
  }
  const leaf = segments[segments.length - 1] ?? ""
  return ADMITTED_OTA_ASSET_EXTENSIONS.some((ext) => leaf.endsWith(ext))
}

export function resolvePmu1ManifestUrl(options: {
  readonly feedUrl: string
  readonly runtimeFingerprint: string
  readonly channel?: string | undefined
}): string {
  const trimmed = options.feedUrl.trim()
  if (trimmed.endsWith(".json")) {
    return trimmed
  }
  const base = trimmed.replace(/\/+$/, "")
  const ch = (options.channel ?? DEFAULT_OTA_CHANNEL).trim() || DEFAULT_OTA_CHANNEL
  return `${base}/${ch}/${options.runtimeFingerprint}/latest.pmu1.json`
}

export function resolvePmu1CasBlobUrl(feedUrl: string, sha256: string): string {
  const trimmed = feedUrl.trim()
  let base: string
  if (trimmed.endsWith(".json")) {
    const parent = trimmed.slice(0, trimmed.lastIndexOf("/"))
    const parentSeg = parent.slice(parent.lastIndexOf("/") + 1)
    if (/^[0-9a-f]{64}$/i.test(parentSeg)) {
      const chDir = parent.slice(0, parent.lastIndexOf("/"))
      base = chDir.slice(0, chDir.lastIndexOf("/"))
    } else {
      base = parent
    }
  } else {
    base = trimmed.replace(/\/+$/, "")
  }
  return `${base}/cas/${sha256.toLowerCase()}.zst`
}

export interface Pmu1FileDescriptor {
  readonly sha256: string
  readonly bytes: number
  readonly zstdSha256: string
  readonly zstdBytes: number
}

export interface Pmu1ManifestWire {
  readonly schema: string
  readonly format: string
  readonly generation: number
  readonly runtimeFingerprint: string
  readonly totalBytes: number
  readonly ed25519Signature: string
  readonly files: Readonly<Record<string, Pmu1FileDescriptor>>
}

export const OtaSupervisorErrorCode = Schema.Literals([
  "transport_failed",
  "malformed_manifest",
  "fingerprint_mismatch",
  "quarantined_generation",
  "quarantined_digest",
  "forbidden_asset_path",
  "signature_invalid",
  "incomplete_range",
  "hash_mismatch",
  "forbidden_binary_magic",
  "total_bytes_mismatch"
])
export type OtaSupervisorErrorCode = typeof OtaSupervisorErrorCode.Type

export class OtaSupervisorError extends Schema.TaggedError<OtaSupervisorError>()(
  "OtaSupervisorError",
  {
    code: OtaSupervisorErrorCode,
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export interface OtaRemoteFeedTransport {
  readonly fetchLatestManifest: () => Effect.Effect<Pmu1ManifestWire, unknown>
  readonly fetchCasZstdBlob: (sha256: string) => Effect.Effect<Uint8Array, unknown>
  readonly fetchCasZstdBlobRange?:
    | ((
        sha256: string,
        byteOffset: number
      ) => Effect.Effect<
        {
          readonly status: 200 | 206
          readonly chunk: Uint8Array
          readonly complete: boolean
        },
        unknown
      >)
    | undefined
  readonly decompressZstd: (compressed: Uint8Array) => Effect.Effect<Uint8Array, unknown>
  readonly verifySignature: (
    canonicalPayloadUtf8: Uint8Array,
    signatureBase64Url: string
  ) => Effect.Effect<boolean, never>
}

export interface OtaSupervisorEngineConfig {
  readonly embeddedGeneration: number
  readonly runtimeFingerprint: string
  readonly embeddedAssets: Readonly<Record<string, Uint8Array>>
  readonly transport: OtaRemoteFeedTransport
  readonly quarantineStrikeThreshold?: number | undefined
  readonly healthWindowMs?: number | undefined
}

export interface OtaSupervisorEngine {
  readonly observeSync: () => {
    readonly status: MobileOtaStatus
    readonly servingGeneration: number
    readonly continuationDraft: OtaPsb1ContinuationState | undefined
    readonly quarantinedDigests: ReadonlyArray<string>
  }
  readonly getStatus: Effect.Effect<MobileOtaStatus>
  readonly getServingGeneration: Effect.Effect<number>
  readonly getServingAsset: (relPath: string) => Effect.Effect<Uint8Array | undefined>
  readonly saveContinuationDraft: (state: OtaPsb1ContinuationState) => Effect.Effect<Uint8Array>
  readonly restoreContinuationDraft: Effect.Effect<OtaPsb1ContinuationState | undefined>
  readonly checkAndStage: Effect.Effect<MobileOtaStageResult, OtaSupervisorError>
  readonly bootNextLaunch: Effect.Effect<{
    readonly slot: "embedded" | "active_ota" | "staged_ota"
    readonly servingGeneration: number
  }>
  readonly markInteractive: Effect.Effect<{
    readonly promotedGeneration: number | undefined
    readonly status: MobileOtaStatus
  }>
  readonly reportWgslCompilation: (report: {
    readonly ok: boolean
    readonly shaderSha256?: string | undefined
    readonly errorMessage?: string | undefined
    readonly elapsedMs?: number | undefined
  }) => Effect.Effect<{
    readonly promoted: boolean
    readonly rolledBackToGeneration: number | undefined
    readonly quarantinedGeneration: number | undefined
    readonly status: MobileOtaStatus
  }>
  readonly expireWatchdog: Effect.Effect<{
    readonly rolledBackToGeneration: number
    readonly quarantinedGeneration: number | undefined
    readonly status: MobileOtaStatus
  }>
  readonly applyStaged: (busyState: {
    readonly voiceActive: boolean
    readonly turnActive: boolean
    readonly approvalPending: boolean
    readonly hasUnsentDraft: boolean
  }) => Effect.Effect<MobileOtaApplyResult>
}

export function formatPmu1CanonicalManifestString(manifest: Pmu1ManifestWire): string {
  const sortedPaths = Object.keys(manifest.files).sort()
  const lines = [
    "pmu1-manifest-v1",
    manifest.format,
    String(manifest.generation),
    manifest.runtimeFingerprint,
    String(manifest.totalBytes)
  ]
  for (const rel of sortedPaths) {
    const f = manifest.files[rel]!
    lines.push(`${rel}:${f.sha256}:${f.bytes}:${f.zstdSha256}:${f.zstdBytes}`)
  }
  return lines.join("\n")
}

export function selectPmu1BootSlot(options: {
  readonly embeddedGeneration: number
  readonly activeGeneration: number
  readonly stagedGeneration: number
  readonly stagedStrikes: number
  readonly quarantinedGenerations: ReadonlySet<number>
  readonly strikeThreshold: number
}): "embedded" | "active_ota" | "staged_ota" {
  if (options.embeddedGeneration < 0) return "embedded"
  if (
    options.stagedGeneration > options.embeddedGeneration &&
    options.stagedGeneration > options.activeGeneration &&
    !options.quarantinedGenerations.has(options.stagedGeneration) &&
    options.stagedStrikes >= 0 &&
    options.stagedStrikes < options.strikeThreshold
  ) {
    return "staged_ota"
  }
  if (
    options.activeGeneration > options.embeddedGeneration &&
    !options.quarantinedGenerations.has(options.activeGeneration)
  ) {
    return "active_ota"
  }
  return "embedded"
}

function slotHasShaderAssets(files: Readonly<Record<string, Uint8Array>> | undefined): boolean {
  if (!files) return false
  for (const rel of Object.keys(files)) {
    const lower = rel.toLowerCase()
    if (lower.endsWith(".wgsl") || lower.endsWith(".coaxscene")) {
      return true
    }
  }
  return false
}

function toTransportError(cause: unknown): OtaSupervisorError {
  if (cause instanceof OtaSupervisorError) return cause
  return new OtaSupervisorError({
    code: "transport_failed",
    message: cause instanceof Error ? cause.message : String(cause),
    cause
  })
}

export const makeOtaSupervisorEngine = (
  config: OtaSupervisorEngineConfig
): Effect.Effect<OtaSupervisorEngine> =>
  Effect.gen(function* () {
    const mutex = yield* Semaphore.make(1)
    const strikeThreshold = config.quarantineStrikeThreshold ?? OTA_MAX_QUARANTINE_STRIKES
    const healthWindowMs = config.healthWindowMs ?? OTA_HEALTH_WINDOW_MS

    const casStore = new Map<string, Uint8Array>()
    const partialZstdStore = new Map<string, Uint8Array>()
    const slotStore = new Map<number, Readonly<Record<string, Uint8Array>>>()

    for (const bytes of Object.values(config.embeddedAssets)) {
      casStore.set(sha256Hex(bytes), bytes)
    }

    let activeGeneration = 0
    let stagedGeneration = 0
    let stagedStrikes = 0
    let inFlightBootGeneration = 0
    let stagedBootInteractive = false
    let stagedWgslCompileOk = false
    const quarantined = new Set<number>()
    const quarantinedDigests = new Set<string>()
    let savedPsb1Envelope: Uint8Array | undefined
    let bootSlot: "embedded" | "active_ota" | "staged_ota" = "embedded"
    let servingGeneration = config.embeddedGeneration
    let lastError: string | undefined

    const snapshotLocked = (): MobileOtaStatus => ({
      schema: PMU1_WIRE_SCHEMA,
      bootSlot,
      embeddedGeneration: config.embeddedGeneration,
      activeGeneration,
      stagedGeneration,
      stagedStrikes,
      quarantinedGenerations: Array.from(quarantined).sort((a, b) => a - b),
      runtimeFingerprint: config.runtimeFingerprint,
      ...(lastError ? { lastError } : {})
    })

    const decodeSavedPsb1Locked = (): OtaPsb1ContinuationState | undefined => {
      if (savedPsb1Envelope === undefined) return undefined
      const decoded = Effect.runSyncExit(
        decodePsb1Snapshot(savedPsb1Envelope, config.runtimeFingerprint, PMU1_WIRE_SCHEMA)
      )
      if (decoded._tag !== "Success") return undefined
      const s = decoded.value
      return {
        schemaVersion: 1,
        runtimeFingerprint: s.runtimeFingerprint,
        composerDraft: s.composerDraft,
        scrollOffsetPx: s.scrollOffsetPx ?? s.scrollOffsetPt,
        scrollOffsetPt: s.scrollOffsetPt,
        isFollowingTail: s.isFollowingTail,
        activeSessionCursor: s.activeSessionCursor ?? "",
        schemaWatermark: s.schemaWatermark ?? PMU1_WIRE_SCHEMA,
        ...(s.activeSessionId !== undefined ? { activeSessionId: s.activeSessionId } : {}),
        ...(s.activeHostId !== undefined ? { activeHostId: s.activeHostId } : {})
      }
    }

    const recordStrikeLocked = (reason?: string, badDigest?: string): number | undefined => {
      if (stagedGeneration <= 0) return undefined
      stagedStrikes += 1
      lastError =
        reason ??
        `Generation ${stagedGeneration} failed 30s interactive+WGSL health gate (strike ${stagedStrikes})`
      if (stagedStrikes >= strikeThreshold) {
        const badGen = stagedGeneration
        quarantined.add(badGen)
        if (badDigest && badDigest.length > 0) {
          quarantinedDigests.add(badDigest.toLowerCase())
        }
        stagedGeneration = 0
        stagedStrikes = 0
        slotStore.delete(badGen)
        return badGen
      }
      return undefined
    }

    const rollbackFromStagedLocked = (
      reason?: string,
      badDigest?: string
    ): {
      readonly rolledBackToGeneration: number
      readonly quarantinedGeneration: number | undefined
    } => {
      inFlightBootGeneration = 0
      stagedBootInteractive = false
      stagedWgslCompileOk = false
      const quarantinedGen = recordStrikeLocked(reason, badDigest)
      if (
        activeGeneration > config.embeddedGeneration &&
        !quarantined.has(activeGeneration) &&
        slotStore.has(activeGeneration)
      ) {
        bootSlot = "active_ota"
        servingGeneration = activeGeneration
      } else {
        bootSlot = "embedded"
        servingGeneration = config.embeddedGeneration
      }
      return {
        rolledBackToGeneration: servingGeneration,
        quarantinedGeneration: quarantinedGen
      }
    }

    const activateSelectedLocked = (): {
      readonly slot: "embedded" | "active_ota" | "staged_ota"
      readonly servingGeneration: number
    } => {
      if (stagedGeneration > 0 && !slotStore.has(stagedGeneration)) {
        stagedGeneration = 0
        stagedStrikes = 0
      }
      if (activeGeneration > 0 && !slotStore.has(activeGeneration)) {
        activeGeneration = 0
      }

      const selected = selectPmu1BootSlot({
        embeddedGeneration: config.embeddedGeneration,
        activeGeneration,
        stagedGeneration,
        stagedStrikes,
        quarantinedGenerations: quarantined,
        strikeThreshold
      })

      bootSlot = selected
      if (selected === "staged_ota") {
        servingGeneration = stagedGeneration
        inFlightBootGeneration = stagedGeneration
        stagedBootInteractive = false
        stagedWgslCompileOk = !slotHasShaderAssets(slotStore.get(stagedGeneration))
      } else if (selected === "active_ota") {
        servingGeneration = activeGeneration
        inFlightBootGeneration = 0
        stagedBootInteractive = false
        stagedWgslCompileOk = false
      } else {
        servingGeneration = config.embeddedGeneration
        inFlightBootGeneration = 0
        stagedBootInteractive = false
        stagedWgslCompileOk = false
      }
      return { slot: bootSlot, servingGeneration }
    }

    const tryPromoteStagedLocked = (): number | undefined => {
      if (
        bootSlot === "staged_ota" &&
        stagedGeneration > 0 &&
        servingGeneration === stagedGeneration &&
        stagedBootInteractive &&
        stagedWgslCompileOk
      ) {
        const prevActive = activeGeneration
        activeGeneration = stagedGeneration
        const promoted = activeGeneration
        stagedGeneration = 0
        stagedStrikes = 0
        inFlightBootGeneration = 0
        stagedBootInteractive = false
        stagedWgslCompileOk = false
        bootSlot = "active_ota"
        if (prevActive > 0 && prevActive !== activeGeneration) {
          slotStore.delete(prevActive)
        }
        return promoted
      }
      return undefined
    }

    const getStatus = mutex.withPermits(1)(Effect.sync(() => snapshotLocked()))
    const getServingGeneration = mutex.withPermits(1)(Effect.sync(() => servingGeneration))

    const getServingAsset = (relPath: string) =>
      mutex.withPermits(1)(
        Effect.sync(() => {
          if (bootSlot === "embedded") {
            return config.embeddedAssets[relPath]
          }
          const slotFiles = slotStore.get(servingGeneration)
          return slotFiles?.[relPath]
        })
      )

    const saveContinuationDraft = (state: OtaPsb1ContinuationState) =>
      mutex.withPermits(1)(
        Effect.sync(() => {
          const encoded = encodePsb1Continuation({
            ...state,
            runtimeFingerprint: state.runtimeFingerprint || config.runtimeFingerprint,
            schemaWatermark: state.schemaWatermark ?? PMU1_WIRE_SCHEMA
          })
          savedPsb1Envelope = encoded
          return encoded
        })
      )

    const restoreContinuationDraft = mutex.withPermits(1)(
      Effect.sync(() => decodeSavedPsb1Locked())
    )

    const bootNextLaunch = mutex.withPermits(1)(
      Effect.sync(() => {
        if (inFlightBootGeneration > 0 && inFlightBootGeneration === stagedGeneration) {
          inFlightBootGeneration = 0
          stagedBootInteractive = false
          stagedWgslCompileOk = false
          recordStrikeLocked()
        } else {
          inFlightBootGeneration = 0
        }
        return activateSelectedLocked()
      })
    )

    const markInteractive = mutex.withPermits(1)(
      Effect.sync(() => {
        let promoted: number | undefined
        if (
          bootSlot === "staged_ota" &&
          stagedGeneration > 0 &&
          servingGeneration === stagedGeneration
        ) {
          stagedBootInteractive = true
          promoted = tryPromoteStagedLocked()
        } else {
          inFlightBootGeneration = 0
        }
        return { promotedGeneration: promoted, status: snapshotLocked() }
      })
    )

    const reportWgslCompilation = (report: {
      readonly ok: boolean
      readonly shaderSha256?: string | undefined
      readonly errorMessage?: string | undefined
      readonly elapsedMs?: number | undefined
    }) =>
      mutex.withPermits(1)(
        Effect.sync(() => {
          const elapsed = report.elapsedMs ?? 0
          if (bootSlot !== "staged_ota" || stagedGeneration <= 0) {
            return {
              promoted: false,
              rolledBackToGeneration: undefined,
              quarantinedGeneration: undefined,
              status: snapshotLocked()
            }
          }
          if (report.ok && elapsed >= 0 && elapsed <= healthWindowMs) {
            stagedWgslCompileOk = true
            const promotedGen = tryPromoteStagedLocked()
            return {
              promoted: promotedGen !== undefined,
              rolledBackToGeneration: undefined,
              quarantinedGeneration: undefined,
              status: snapshotLocked()
            }
          }
          const reason = !report.ok
            ? `WGSL GPUCompilationInfo failure on gen ${stagedGeneration}: ${report.errorMessage ?? "shader error"}`
            : `Health window exceeded (${elapsed} ms > ${healthWindowMs} ms)`
          const rb = rollbackFromStagedLocked(reason, report.shaderSha256)
          return {
            promoted: false,
            rolledBackToGeneration: rb.rolledBackToGeneration,
            quarantinedGeneration: rb.quarantinedGeneration,
            status: snapshotLocked()
          }
        })
      )

    const expireWatchdog = mutex.withPermits(1)(
      Effect.sync(() => {
        let quarantinedGen: number | undefined
        if (bootSlot === "staged_ota" && stagedGeneration > 0) {
          const rb = rollbackFromStagedLocked()
          quarantinedGen = rb.quarantinedGeneration
        }
        return {
          rolledBackToGeneration: servingGeneration,
          quarantinedGeneration: quarantinedGen,
          status: snapshotLocked()
        }
      })
    )

    const applyStaged = (busyState: {
      readonly voiceActive: boolean
      readonly turnActive: boolean
      readonly approvalPending: boolean
      readonly hasUnsentDraft: boolean
    }) =>
      mutex.withPermits(1)(
        Effect.sync((): MobileOtaApplyResult => {
          const hasProtectedPsb1 = decodeSavedPsb1Locked() !== undefined
          if (
            !canApplySafeBoundaryOta({
              ...busyState,
              psb1SnapshotPersisted: hasProtectedPsb1
            })
          ) {
            return {
              applied: false,
              activeGeneration: servingGeneration,
              deferredReason: "session_busy_or_draft_unsent",
              status: snapshotLocked()
            }
          }
          if (stagedGeneration <= config.embeddedGeneration || stagedGeneration <= activeGeneration) {
            return {
              applied: false,
              activeGeneration: servingGeneration,
              deferredReason: "no_staged_update",
              status: snapshotLocked()
            }
          }
          const next = activateSelectedLocked()
          const applied = next.slot === "staged_ota"
          return {
            applied,
            activeGeneration: next.servingGeneration,
            ...(applied ? {} : { deferredReason: "staged_slot_unavailable" }),
            status: snapshotLocked()
          }
        })
      )

    const failStage = (
      code: OtaSupervisorErrorCode,
      msg: string
    ): Effect.Effect<never, OtaSupervisorError> => {
      lastError = msg
      return Effect.fail(new OtaSupervisorError({ code, message: msg }))
    }

    const checkAndStage = mutex.withPermits(1)(
      Effect.gen(function* () {
        const manifest = yield* config.transport
          .fetchLatestManifest()
          .pipe(Effect.mapError(toTransportError))
        if (manifest.schema !== PMU1_WIRE_SCHEMA || manifest.format !== "PMU1") {
          return yield* failStage("malformed_manifest", `Malformed PMU1 schema=${manifest.schema}`)
        }
        if (!Number.isInteger(manifest.generation) || manifest.generation <= 0) {
          return yield* failStage(
            "malformed_manifest",
            `Invalid PMU1 generation=${manifest.generation}`
          )
        }
        if (
          manifest.runtimeFingerprint.length !== 64 ||
          manifest.runtimeFingerprint !== config.runtimeFingerprint
        ) {
          return yield* failStage("fingerprint_mismatch", "Mismatched runtimeFingerprint")
        }
        if (
          manifest.generation <= config.embeddedGeneration ||
          manifest.generation <= activeGeneration
        ) {
          lastError = undefined
          return {
            updated: false,
            stagedGeneration,
            downloadedBlobs: 0,
            reusedCachedBlobs: 0,
            downloadedBytes: 0,
            status: snapshotLocked()
          }
        }
        if (quarantined.has(manifest.generation)) {
          return yield* failStage(
            "quarantined_generation",
            `Quarantined generation=${manifest.generation}`
          )
        }

        if (manifest.generation === stagedGeneration && slotStore.has(stagedGeneration)) {
          lastError = undefined
          return {
            updated: false,
            stagedGeneration,
            downloadedBlobs: 0,
            reusedCachedBlobs: Object.keys(manifest.files).length,
            downloadedBytes: 0,
            status: snapshotLocked()
          }
        }

        const sortedPaths = Object.keys(manifest.files).sort()
        if (sortedPaths.length === 0 || !sortedPaths.includes("index.html")) {
          return yield* failStage("malformed_manifest", "PMU1 manifest missing index.html")
        }
        for (const rel of sortedPaths) {
          if (!isAdmittedOtaAssetPath(rel)) {
            return yield* failStage("forbidden_asset_path", `Forbidden OTA path: ${rel}`)
          }
          const sha = manifest.files[rel]!.sha256.toLowerCase()
          if (quarantinedDigests.has(sha)) {
            return yield* failStage("quarantined_digest", `Quarantined digest=${sha}`)
          }
        }

        const canonicalUtf8 = utf8Encode(formatPmu1CanonicalManifestString(manifest))
        const sigValid = yield* config.transport.verifySignature(
          canonicalUtf8,
          manifest.ed25519Signature
        )
        if (!sigValid) {
          return yield* failStage("signature_invalid", "Ed25519 signature verification failed")
        }

        const unpackedSlot: Record<string, Uint8Array> = {}
        let downloadedBlobs = 0
        let reusedCachedBlobs = 0
        let downloadedBytes = 0
        let computedTotal = 0

        for (const rel of sortedPaths) {
          const entry = manifest.files[rel]!
          const expectedSha = entry.sha256.toLowerCase()
          const cached = casStore.get(expectedSha)
          if (cached && cached.byteLength === entry.bytes && sha256Hex(cached) === expectedSha) {
            if (hasExecutableBinaryMagic(cached)) {
              return yield* failStage(
                "forbidden_binary_magic",
                `Forbidden executable binary magic in ${rel}`
              )
            }
            unpackedSlot[rel] = cached
            reusedCachedBlobs += 1
            computedTotal += cached.byteLength
            continue
          }

          let zstdBlob: Uint8Array
          if (config.transport.fetchCasZstdBlobRange !== undefined) {
            const existingPart = partialZstdStore.get(expectedSha) ?? new Uint8Array(0)
            const rangeRes = yield* config.transport
              .fetchCasZstdBlobRange(expectedSha, existingPart.byteLength)
              .pipe(Effect.mapError(toTransportError))
            let merged: Uint8Array
            if (rangeRes.status === 206 && existingPart.byteLength > 0) {
              merged = new Uint8Array(existingPart.byteLength + rangeRes.chunk.byteLength)
              merged.set(existingPart, 0)
              merged.set(rangeRes.chunk, existingPart.byteLength)
            } else {
              merged = rangeRes.chunk
            }
            if (!rangeRes.complete || merged.byteLength < entry.zstdBytes) {
              partialZstdStore.set(expectedSha, merged)
              return yield* failStage(
                "incomplete_range",
                `Incomplete Range transfer for ${rel} (${merged.byteLength}/${entry.zstdBytes})`
              )
            }
            partialZstdStore.delete(expectedSha)
            zstdBlob = merged
            downloadedBytes += rangeRes.chunk.byteLength
          } else {
            zstdBlob = yield* config.transport
              .fetchCasZstdBlob(expectedSha)
              .pipe(Effect.mapError(toTransportError))
            downloadedBytes += zstdBlob.byteLength
          }

          if (
            zstdBlob.byteLength !== entry.zstdBytes ||
            sha256Hex(zstdBlob) !== entry.zstdSha256.toLowerCase()
          ) {
            partialZstdStore.delete(expectedSha)
            return yield* failStage("hash_mismatch", `CAS zstd hash mismatch for ${rel}`)
          }

          const rawBytes = yield* config.transport
            .decompressZstd(zstdBlob)
            .pipe(Effect.mapError(toTransportError))
          if (rawBytes.byteLength !== entry.bytes || sha256Hex(rawBytes) !== expectedSha) {
            return yield* failStage(
              "hash_mismatch",
              `Decompressed asset hash mismatch for ${rel}`
            )
          }
          if (hasExecutableBinaryMagic(rawBytes)) {
            return yield* failStage(
              "forbidden_binary_magic",
              `Forbidden executable binary magic in ${rel}`
            )
          }

          casStore.set(expectedSha, rawBytes)
          unpackedSlot[rel] = rawBytes
          downloadedBlobs += 1
          computedTotal += rawBytes.byteLength
        }

        if (computedTotal !== manifest.totalBytes) {
          return yield* failStage(
            "total_bytes_mismatch",
            `Unpacked totalBytes ${computedTotal} !== ${manifest.totalBytes}`
          )
        }

        const prevStaged = stagedGeneration
        slotStore.set(manifest.generation, unpackedSlot)
        stagedGeneration = manifest.generation
        stagedStrikes = 0
        lastError = undefined
        if (prevStaged > 0 && prevStaged !== manifest.generation && prevStaged !== activeGeneration) {
          slotStore.delete(prevStaged)
        }

        return {
          updated: true,
          stagedGeneration,
          downloadedBlobs,
          reusedCachedBlobs,
          downloadedBytes,
          status: snapshotLocked()
        }
      })
    )

    return {
      observeSync: () => ({
        status: snapshotLocked(),
        servingGeneration,
        continuationDraft: decodeSavedPsb1Locked(),
        quarantinedDigests: Array.from(quarantinedDigests).sort()
      }),
      getStatus,
      getServingGeneration,
      getServingAsset,
      saveContinuationDraft,
      restoreContinuationDraft,
      checkAndStage,
      bootNextLaunch,
      markInteractive,
      reportWgslCompilation,
      expireWatchdog,
      applyStaged
    }
  })

export interface CoalesceHostPortApi {
  readonly invoke: <M extends CoalesceControlRpcMethod>(
    method: M,
    params?: MobileBridgeRpcParams | undefined
  ) => Effect.Effect<MobileBridgeRpcResult, CoalesceHostPortError>
  readonly checkGrant: (
    requestVia: ReadonlyArray<string>,
    capability: string
  ) => Effect.Effect<void, CoalesceHostPortError>
}

export class CoalesceHostPort extends Context.Service<
  CoalesceHostPort,
  CoalesceHostPortApi
>()("@openagentsinc/coalesce/CoalesceHostPort") {}
