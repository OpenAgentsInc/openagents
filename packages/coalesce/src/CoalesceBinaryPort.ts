/**
 * Zero-JSON / Zero-Base64 Binary Slot Wire Codec & `CoalesceBinaryPort` Effect v4 Service (`#15054`).
 *
 * Implements the canonical 32-byte little-endian `CoalesceShmHeader` (`"CSHM"`, `oa.coalesce.shm.v1`)
 * and zero-copy transport bindings across:
 *   - iOS `WKURLSchemeHandler`: `psionic://shm/<slotId>?gen=<u64>`
 *   - Android `WebViewAssetLoader`: `https://appassets.psionic.openagents.com/__shm/<slotId>?gen=<u64>`
 *   - Electron Desktop preload IPC: `window.OpenAgentsDesktop.coalesce.readBinarySlot(slotId, expectedGen)`
 *   - `@anomaly/tear` deterministic simulator: `CoalesceTearTestLayer`
 */
import { Context, Effect, Layer, Schema } from "effect"

export const COALESCE_SHM_SCHEMA_V1 = "oa.coalesce.shm.v1" as const
export const CSHM_MAGIC = "CSHM" as const
export const CSHM_MAGIC_BYTES = new Uint8Array([0x43, 0x53, 0x48, 0x4d])
export const CSHM_VERSION = 1 as const
export const CSHM_HEADER_BYTES = 32 as const
export const CSHM_MAX_SLOT_BYTES = 67_108_864 as const // 64 MiB
export const CSHM_U64_MAX = 0xffff_ffff_ffff_ffffn

export const CSHM_DTYPE_U8 = 0 as const
export const CSHM_DTYPE_I16 = 1 as const
export const CSHM_DTYPE_F16 = 2 as const
export const CSHM_DTYPE_F32 = 3 as const
export const CSHM_DTYPE_I32 = 4 as const
export const CSHM_DTYPE_U32 = 5 as const

export type CoalesceShmDtypeCode = 0 | 1 | 2 | 3 | 4 | 5

export const CSHM_FLAG_READONLY_MMAP = 1 as const
export const CSHM_FLAG_GPU_SHARED = 2 as const
export const CSHM_FLAG_PAYLOAD_CRC = 4 as const

export const COALESCE_IOS_SHM_SCHEME_PREFIX = "psionic://shm/" as const
export const COALESCE_ANDROID_SHM_URL_PREFIX =
  "https://appassets.psionic.openagents.com/__shm/" as const

const SLOT_ID_RE = /^[A-Za-z0-9._-]{1,64}$/
const DECIMAL_UINT_RE = /^[0-9]+$/

export interface CoalesceShmHeader {
  readonly magic: typeof CSHM_MAGIC
  readonly version: typeof CSHM_VERSION
  readonly dtype: CoalesceShmDtypeCode
  readonly flags: number
  readonly generation: bigint
  readonly byteLength: number
  readonly fnv1a32: number
  readonly dim0: number
  readonly dim1: number
}

export interface DecodedCoalesceShmFrame {
  readonly header: CoalesceShmHeader
  readonly payload: Uint8Array
}

export interface CoalesceBinarySlotSnapshot {
  readonly slotId: string
  readonly generation: bigint
  readonly dtype: CoalesceShmDtypeCode
  readonly flags: number
  readonly dim0: number
  readonly dim1: number
  readonly buffer: ArrayBuffer
}

export const CoalesceBinaryErrorCode = Schema.Literals([
  "invalid_slot_id",
  "slot_not_found",
  "stale_generation",
  "malformed_header",
  "size_exceeded",
  "transport_failed"
])
export type CoalesceBinaryErrorCode = typeof CoalesceBinaryErrorCode.Type

export class CoalesceBinaryPortError extends Schema.TaggedError<CoalesceBinaryPortError>()(
  "CoalesceBinaryPortError",
  {
    code: CoalesceBinaryErrorCode,
    slotId: Schema.String,
    status: Schema.Number,
    expectedGen: Schema.optional(Schema.BigInt),
    activeGen: Schema.optional(Schema.BigInt),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown)
  }
) {}

export function isValidCoalesceShmSlotId(slotId: string): boolean {
  if (typeof slotId !== "string") return false
  if (!SLOT_ID_RE.test(slotId)) return false
  if (slotId === "." || slotId.includes("..")) return false
  return true
}

export function dtypeByteStride(dtype: number): 0 | 1 | 2 | 4 {
  if (dtype === CSHM_DTYPE_U8) return 1
  if (dtype === CSHM_DTYPE_I16 || dtype === CSHM_DTYPE_F16) return 2
  if (dtype === CSHM_DTYPE_F32 || dtype === CSHM_DTYPE_I32 || dtype === CSHM_DTYPE_U32) return 4
  return 0
}

