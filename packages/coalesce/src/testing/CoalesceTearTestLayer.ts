/**
 * Deterministic `@anomaly/tear` Host, Binary Slot Ring, OTA & GPU Surface Simulator
 * (`CoalesceTearTestLayer`, `#15054`).
 */
import type {
  MobileBridgeRpcParams,
  MobileBridgeRpcResult
} from "@openagentsinc/shared/mobile-bridge.ts"
import { PSIONIC_MOBILE_BRIDGE_SCHEMA_V1, PSIONIC_MOBILE_PMU1_SCHEMA_V1 } from "@openagentsinc/shared/mobile-bridge.ts"
import { Effect, Layer } from "effect"
import {
  CSHM_FLAG_PAYLOAD_CRC,
  CSHM_MAX_SLOT_BYTES,
  CSHM_U64_MAX,
  CoalesceBinaryPort,
  CoalesceBinaryPortError,
  type CoalesceBinarySlotSnapshot,
  type CoalesceShmDtypeCode,
  type CoalesceWriteSlotOptions,
  type CoalesceWriteSlotPositionalMeta,
  decodeCoalesceShmFrame,
  dtypeByteStride,
  encodeCoalesceShmFrame,
  isValidCoalesceShmSlotId,
  normalizeCoalesceWriteSlotArgs,
  parseExpectedGenStrict,
  parseExplicitWriteGenStrict
} from "../CoalesceBinaryPort.js"
import {
  type CoalesceCapabilityGrant,
  type CoalesceControlRpcMethod,
  CoalesceHostPort,
  CoalesceHostPortError,
  isAdmittedCoalesceRpcMethod,
  requireCapabilityGrant
} from "../CoalesceHostPort.js"
import {
  type CoalesceGpuSurfaceReceipt,
  type CoalesceGpuSurfaceRequest,
  CoalesceSurfacePort,
  CoalesceSurfacePortLive
} from "../CoalesceSurfacePort.js"

export interface CoalesceTearSlotRecord {
  readonly slotId: string
  readonly generation: bigint
  readonly framedBytes: Uint8Array
}

export interface CoalesceTearSimulatorOptions {
  readonly maxSlots?: number | undefined
  readonly grants?: ReadonlyArray<CoalesceCapabilityGrant> | undefined
  readonly gpuBackend?: "metal" | "vulkan" | "none" | undefined
  /**
   * Harness-only fault injection hook (used strictly inside `*.tear.ts` `--plant-bug`,
   * never enabled in production).
   */
  readonly skipStaleGenerationFenceForBugTest?: boolean | undefined
}

export interface CoalesceTearSimulator {
  readonly layer: Layer.Layer<CoalesceBinaryPort | CoalesceHostPort | CoalesceSurfacePort>
  readonly inspectSlots: () => ReadonlyArray<{
    readonly slotId: string
    readonly generation: bigint
    readonly dtype: CoalesceShmDtypeCode
    readonly byteLength: number
  }>
  readonly inspectSurfaces: () => ReadonlyMap<string, CoalesceGpuSurfaceRequest & CoalesceGpuSurfaceReceipt>
  readonly readSlotWithRetry: (
    slotId: string,
    initialExpectedGen?: bigint | undefined,
    maxRetries?: number | undefined
  ) => Effect.Effect<CoalesceBinarySlotSnapshot, CoalesceBinaryPortError>
}

