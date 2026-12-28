/**
 * Tier 2 Native Underlay (`gpu.surface.set`), Tier 3 Pure-GPU Pair (`pair.openNative`),
 * and Custom-GPU Escape-Hatch Contracts (`#15054`, `#15157` W7) for Coalesce.
 *
 * Parity authority: `runtime/local/ui/ui3d/gpu_ext.coax`.
 */
import type { MobileGpuSurfaceScene, PairedHostSummary } from "@openagentsinc/shared/mobile-bridge.ts"
import { Context, Effect, Layer } from "effect"
import { CoalesceHostPort, type CoalesceHostPortError } from "./CoalesceHostPort.js"

// ---- 1. Custom Material Slots (`PaintRect.material` 1..=8) & Async ShaderReloadStatus ----

export const QUAD_MATERIAL_BASE = 64 as const
export const QUAD_MAX_MATERIALS = 8 as const

export const SHADER_RELOAD_IDLE = 0 as const
export const SHADER_RELOAD_COMPILING = 1 as const
export const SHADER_RELOAD_OK = 2 as const
export const SHADER_RELOAD_ERR = 3 as const

export type MaterialSlot = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8

export type ShaderReloadStateCode =
  | typeof SHADER_RELOAD_IDLE
  | typeof SHADER_RELOAD_COMPILING
  | typeof SHADER_RELOAD_OK
  | typeof SHADER_RELOAD_ERR

export type ShaderReloadStateName = "idle" | "compiling" | "ok" | "err"

export interface ShaderReloadStatus {
  readonly gen: number
  readonly state: ShaderReloadStateCode
  readonly elapsedMs: number
  readonly msgLen: number
}

export interface MaterialSlotRegistration {
  readonly slot: MaterialSlot
  readonly wgslSource: string
  readonly entryPoint: string
  readonly status?: ShaderReloadStatus | undefined
}

const SHADER_RELOAD_GEN_MASK = 0xffffn
const SHADER_RELOAD_STATE_MASK = 0xfn
const SHADER_RELOAD_ELAPSED_MASK = 0xffffffn
const SHADER_RELOAD_MSG_MASK = 0xfffffn

export function encodeMaterialKind(materialSlot: number): number {
  if (Number.isInteger(materialSlot) && materialSlot >= 1 && materialSlot <= QUAD_MAX_MATERIALS) {
    return QUAD_MATERIAL_BASE + materialSlot
  }
  return 0
}

export function isMaterialKind(kind: number): boolean {
  return (
    Number.isInteger(kind) &&
    kind > QUAD_MATERIAL_BASE &&
    kind <= QUAD_MATERIAL_BASE + QUAD_MAX_MATERIALS
  )
}

export function materialSlotFromKind(kind: number): number {
  if (isMaterialKind(kind)) {
    return kind - QUAD_MATERIAL_BASE
  }
  return 0
}

export function packShaderReloadStatus(status: {
  readonly gen: number
  readonly state: number
  readonly elapsedMs: number
  readonly msgLen: number
}): bigint {
  const g = BigInt(status.gen >>> 0) & SHADER_RELOAD_GEN_MASK
  const s = (BigInt(status.state >>> 0) & SHADER_RELOAD_STATE_MASK) << 16n
  const e = (BigInt(status.elapsedMs >>> 0) & SHADER_RELOAD_ELAPSED_MASK) << 20n
  const m = (BigInt(status.msgLen >>> 0) & SHADER_RELOAD_MSG_MASK) << 44n
  return g | s | e | m
}

export function unpackShaderReloadStatus(packed: bigint): ShaderReloadStatus {
  const u = BigInt.asUintN(64, packed)
  return {
    gen: Number(u & SHADER_RELOAD_GEN_MASK),
    state: Number((u >> 16n) & SHADER_RELOAD_STATE_MASK) as ShaderReloadStateCode,
    elapsedMs: Number((u >> 20n) & SHADER_RELOAD_ELAPSED_MASK),
    msgLen: Number((u >> 44n) & SHADER_RELOAD_MSG_MASK)
  }
}

export function shaderReloadStateName(state: number): ShaderReloadStateName {
  switch (state) {
    case SHADER_RELOAD_IDLE:
      return "idle"
    case SHADER_RELOAD_COMPILING:
      return "compiling"
    case SHADER_RELOAD_OK:
      return "ok"
    default:
      return "err"
  }
}

// ---- 2. Zero-Copy External GPU Texture Slots (`ImageId.external`) ----