export function fnv1a32Step(seed: number, bytes: Uint8Array): number {
  let h = seed >>> 0
  for (let i = 0; i < bytes.byteLength; i++) {
    h = Math.imul((h ^ bytes[i]!) >>> 0, 0x01000193) >>> 0
  }
  return h >>> 0
}

export function fnv1a32(bytes: Uint8Array): number {
  return fnv1a32Step(0x811c9dc5, bytes)
}

export function encodeCoalesceShmFrame(options: {
  readonly dtype: CoalesceShmDtypeCode
  readonly flags?: number | undefined
  readonly generation: bigint
  readonly payload: Uint8Array
  readonly dim0?: number | undefined
  readonly dim1?: number | undefined
}): Uint8Array {
  const stride = dtypeByteStride(options.dtype)
  if (stride === 0) {
    throw new RangeError(`Invalid CoalesceShm dtype: ${String(options.dtype)}`)
  }
  const flags = options.flags ?? 0
  if (!Number.isInteger(flags) || flags < 0 || flags > 7) {
    throw new RangeError(`Invalid CoalesceShm flags: ${flags}`)
  }
  if (typeof options.generation !== "bigint" || options.generation < 1n || options.generation > CSHM_U64_MAX) {
    throw new RangeError(`CoalesceShm generation must be u64 >= 1 (got ${String(options.generation)})`)
  }
  const byteLength = options.payload.byteLength
  if (byteLength > CSHM_MAX_SLOT_BYTES) {
    throw new RangeError(`CoalesceShm payload exceeds ${CSHM_MAX_SLOT_BYTES} B (${byteLength} B)`)
  }
  if (byteLength % stride !== 0) {
    throw new RangeError(
      `CoalesceShm payload byteLength (${byteLength}) must be a multiple of dtype stride (${stride})`
    )
  }

  const out = new Uint8Array(CSHM_HEADER_BYTES + byteLength)
  out.set(CSHM_MAGIC_BYTES, 0)
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)
  view.setUint16(4, CSHM_VERSION, true)
  view.setUint8(6, options.dtype)
  view.setUint8(7, flags)
  view.setBigUint64(8, options.generation, true)
  view.setUint32(16, byteLength, true)

  let crc = fnv1a32(out.subarray(0, 20))
  if ((flags & CSHM_FLAG_PAYLOAD_CRC) !== 0) {
    crc = fnv1a32Step(crc, options.payload)
  }
  view.setUint32(20, crc, true)
  view.setUint32(24, (options.dim0 ?? 0) >>> 0, true)
  view.setUint32(28, (options.dim1 ?? 0) >>> 0, true)
  out.set(options.payload, CSHM_HEADER_BYTES)
  return out
}