export function createCoalesceTearSimulator(
  options: CoalesceTearSimulatorOptions = {}
): CoalesceTearSimulator {
  const maxSlots = Math.max(1, options.maxSlots ?? 16)
  const grants = options.grants ?? []
  const gpuBackend = options.gpuBackend ?? "metal"
  const skipFence = options.skipStaleGenerationFenceForBugTest === true

  const slots = new Map<string, CoalesceTearSlotRecord>()
  const slotLruOrder: Array<string> = []
  let evictedHighWaterGen = 0n
  const surfaces = new Map<string, CoalesceGpuSurfaceRequest & CoalesceGpuSurfaceReceipt>()
  let pingSeq = 0

  const writeNativeSlot = (
    slotIdOrOpts: string | CoalesceWriteSlotOptions,
    payloadArg?: Uint8Array | Float32Array | ArrayBuffer | undefined,
    metaArg?: CoalesceWriteSlotPositionalMeta | undefined
  ): Effect.Effect<CoalesceBinarySlotSnapshot, CoalesceBinaryPortError> =>
    Effect.gen(function* () {
      const writeOpts = normalizeCoalesceWriteSlotArgs(slotIdOrOpts, payloadArg, metaArg)
      const { slotId, dtype } = writeOpts
      if (!isValidCoalesceShmSlotId(slotId)) {
        return yield* new CoalesceBinaryPortError({
          code: "invalid_slot_id",
          slotId: String(slotId ?? ""),
          status: 400,
          message: `Invalid slotId: ${String(slotId)}`
        })
      }
      const stride = dtypeByteStride(dtype)
      if (stride === 0) {
        return yield* new CoalesceBinaryPortError({
          code: "malformed_header",
          slotId,
          status: 400,
          message: `Unsupported dtype: ${String(dtype)}`
        })
      }
      const rawFlags = writeOpts.flags ?? 0
      if (typeof rawFlags !== "number" || !Number.isInteger(rawFlags) || rawFlags < 0 || rawFlags > 7) {
        return yield* new CoalesceBinaryPortError({
          code: "malformed_header",
          slotId,
          status: 400,
          message: `Invalid CSHM flags: ${String(rawFlags)}`
        })
      }
      const explicitGen = parseExplicitWriteGenStrict(writeOpts.rawGeneration)
      if (!explicitGen.ok) {
        return yield* new CoalesceBinaryPortError({
          code: "malformed_header",
          slotId,
          status: 400,
          message: `Invalid CSHM generation: ${String(writeOpts.rawGeneration)}`
        })
      }
      const rawBytes =
        writeOpts.payload instanceof Uint8Array
          ? writeOpts.payload
          : new Uint8Array(
              writeOpts.payload.buffer,
              writeOpts.payload.byteOffset,
              writeOpts.payload.byteLength
            )
      if (rawBytes.byteLength > CSHM_MAX_SLOT_BYTES) {
        return yield* new CoalesceBinaryPortError({
          code: "size_exceeded",
          slotId,
          status: 413,
          message: `Payload ${rawBytes.byteLength} B exceeds ${CSHM_MAX_SLOT_BYTES} B`
        })
      }
      if (rawBytes.byteLength % stride !== 0) {
        return yield* new CoalesceBinaryPortError({
          code: "malformed_header",
          slotId,
          status: 400,
          message: `Payload ${rawBytes.byteLength} B unaligned for stride ${stride}`
        })
      }

      // Yield inside Effect before atomic slot publication so Tear's PCT scheduler interleaves concurrent readers/writers.
      yield* Effect.yieldNow

      const prevSlotGen = slots.get(slotId)?.generation ?? 0n
      const floorGen = prevSlotGen > evictedHighWaterGen ? prevSlotGen : evictedHighWaterGen
      const nextGen =
        explicitGen.value !== undefined && explicitGen.value > floorGen
          ? explicitGen.value
          : floorGen + 1n
      if (nextGen < 1n || nextGen > CSHM_U64_MAX) {
        return yield* new CoalesceBinaryPortError({
          code: "malformed_header",
          slotId,
          status: 400,
          message: `CSHM u64 generation overflow for ${slotId}`
        })
      }

      const flags = rawFlags | CSHM_FLAG_PAYLOAD_CRC
      const framedBytes = encodeCoalesceShmFrame({
        dtype,
        flags,
        generation: nextGen,
        payload: rawBytes,
        dim0: writeOpts.dim0 ?? Math.floor(rawBytes.byteLength / stride),
        dim1: writeOpts.dim1 ?? 1
      })

      if (slots.has(slotId)) {
        const idx = slotLruOrder.indexOf(slotId)
        if (idx >= 0) slotLruOrder.splice(idx, 1)
        slotLruOrder.push(slotId)
      } else {
        while (slotLruOrder.length >= maxSlots) {
          const evicted = slotLruOrder.shift()
          if (evicted !== undefined) {
            const evictedEntry = slots.get(evicted)
            if (evictedEntry && evictedEntry.generation > evictedHighWaterGen) {
              evictedHighWaterGen = evictedEntry.generation
            }
            slots.delete(evicted)
          }
        }
        slotLruOrder.push(slotId)
      }
      slots.set(slotId, { slotId, generation: nextGen, framedBytes })

      const outPayload = new Uint8Array(rawBytes.byteLength)
      outPayload.set(rawBytes)
      return {
        slotId,
        generation: nextGen,
        dtype,
        flags,
        dim0: writeOpts.dim0 ?? Math.floor(rawBytes.byteLength / stride),
        dim1: writeOpts.dim1 ?? 1,
        buffer: outPayload.buffer
      }
    })

  const readNativeSlot = (
    slotId: string,
    expectedGen?: bigint | number | undefined
  ): Effect.Effect<CoalesceBinarySlotSnapshot, CoalesceBinaryPortError> =>
    Effect.gen(function* () {
      if (!isValidCoalesceShmSlotId(slotId)) {
        return yield* new CoalesceBinaryPortError({
          code: "invalid_slot_id",
          slotId: String(slotId ?? ""),
          status: 400,
          message: `Invalid slotId: ${String(slotId)}`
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
      yield* Effect.yieldNow
      const record = slots.get(slotId)
      if (!record) {
        return yield* new CoalesceBinaryPortError({
          code: "slot_not_found",
          slotId,
          status: 404,
          message: `Slot not found: ${slotId}`
        })
      }
      if (!skipFence && reqGen !== 0n && reqGen !== record.generation) {
        return yield* new CoalesceBinaryPortError({
          code: "stale_generation",
          slotId,
          status: 409,
          expectedGen: reqGen,
          activeGen: record.generation,
          message: `Generation mismatch on ${slotId}: expected ${reqGen}, active ${record.generation}`
        })
      }
      const decoded = decodeCoalesceShmFrame(record.framedBytes)
      if (!decoded) {
        return yield* new CoalesceBinaryPortError({
          code: "malformed_header",
          slotId,
          status: 500,
          message: `Corrupt CSHM header in ${slotId}`
        })
      }
      const copy = new Uint8Array(decoded.payload.byteLength)
      copy.set(decoded.payload)
      return {
        slotId,
        generation: skipFence && reqGen !== 0n ? reqGen : decoded.header.generation,
        dtype: decoded.header.dtype,
        flags: decoded.header.flags,
        dim0: decoded.header.dim0,
        dim1: decoded.header.dim1,
        buffer: copy.buffer
      }
    })

  const binaryLayer = Layer.succeed(
    CoalesceBinaryPort,
    CoalesceBinaryPort.of({
      readSlot: Effect.fn("CoalesceTearTestLayer.readSlot")(readNativeSlot),
      writeSlot: Effect.fn("CoalesceTearTestLayer.writeSlot")(writeNativeSlot)
    })
  )

  const hostLayer = Layer.succeed(
    CoalesceHostPort,
    CoalesceHostPort.of({
      invoke: Effect.fn("CoalesceTearTestLayer.invoke")(function* <
        M extends CoalesceControlRpcMethod
      >(method: M, params?: MobileBridgeRpcParams | undefined) {
        if (!isAdmittedCoalesceRpcMethod(method)) {
          return yield* new CoalesceHostPortError({
            code: "unadmitted_rpc",
            method,
            message: `Unadmitted RPC method: ${String(method)}`
          })
        }
        yield* Effect.yieldNow
        const p = params ?? {}
        if (method === "core.ping") {
          pingSeq = (p.seq ?? 0) + 1
          return {
            ok: true,
            seq: pingSeq,
            source: PSIONIC_MOBILE_BRIDGE_SCHEMA_V1
          } satisfies MobileBridgeRpcResult
        }
        if (method === "boot.getInitSnapshot") {
          return {
            ok: true,
            seq: pingSeq
          } satisfies MobileBridgeRpcResult
        }
        if (method === "gpu.surface.set") {
          const surfaceId = p.surfaceId ?? "pair-backdrop"
          const scene = p.scene ?? "none"
          const visible = p.visible ?? false
          const active = gpuBackend !== "none" && visible && scene !== "none"
          const receipt: CoalesceGpuSurfaceReceipt = {
            ok: true,
            gpuBackend,
            surfaceId,
            scene: active ? scene : "none",
            visible: active
          }
          surfaces.set(surfaceId, {
            ...(p.intensity !== undefined ? { intensity: p.intensity } : {}),
            ...(p.reducedMotion !== undefined ? { reducedMotion: p.reducedMotion } : {}),
            ...(p.accentRgb !== undefined ? { accentRgb: p.accentRgb } : {}),
            ...(p.x !== undefined ? { x: p.x } : {}),
            ...(p.y !== undefined ? { y: p.y } : {}),
            ...(p.width !== undefined ? { width: p.width } : {}),
            ...(p.height !== undefined ? { height: p.height } : {}),
            ...(p.clipX !== undefined ? { clipX: p.clipX } : {}),
            ...(p.clipY !== undefined ? { clipY: p.clipY } : {}),
            ...(p.clipW !== undefined ? { clipW: p.clipW } : {}),
            ...(p.clipH !== undefined ? { clipH: p.clipH } : {}),
            ...(p.dpr !== undefined ? { dpr: p.dpr } : {}),
            ...receipt
          })
          return {
            ok: receipt.ok,
            gpuBackend: receipt.gpuBackend,
            surfaceId: receipt.surfaceId,
            scene: active ? scene : "none",
            visible: receipt.visible
          } satisfies MobileBridgeRpcResult
        }
        if (method === "pair.openNative") {
          return { ok: false } satisfies MobileBridgeRpcResult
        }
        if (method === "ota.getStatus") {
          return {
            ok: true,
            ota: {
              schema: PSIONIC_MOBILE_PMU1_SCHEMA_V1,
              bootSlot: "embedded",
              embeddedGeneration: 1,
              activeGeneration: 1,
              stagedGeneration: 0,
              stagedStrikes: 0,
              quarantinedGenerations: [],
              runtimeFingerprint: "0".repeat(64)
            }
          } satisfies MobileBridgeRpcResult
        }
        return { ok: true } satisfies MobileBridgeRpcResult
      }),
      checkGrant: (requestVia, capability) => requireCapabilityGrant(grants, requestVia, capability)
    })
  )

  const surfaceLayer = CoalesceSurfacePortLive.pipe(Layer.provide(hostLayer))
  const combinedLayer = Layer.mergeAll(binaryLayer, hostLayer, surfaceLayer)

  const readSlotWithRetry = (
    slotId: string,
    initialExpectedGen?: bigint | undefined,
    maxRetries = 2
  ): Effect.Effect<CoalesceBinarySlotSnapshot, CoalesceBinaryPortError> =>
    Effect.gen(function* () {
      let targetGen = initialExpectedGen
      let attempts = 0
      while (true) {
        const res = yield* Effect.result(readNativeSlot(slotId, targetGen))
        if (res._tag === "Success") {
          return res.success
        }
        const err = res.failure
        if (err.code === "stale_generation" && attempts < maxRetries) {
          attempts += 1
          targetGen = err.activeGen ?? 0n
          continue
        }
        return yield* err
      }
    })

  return {
    layer: combinedLayer,
    inspectSlots: () =>
      [...slots.values()].map((r) => {
        const dec = decodeCoalesceShmFrame(r.framedBytes)
        return {
          slotId: r.slotId,
          generation: r.generation,
          dtype: dec?.header.dtype ?? 0,
          byteLength: dec?.header.byteLength ?? 0
        }
      }),
    inspectSurfaces: () => new Map(surfaces),
    readSlotWithRetry
  }
}

export const CoalesceTearTestLayer = (
  options?: CoalesceTearSimulatorOptions | undefined
): Layer.Layer<CoalesceBinaryPort | CoalesceHostPort | CoalesceSurfacePort> =>
  createCoalesceTearSimulator(options).layer
