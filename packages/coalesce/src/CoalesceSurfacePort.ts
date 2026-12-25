/**
 * Tier 2 Native Underlay (`gpu.surface.set`) & Tier 3 Pure-GPU Pair (`pair.openNative`)
 * Surface Port for Coalesce (`#15054`).
 */
import type { MobileGpuSurfaceScene, PairedHostSummary } from "@openagentsinc/shared/mobile-bridge.ts"
import { Context, Effect, Layer } from "effect"
import { CoalesceHostPort, type CoalesceHostPortError } from "./CoalesceHostPort.js"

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