export function decodeCoalesceShmFrame(frame: Uint8Array | ArrayBuffer): DecodedCoalesceShmFrame | null {
  const bytes = frame instanceof Uint8Array ? frame : new Uint8Array(frame)
  if (bytes.byteLength < CSHM_HEADER_BYTES) return null
  if (
    bytes[0] !== 0x43 ||
    bytes[1] !== 0x53 ||
    bytes[2] !== 0x48 ||
    bytes[3] !== 0x4d
  ) {
    return null
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const version = view.getUint16(4, true)
  if (version !== CSHM_VERSION) return null
  const dtypeRaw = view.getUint8(6)
  const stride = dtypeByteStride(dtypeRaw)
  if (stride === 0) return null
  const dtype = dtypeRaw as CoalesceShmDtypeCode
  const flags = view.getUint8(7)
  if (flags > 7) return null
  const generation = view.getBigUint64(8, true)
  if (generation === 0n) return null
  const byteLength = view.getUint32(16, true)
  if (byteLength > CSHM_MAX_SLOT_BYTES || byteLength % stride !== 0) return null
  if (bytes.byteLength !== CSHM_HEADER_BYTES + byteLength) return null

  const wantCrc = view.getUint32(20, true)
  let gotCrc = fnv1a32(bytes.subarray(0, 20))
  const payload = bytes.subarray(CSHM_HEADER_BYTES, CSHM_HEADER_BYTES + byteLength)
  if ((flags & CSHM_FLAG_PAYLOAD_CRC) !== 0) {
    gotCrc = fnv1a32Step(gotCrc, payload)
  }
  if (gotCrc !== wantCrc) return null

  return {
    header: {
      magic: CSHM_MAGIC,
      version: CSHM_VERSION,
      dtype,
      flags,
      generation,
      byteLength,
      fnv1a32: wantCrc,
      dim0: view.getUint32(24, true),
      dim1: view.getUint32(28, true)
    },
    payload
  }
}

export function formatCoalesceShmUrl(
  os: "ios" | "android",
  slotId: string,
  expectedGen: bigint = 0n,
  framed = false
): string {
  if (!isValidCoalesceShmSlotId(slotId)) {
    throw new Error(`Invalid Coalesce SHM slotId: ${slotId}`)
  }
  if (typeof expectedGen !== "bigint" || expectedGen < 0n || expectedGen > CSHM_U64_MAX) {
    throw new RangeError(`Invalid Coalesce SHM expectedGen: ${String(expectedGen)}`)
  }
  const base =
    os === "ios"
      ? `${COALESCE_IOS_SHM_SCHEME_PREFIX}${slotId}`
      : `${COALESCE_ANDROID_SHM_URL_PREFIX}${slotId}`
  const params = new URLSearchParams()
  if (expectedGen > 0n) params.set("gen", expectedGen.toString(10))
  if (framed) params.set("framed", "1")
  const qs = params.toString()
  return qs.length > 0 ? `${base}?${qs}` : base
}

export function viewSlotAsFloat32Array(snapshot: CoalesceBinarySlotSnapshot): Float32Array {
  if (snapshot.dtype !== CSHM_DTYPE_F32) {
    throw new TypeError(`Expected f32 slot (dtype=3), received dtype=${snapshot.dtype}`)
  }
  if (snapshot.buffer.byteLength % 4 !== 0) {
    throw new RangeError(`Unaligned f32 slot buffer (${snapshot.buffer.byteLength} B)`)
  }
  return new Float32Array(snapshot.buffer)
}

export interface CoalesceWriteSlotOptions {
  readonly slotId: string
  readonly dtype: CoalesceShmDtypeCode
  readonly payload: Uint8Array | Float32Array
  readonly flags?: number | undefined
  readonly dim0?: number | undefined
  readonly dim1?: number | undefined
  readonly generation?: bigint | undefined
}

export interface CoalesceWriteSlotPositionalMeta {
  readonly dtype?: CoalesceShmDtypeCode | undefined
  readonly flags?: number | undefined
  readonly dim0?: number | undefined
  readonly dim1?: number | undefined
  readonly generation?: bigint | number | undefined
}

export function parseExpectedGenStrict(
  expectedGen?: bigint | number | undefined
): { readonly ok: true; readonly value: bigint } | { readonly ok: false } {
  if (expectedGen === undefined) return { ok: true, value: 0n }
  if (typeof expectedGen === "bigint") {
    return expectedGen >= 0n && expectedGen <= CSHM_U64_MAX
      ? { ok: true, value: expectedGen }
      : { ok: false }
  }
  if (typeof expectedGen === "number") {
    return Number.isInteger(expectedGen) && expectedGen >= 0 && Number.isSafeInteger(expectedGen)
      ? { ok: true, value: BigInt(expectedGen) }
      : { ok: false }
  }
  return { ok: false }
}

export function parseExplicitWriteGenStrict(
  generation?: bigint | number | undefined
): { readonly ok: true; readonly value: bigint | undefined } | { readonly ok: false } {
  if (generation === undefined) return { ok: true, value: undefined }
  if (typeof generation === "bigint") {
    return generation >= 1n && generation <= CSHM_U64_MAX
      ? { ok: true, value: generation }
      : { ok: false }
  }
  if (typeof generation === "number") {
    return Number.isInteger(generation) && generation >= 1 && Number.isSafeInteger(generation)
      ? { ok: true, value: BigInt(generation) }
      : { ok: false }
  }
  return { ok: false }
}

export function normalizeExpectedGen(
  expectedGen?: bigint | number | undefined
): bigint | undefined {
  if (expectedGen === undefined) return undefined
  const parsed = parseExpectedGenStrict(expectedGen)
  return parsed.ok ? parsed.value : undefined
}

function parseWireActiveGeneration(raw: unknown): bigint | null {
  if (typeof raw === "bigint") {
    return raw >= 1n && raw <= CSHM_U64_MAX ? raw : null
  }
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw >= 1 && Number.isSafeInteger(raw) ? BigInt(raw) : null
  }
  if (typeof raw === "string" && DECIMAL_UINT_RE.test(raw)) {
    const parsed = BigInt(raw)
    return parsed >= 1n && parsed <= CSHM_U64_MAX ? parsed : null
  }
  return null
}