export const IMAGE_EXTERNAL_BIT = 0x8000_0000 as const
export const IMAGE_EXTERNAL_SLOT_MASK = 0x7fff_ffff as const
export const IMAGE_MAX_EXTERNAL = 64 as const

export const EXT_SOURCE_METAL_TEXTURE = 0 as const
export const EXT_SOURCE_PIXEL_BUFFER = 1 as const
export const EXT_SOURCE_IOSURFACE = 2 as const
export const EXT_SOURCE_VK_IMAGE = 3 as const
export const EXT_SOURCE_WEBGPU_TEXTURE = 4 as const

export type ExternalTextureSourceKind =
  | "metal_texture"
  | "pixel_buffer"
  | "iosurface"
  | "vk_image"
  | "webgpu_texture"

export const EXTERNAL_TEXTURE_SOURCE_CODES: Readonly<Record<ExternalTextureSourceKind, number>> = {
  metal_texture: EXT_SOURCE_METAL_TEXTURE,
  pixel_buffer: EXT_SOURCE_PIXEL_BUFFER,
  iosurface: EXT_SOURCE_IOSURFACE,
  vk_image: EXT_SOURCE_VK_IMAGE,
  webgpu_texture: EXT_SOURCE_WEBGPU_TEXTURE
} as const

export interface ExternalTextureBinding {
  readonly slot: number
  readonly sourceKind: ExternalTextureSourceKind
  readonly imageId: number
  readonly width?: number | undefined
  readonly height?: number | undefined
}

export function imageIdExternal(slot: number): number {
  if (Number.isInteger(slot) && slot >= 1 && slot <= IMAGE_MAX_EXTERNAL) {
    return (IMAGE_EXTERNAL_BIT | slot) >>> 0
  }
  return 0
}

export function isExternalImageId(raw: number): boolean {
  if (!Number.isInteger(raw) || raw < 0 || raw > 0xffff_ffff) {
    return false
  }
  if (((raw & IMAGE_EXTERNAL_BIT) >>> 0) === 0) {
    return false
  }
  const slot = (raw & IMAGE_EXTERNAL_SLOT_MASK) >>> 0
  return slot >= 1 && slot <= IMAGE_MAX_EXTERNAL
}

export function externalImageSlot(raw: number): number {
  if (isExternalImageId(raw)) {
    return (raw & IMAGE_EXTERNAL_SLOT_MASK) >>> 0
  }
  return 0
}

export function createExternalTextureBinding(params: {
  readonly slot: number
  readonly sourceKind: ExternalTextureSourceKind
  readonly width?: number | undefined
  readonly height?: number | undefined
}): ExternalTextureBinding | undefined {
  const imageId = imageIdExternal(params.slot)
  if (imageId === 0) {
    return undefined
  }
  return {
    slot: params.slot,
    sourceKind: params.sourceKind,
    imageId,
    ...(params.width !== undefined ? { width: params.width } : {}),
    ...(params.height !== undefined ? { height: params.height } : {})
  }
}

// ---- 3. Compositor-Locked Embedded Surfaces (`SurfacePlacement`) ----

export const SURFACE_PLACEMENT_BYTES = 64 as const
export const SURFACE_LOCKSTEP_THRESHOLD_PT = 0.25 as const

export type SurfaceVec4 = readonly [number, number, number, number]

export interface SurfacePlacementContract {
  readonly slotId: number
  readonly rect: SurfaceVec4
  readonly radii: SurfaceVec4
  readonly clip: SurfaceVec4
  readonly visible: boolean
  readonly overlay: boolean
}

function isFinitePositiveRect(r: SurfaceVec4): boolean {
  return (
    Number.isFinite(r[0]) &&
    Number.isFinite(r[1]) &&
    Number.isFinite(r[2]) &&
    Number.isFinite(r[3]) &&
    r[2] > 0 &&
    r[3] > 0
  )
}

function vec4EdgeMoved(a: SurfaceVec4, b: SurfaceVec4, threshold: number): boolean {
  return (
    Math.abs(a[0] - b[0]) >= threshold ||
    Math.abs(a[1] - b[1]) >= threshold ||
    Math.abs(a[2] - b[2]) >= threshold ||
    Math.abs(a[3] - b[3]) >= threshold
  )
}

export function computeSurfacePlacement(params: {
  readonly slotId: number
  readonly rect: SurfaceVec4
  readonly radii: SurfaceVec4
  readonly clip: SurfaceVec4
  readonly opacity: number
  readonly overlay?: boolean | undefined
}): SurfacePlacementContract {
  const visible =
    isFinitePositiveRect(params.rect) &&
    isFinitePositiveRect(params.clip) &&
    Number.isFinite(params.opacity) &&
    params.opacity > 0
  return {
    slotId: params.slotId,
    rect: params.rect,
    radii: params.radii,
    clip: params.clip,
    visible,
    overlay: params.overlay ?? false
  }
}

export function needsCompositorLockstep(
  prev: SurfacePlacementContract,
  next: SurfacePlacementContract
): boolean {
  if (prev.visible !== next.visible) {
    return true
  }
  if (!next.visible) {
    return false
  }
  return (
    vec4EdgeMoved(prev.rect, next.rect, SURFACE_LOCKSTEP_THRESHOLD_PT) ||
    vec4EdgeMoved(prev.radii, next.radii, SURFACE_LOCKSTEP_THRESHOLD_PT) ||
    vec4EdgeMoved(prev.clip, next.clip, SURFACE_LOCKSTEP_THRESHOLD_PT)
  )
}

// ---- Existing Tier 2 / Tier 3 Surface Port Service ----

export interface CoalesceGpuSurfaceRequest {
  readonly surfaceId: string
  readonly scene: MobileGpuSurfaceScene
  readonly visible: boolean
  readonly intensity?: number | undefined
  readonly reducedMotion?: boolean | undefined
  readonly accentRgb?: readonly [number, number, number] | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly clipX?: number | undefined
  readonly clipY?: number | undefined
  readonly clipW?: number | undefined
  readonly clipH?: number | undefined
  readonly dpr?: number | undefined
}

export interface CoalesceGpuSurfaceReceipt {
  readonly ok: boolean
  readonly gpuBackend: "metal" | "vulkan" | "none"
  readonly surfaceId: string
  readonly scene: string
  readonly visible: boolean
}

export interface CoalesceNativePairReceipt {
  readonly ok: boolean
  readonly host?: PairedHostSummary | undefined
}

export interface CoalesceSurfacePortApi {
  readonly setSurface: (
    request: CoalesceGpuSurfaceRequest
  ) => Effect.Effect<CoalesceGpuSurfaceReceipt, CoalesceHostPortError>
  readonly openNativePair: () => Effect.Effect<CoalesceNativePairReceipt, CoalesceHostPortError>
}

export class CoalesceSurfacePort extends Context.Service<
  CoalesceSurfacePort,
  CoalesceSurfacePortApi
>()("@openagentsinc/coalesce/CoalesceSurfacePort") {}

export const CoalesceSurfacePortLive: Layer.Layer<CoalesceSurfacePort, never, CoalesceHostPort> =
  Layer.effect(
    CoalesceSurfacePort,
    Effect.gen(function* () {
      const host = yield* CoalesceHostPort
      return CoalesceSurfacePort.of({
        setSurface: Effect.fn("CoalesceSurfacePort.setSurface")(function* (req) {
          const res = yield* host.invoke("gpu.surface.set", {
            surfaceId: req.surfaceId,
            scene: req.scene,
            visible: req.visible,
            ...(req.intensity !== undefined ? { intensity: req.intensity } : {}),
            ...(req.reducedMotion !== undefined ? { reducedMotion: req.reducedMotion } : {}),
            ...(req.accentRgb !== undefined ? { accentRgb: req.accentRgb } : {}),
            ...(req.x !== undefined ? { x: req.x } : {}),
            ...(req.y !== undefined ? { y: req.y } : {}),
            ...(req.width !== undefined ? { width: req.width } : {}),
            ...(req.height !== undefined ? { height: req.height } : {}),
            ...(req.clipX !== undefined ? { clipX: req.clipX } : {}),
            ...(req.clipY !== undefined ? { clipY: req.clipY } : {}),
            ...(req.clipW !== undefined ? { clipW: req.clipW } : {}),
            ...(req.clipH !== undefined ? { clipH: req.clipH } : {}),
            ...(req.dpr !== undefined ? { dpr: req.dpr } : {})
          })
          return {
            ok: res.ok ?? true,
            gpuBackend: res.gpuBackend ?? "none",
            surfaceId: res.surfaceId ?? req.surfaceId,
            scene: res.scene ?? "none",
            visible: res.visible ?? false
          }
        }),
        openNativePair: Effect.fn("CoalesceSurfacePort.openNativePair")(function* () {
          const res = yield* host.invoke("pair.openNative", {})
          return {
            ok: res.ok ?? false,
            ...(res.host !== undefined ? { host: res.host } : {})
          }
        })
      })
    })
  )