function parseWireUint32(raw: string | number | null | undefined, fallback: number): number | null {
  if (raw === undefined || raw === null) return fallback
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw >= 0 && raw <= 0xffff_ffff ? raw : null
  }
  if (typeof raw === "string") {
    if (!DECIMAL_UINT_RE.test(raw)) return null
    const parsed = Number(raw)
    return Number.isInteger(parsed) && parsed >= 0 && parsed <= 0xffff_ffff ? parsed : null
  }
  return null
}

export interface NormalizedCoalesceWriteArgs {
  readonly slotId: string
  readonly dtype: CoalesceShmDtypeCode
  readonly payload: Uint8Array | Float32Array
  readonly flags?: number | undefined
  readonly dim0?: number | undefined
  readonly dim1?: number | undefined
  readonly rawGeneration?: bigint | number | undefined
}

export function normalizeCoalesceWriteSlotArgs(
  slotIdOrOptions: string | CoalesceWriteSlotOptions,
  payloadArg?: Uint8Array | Float32Array | ArrayBuffer | undefined,
  metaArg?: CoalesceWriteSlotPositionalMeta | undefined
): NormalizedCoalesceWriteArgs {
  if (typeof slotIdOrOptions === "object" && slotIdOrOptions !== null) {
    return {
      slotId: slotIdOrOptions.slotId,
      dtype: slotIdOrOptions.dtype,
      payload: slotIdOrOptions.payload,
      ...(slotIdOrOptions.flags !== undefined ? { flags: slotIdOrOptions.flags } : {}),
      ...(slotIdOrOptions.dim0 !== undefined ? { dim0: slotIdOrOptions.dim0 } : {}),
      ...(slotIdOrOptions.dim1 !== undefined ? { dim1: slotIdOrOptions.dim1 } : {}),
      ...(slotIdOrOptions.generation !== undefined
        ? { rawGeneration: slotIdOrOptions.generation }
        : {})
    }
  }
  const payload: Uint8Array | Float32Array =
    payloadArg instanceof Float32Array || payloadArg instanceof Uint8Array
      ? payloadArg
      : payloadArg instanceof ArrayBuffer
        ? new Uint8Array(payloadArg)
        : new Uint8Array(0)
  const inferredDtype: CoalesceShmDtypeCode =
    metaArg?.dtype !== undefined
      ? metaArg.dtype
      : payload instanceof Float32Array
        ? CSHM_DTYPE_F32
        : CSHM_DTYPE_U8
  return {
    slotId: String(slotIdOrOptions ?? ""),
    dtype: inferredDtype,
    payload,
    ...(metaArg?.flags !== undefined ? { flags: metaArg.flags } : {}),
    ...(metaArg?.dim0 !== undefined ? { dim0: metaArg.dim0 } : {}),
    ...(metaArg?.dim1 !== undefined ? { dim1: metaArg.dim1 } : {}),
    ...(metaArg?.generation !== undefined ? { rawGeneration: metaArg.generation } : {})
  }
}

export interface CoalesceBinaryPortApi {
  readonly readSlot: (
    slotId: string,
    expectedGen?: bigint | number | undefined
  ) => Effect.Effect<CoalesceBinarySlotSnapshot, CoalesceBinaryPortError>
  readonly writeSlot: {
    (options: CoalesceWriteSlotOptions): Effect.Effect<
      CoalesceBinarySlotSnapshot,
      CoalesceBinaryPortError
    >
    (
      slotId: string,
      payload: Uint8Array | Float32Array | ArrayBuffer,
      options?: CoalesceWriteSlotPositionalMeta | undefined
    ): Effect.Effect<CoalesceBinarySlotSnapshot, CoalesceBinaryPortError>
  }
}

export class CoalesceBinaryPort extends Context.Service<
  CoalesceBinaryPort,
  CoalesceBinaryPortApi
>()("@openagentsinc/coalesce/CoalesceBinaryPort") {}

interface DesktopCoalesceGlobal {
  readonly coalesce?: {
    readonly readBinarySlot: (
      slotId: string,
      expectedGen?: bigint | number | string | undefined
    ) => Promise<{
      readonly ok?: boolean
      readonly status?: number
      readonly generation?: bigint | string | number
      readonly activeGen?: bigint | string | number
      readonly dtype?: number
      readonly flags?: number
      readonly dim0?: number
      readonly dim1?: number
      readonly buffer?: ArrayBuffer | Uint8Array
      readonly error?: string
    }>
    readonly writeBinarySlot?: (params: {
      readonly slotId: string
      readonly dtype: number
      readonly flags?: number
      readonly dim0?: number
      readonly dim1?: number
      readonly generation?: string
      readonly payload: Uint8Array
    }) => Promise<{
      readonly ok: boolean
      readonly status?: number
      readonly generation?: string
      readonly error?: string
    }>
  }
}

export function makeFetchCoalesceBinaryPortLayer(options: {
  readonly os: "ios" | "android"
  readonly fetchImpl?: typeof fetch | undefined
}): Layer.Layer<CoalesceBinaryPort> {
  const doFetch = options.fetchImpl ?? globalThis.fetch
  return Layer.succeed(
    CoalesceBinaryPort,
    CoalesceBinaryPort.of({
      readSlot: Effect.fn("CoalesceBinaryPort.readSlot")(function* (
        slotId: string,
        expectedGen?: bigint | number | undefined
      ) {
        if (!isValidCoalesceShmSlotId(slotId)) {
          return yield* new CoalesceBinaryPortError({
            code: "invalid_slot_id",
            slotId: String(slotId ?? ""),
            status: 400,
            message: `Invalid Coalesce SHM slotId: ${String(slotId)}`
          })
        }
        const parsedExpected = parseExpectedGenStrict(expectedGen)
        if (!parsedExpected.ok) {
          return yield* new CoalesceBinaryPortError({
            code: "malformed_header",
            slotId,
            status: 400,
            message: `Invalid expectedGen for ${slotId}: ${String(expectedGen)}`
          })
        }
        const reqGen = parsedExpected.value
        const url = formatCoalesceShmUrl(options.os, slotId, reqGen, false)
        const response = yield* Effect.tryPromise({
          try: () => doFetch(url, { method: "GET", cache: "no-store" }),
          catch: (cause) =>
            new CoalesceBinaryPortError({
              code: "transport_failed",
              slotId,
              status: 0,
              message: `SHM fetch failed for ${slotId}`,
              cause
            })
        })
        if (response.status === 409) {
          const hdrGenRaw = response.headers.get("X-Coalesce-Shm-Gen")
          const activeGen = parseWireActiveGeneration(hdrGenRaw) ?? undefined
          return yield* new CoalesceBinaryPortError({
            code: "stale_generation",
            slotId,
            status: 409,
            expectedGen: reqGen,
            ...(activeGen !== undefined ? { activeGen } : {}),
            message: `Stale generation ${reqGen} for slot ${slotId}`
          })
        }
        if (response.status === 404) {
          return yield* new CoalesceBinaryPortError({
            code: "slot_not_found",
            slotId,
            status: 404,
            message: `Binary slot not found: ${slotId}`
          })
        }
        if (!response.ok) {
          return yield* new CoalesceBinaryPortError({
            code: response.status === 400 || response.status === 403 ? "invalid_slot_id" : "transport_failed",
            slotId,
            status: response.status,
            message: `SHM read returned HTTP ${response.status} for ${slotId}`
          })
        }

        const genHeaderRaw = response.headers.get("X-Coalesce-Shm-Gen")
        const generation = parseWireActiveGeneration(genHeaderRaw)
        if (generation === null) {
          return yield* new CoalesceBinaryPortError({
            code: "malformed_header",
            slotId,
            status: 500,
            message: `Invalid X-Coalesce-Shm-Gen header for ${slotId}: ${String(genHeaderRaw)}`
          })
        }
        const dtypeRaw = response.headers.get("X-Coalesce-Shm-Dtype")
        const dtypeNum = dtypeRaw !== null && DECIMAL_UINT_RE.test(dtypeRaw) ? Number(dtypeRaw) : -1
        const stride = dtypeByteStride(dtypeNum)
        if (stride === 0) {
          return yield* new CoalesceBinaryPortError({
            code: "malformed_header",
            slotId,
            status: 500,
            message: `Invalid X-Coalesce-Shm-Dtype header for ${slotId}: ${String(dtypeRaw)}`
          })
        }
        const flagsNum = parseWireUint32(response.headers.get("X-Coalesce-Shm-Flags"), 0)
        if (flagsNum === null || flagsNum > 7) {
          return yield* new CoalesceBinaryPortError({
            code: "malformed_header",
            slotId,
            status: 500,
            message: `Invalid X-Coalesce-Shm-Flags header for ${slotId}`
          })
        }
        const dim0 = parseWireUint32(response.headers.get("X-Coalesce-Shm-Dim0"), 0)
        const dim1 = parseWireUint32(response.headers.get("X-Coalesce-Shm-Dim1"), 0)
        if (dim0 === null || dim1 === null) {
          return yield* new CoalesceBinaryPortError({
            code: "malformed_header",
            slotId,
            status: 500,
            message: `Invalid X-Coalesce-Shm-Dim0/Dim1 header for ${slotId}`
          })
        }

        const buffer = yield* Effect.tryPromise({
          try: () => response.arrayBuffer(),
          catch: (cause) =>
            new CoalesceBinaryPortError({
              code: "transport_failed",
              slotId,
              status: 500,
              message: `Failed reading SHM ArrayBuffer for ${slotId}`,
              cause
            })
        })
        if (buffer.byteLength > CSHM_MAX_SLOT_BYTES) {
          return yield* new CoalesceBinaryPortError({
            code: "size_exceeded",
            slotId,
            status: 413,
            message: `SHM payload ${buffer.byteLength} B exceeds ${CSHM_MAX_SLOT_BYTES} B for ${slotId}`
          })
        }
        if (buffer.byteLength % stride !== 0) {
          return yield* new CoalesceBinaryPortError({
            code: "malformed_header",
            slotId,
            status: 500,
            message: `Unaligned SHM payload (${buffer.byteLength} B) for dtype=${dtypeNum} stride=${stride}`
          })
        }

        return {
          slotId,
          generation,
          dtype: dtypeNum as CoalesceShmDtypeCode,
          flags: flagsNum,
          dim0,
          dim1,
          buffer
        }
      }),
      writeSlot: Effect.fn("CoalesceBinaryPort.writeSlot")(function* (
        slotIdOrOpts: string | CoalesceWriteSlotOptions,
        payloadArg?: Uint8Array | Float32Array | ArrayBuffer | undefined,
        metaArg?: CoalesceWriteSlotPositionalMeta | undefined
      ) {
        const writeOpts = normalizeCoalesceWriteSlotArgs(slotIdOrOpts, payloadArg, metaArg)
        return yield* new CoalesceBinaryPortError({
          code: "transport_failed",
          slotId: writeOpts.slotId,
          status: 405,
          message: "Mobile WebView SHM slots are populated natively; use native bridge or CoalesceTearTestLayer."
        })
      })
    })
  )
}

export function makeDesktopPreloadCoalesceBinaryPortLayer(
  desktopGlobal?: DesktopCoalesceGlobal | undefined
): Layer.Layer<CoalesceBinaryPort> {
  return Layer.succeed(
    CoalesceBinaryPort,
    CoalesceBinaryPort.of({
      readSlot: Effect.fn("CoalesceBinaryPort.desktopReadSlot")(function* (
        slotId: string,
        expectedGen?: bigint | number | undefined
      ) {
        if (!isValidCoalesceShmSlotId(slotId)) {
          return yield* new CoalesceBinaryPortError({
            code: "invalid_slot_id",
            slotId: String(slotId ?? ""),
            status: 400,
            message: `Invalid Coalesce SHM slotId: ${String(slotId)}`
          })
        }
        const parsedExpected = parseExpectedGenStrict(expectedGen)
        if (!parsedExpected.ok) {
          return yield* new CoalesceBinaryPortError({
            code: "malformed_header",
            slotId,
            status: 400,
            message: `Invalid expectedGen for ${slotId}: ${String(expectedGen)}`
          })
        }
        const normExpectedGen = parsedExpected.value
        const bridge =
          desktopGlobal ??
          (typeof window !== "undefined"
            ? ((window as unknown as { OpenAgentsDesktop?: DesktopCoalesceGlobal }).OpenAgentsDesktop ?? undefined)
            : undefined)
        const reader = bridge?.coalesce?.readBinarySlot
        if (!reader) {
          return yield* new CoalesceBinaryPortError({
            code: "transport_failed",
            slotId,
            status: 503,
            message: "OpenAgentsDesktop.coalesce.readBinarySlot is unavailable."
          })
        }
        const res = yield* Effect.tryPromise({
          try: () => reader(slotId, normExpectedGen),
          catch: (cause) => {
            const errObj =
              typeof cause === "object" && cause !== null
                ? (cause as {
                    readonly status?: unknown
                    readonly activeGen?: unknown
                    readonly message?: unknown
                  })
                : undefined
            const errStatus = typeof errObj?.status === "number" ? errObj.status : 500
            const activeGen = parseWireActiveGeneration(errObj?.activeGen) ?? undefined
            return new CoalesceBinaryPortError({
              code:
                errStatus === 409
                  ? "stale_generation"
                  : errStatus === 404
                    ? "slot_not_found"
                    : errStatus === 400
                      ? "malformed_header"
                      : "transport_failed",
              slotId,
              status: errStatus,
              ...(normExpectedGen > 0n ? { expectedGen: normExpectedGen } : {}),
              ...(activeGen !== undefined ? { activeGen } : {}),
              message:
                typeof errObj?.message === "string"
                  ? errObj.message
                  : `Desktop SHM IPC failed for ${slotId}`,
              cause
            })
          }
        })
        if (res.status === 409) {
          const activeGen =
            parseWireActiveGeneration(res.activeGen ?? res.generation) ?? undefined
          return yield* new CoalesceBinaryPortError({
            code: "stale_generation",
            slotId,
            status: 409,
            ...(normExpectedGen > 0n ? { expectedGen: normExpectedGen } : {}),
            ...(activeGen !== undefined ? { activeGen } : {}),
            message: res.error ?? `Stale generation for ${slotId}`
          })
        }
        if (res.ok === false || !res.buffer) {
          const status = res.status ?? 404
          return yield* new CoalesceBinaryPortError({
            code: status === 404 ? "slot_not_found" : status === 400 ? "malformed_header" : "transport_failed",
            slotId,
            status,
            message: res.error ?? `Desktop SHM slot ${slotId} unavailable`
          })
        }
        const generation = parseWireActiveGeneration(res.generation)
        if (generation === null) {
          return yield* new CoalesceBinaryPortError({
            code: "malformed_header",
            slotId,
            status: 500,
            message: `Invalid Desktop SHM generation for ${slotId}: ${String(res.generation)}`
          })
        }
        const dtypeNum = typeof res.dtype === "number" && Number.isInteger(res.dtype) ? res.dtype : -1
        const stride = dtypeByteStride(dtypeNum)
        if (stride === 0) {
          return yield* new CoalesceBinaryPortError({
            code: "malformed_header",
            slotId,
            status: 500,
            message: `Invalid Desktop SHM dtype for ${slotId}: ${String(res.dtype)}`
          })
        }
        const flagsNum = res.flags ?? 0
        if (typeof flagsNum !== "number" || !Number.isInteger(flagsNum) || flagsNum < 0 || flagsNum > 7) {
          return yield* new CoalesceBinaryPortError({
            code: "malformed_header",
            slotId,
            status: 500,
            message: `Invalid Desktop SHM flags for ${slotId}: ${String(res.flags)}`
          })
        }
        const dim0 = parseWireUint32(res.dim0, 0)
        const dim1 = parseWireUint32(res.dim1, 0)
        if (dim0 === null || dim1 === null) {
          return yield* new CoalesceBinaryPortError({
            code: "malformed_header",
            slotId,
            status: 500,
            message: `Invalid Desktop SHM dim0/dim1 for ${slotId}`
          })
        }
        const bufByteLen =
          typeof (res.buffer as { readonly byteLength?: unknown }).byteLength === "number"
            ? (res.buffer as { readonly byteLength: number }).byteLength
            : -1
        if (bufByteLen < 0) {
          return yield* new CoalesceBinaryPortError({
            code: "malformed_header",
            slotId,
            status: 500,
            message: `Invalid Desktop SHM buffer payload for ${slotId}`
          })
        }
        if (bufByteLen > CSHM_MAX_SLOT_BYTES) {
          return yield* new CoalesceBinaryPortError({
            code: "size_exceeded",
            slotId,
            status: 413,
            message: `Desktop SHM buffer (${bufByteLen} B) exceeds ${CSHM_MAX_SLOT_BYTES} B`
          })
        }
        if (bufByteLen % stride !== 0) {
          return yield* new CoalesceBinaryPortError({
            code: "malformed_header",
            slotId,
            status: 500,
            message: `Unaligned Desktop SHM buffer (${bufByteLen} B) for dtype=${dtypeNum} stride=${stride}`
          })
        }
        const rawBuf =
          res.buffer instanceof ArrayBuffer
            ? res.buffer
            : res.buffer instanceof Uint8Array
              ? res.buffer.buffer.slice(
                  res.buffer.byteOffset,
                  res.buffer.byteOffset + res.buffer.byteLength
                )
              : null
        if (!rawBuf) {
          return yield* new CoalesceBinaryPortError({
            code: "malformed_header",
            slotId,
            status: 500,
            message: `Unsupported Desktop SHM buffer container for ${slotId}`
          })
        }
        return {
          slotId,
          generation,
          dtype: dtypeNum as CoalesceShmDtypeCode,
          flags: flagsNum,
          dim0,
          dim1,
          buffer: rawBuf as ArrayBuffer
        }
      }),
      writeSlot: Effect.fn("CoalesceBinaryPort.desktopWriteSlot")(function* (
        slotIdOrOpts: string | CoalesceWriteSlotOptions,
        payloadArg?: Uint8Array | Float32Array | ArrayBuffer | undefined,
        metaArg?: CoalesceWriteSlotPositionalMeta | undefined
      ) {
        const writeOpts = normalizeCoalesceWriteSlotArgs(slotIdOrOpts, payloadArg, metaArg)
        if (!isValidCoalesceShmSlotId(writeOpts.slotId)) {
          return yield* new CoalesceBinaryPortError({
            code: "invalid_slot_id",
            slotId: writeOpts.slotId,
            status: 400,
            message: `Invalid Coalesce SHM slotId: ${writeOpts.slotId}`
          })
        }
        const stride = dtypeByteStride(writeOpts.dtype)
        if (stride === 0) {
          return yield* new CoalesceBinaryPortError({
            code: "malformed_header",
            slotId: writeOpts.slotId,
            status: 400,
            message: `Invalid CSHM dtype: ${String(writeOpts.dtype)}`
          })
        }
        const rawFlags = writeOpts.flags ?? 0
        if (typeof rawFlags !== "number" || !Number.isInteger(rawFlags) || rawFlags < 0 || rawFlags > 7) {
          return yield* new CoalesceBinaryPortError({
            code: "malformed_header",
            slotId: writeOpts.slotId,
            status: 400,
            message: `Invalid CSHM flags: ${String(rawFlags)}`
          })
        }
        const explicitGen = parseExplicitWriteGenStrict(writeOpts.rawGeneration)
        if (!explicitGen.ok) {
          return yield* new CoalesceBinaryPortError({
            code: "malformed_header",
            slotId: writeOpts.slotId,
            status: 400,
            message: `Invalid CSHM generation: ${String(writeOpts.rawGeneration)}`
          })
        }
        const bytes =
          writeOpts.payload instanceof Uint8Array
            ? writeOpts.payload
            : new Uint8Array(
                writeOpts.payload.buffer,
                writeOpts.payload.byteOffset,
                writeOpts.payload.byteLength
              )
        if (bytes.byteLength > CSHM_MAX_SLOT_BYTES) {
          return yield* new CoalesceBinaryPortError({
            code: "size_exceeded",
            slotId: writeOpts.slotId,
            status: 413,
            message: `Payload (${bytes.byteLength} B) exceeds ${CSHM_MAX_SLOT_BYTES} B`
          })
        }
        if (bytes.byteLength % stride !== 0) {
          return yield* new CoalesceBinaryPortError({
            code: "malformed_header",
            slotId: writeOpts.slotId,
            status: 400,
            message: `Payload (${bytes.byteLength} B) unaligned for stride ${stride}`
          })
        }
        const bridge =
          desktopGlobal ??
          (typeof window !== "undefined"
            ? ((window as unknown as { OpenAgentsDesktop?: DesktopCoalesceGlobal }).OpenAgentsDesktop ?? undefined)
            : undefined)
        const writer = bridge?.coalesce?.writeBinarySlot
        if (!writer) {
          return yield* new CoalesceBinaryPortError({
            code: "transport_failed",
            slotId: writeOpts.slotId,
            status: 503,
            message: "OpenAgentsDesktop.coalesce.writeBinarySlot is unavailable."
          })
        }
        const res = yield* Effect.tryPromise({
          try: () =>
            writer({
              slotId: writeOpts.slotId,
              dtype: writeOpts.dtype,
              flags: rawFlags,
              ...(writeOpts.dim0 !== undefined ? { dim0: writeOpts.dim0 } : {}),
              ...(writeOpts.dim1 !== undefined ? { dim1: writeOpts.dim1 } : {}),
              ...(explicitGen.value !== undefined ? { generation: explicitGen.value.toString(10) } : {}),
              payload: bytes
            }),
          catch: (cause) =>
            new CoalesceBinaryPortError({
              code: "transport_failed",
              slotId: writeOpts.slotId,
              status: 500,
              message: `Desktop SHM write failed for ${writeOpts.slotId}`,
              cause
            })
        })
        if (!res.ok) {
          return yield* new CoalesceBinaryPortError({
            code: res.status === 413 ? "size_exceeded" : res.status === 400 ? "malformed_header" : "transport_failed",
            slotId: writeOpts.slotId,
            status: res.status ?? 400,
            message: res.error ?? "Desktop SHM write rejected"
          })
        }
        const generation = parseWireActiveGeneration(res.generation)
        if (generation === null) {
          return yield* new CoalesceBinaryPortError({
            code: "malformed_header",
            slotId: writeOpts.slotId,
            status: 500,
            message: `Desktop SHM write returned invalid generation: ${String(res.generation)}`
          })
        }
        const copied = new Uint8Array(bytes.byteLength)
        copied.set(bytes)
        return {
          slotId: writeOpts.slotId,
          generation,
          dtype: writeOpts.dtype,
          flags: rawFlags,
          dim0: writeOpts.dim0 ?? 0,
          dim1: writeOpts.dim1 ?? 0,
          buffer: copied.buffer
        }
      })
    })
  )
}
