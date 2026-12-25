/**
 * Declarative Effect `Scope`-managed `<GpuCanvas>` component (`#15053`, `#15056`, `SPEC.md` §2.5,
 * `docs/mobile/coalesce-spec.md` §4.4–§4.5).
 *
 * Supports:
 * - Tier 1 (`mode: "webgpu"`, default): In-DOM `<canvas>` sharing one window-singleton
 *   `GPUDevice` (`GpuDeviceService`) with `< 50 ms` `coax wgsl` HMR and `device.lost` recovery.
 * - Tier 2 (`mode: "native-underlay"`): Transparent DOM cutout syncing bounding/scissor rects
 *   to `CoalesceGpuCompositor` (`CAMetalLayer` / Vulkan `SurfaceView`).
 * - Zero-watt off-screen/background pause (`IntersectionObserver` + `visibilitychange`) and
 *   mandatory `prefers-reduced-motion: reduce` static DOM `fallback` slot.
 */
import { Effect, Option, Schema, Stream } from "effect"
import { Component, Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { type CoaxWgslArtifact, GpuDeviceService } from "./gpu/GpuDeviceService.ts"
import {
  attachMountedGpuSurfaceController,
  createGpuSurfaceController,
  type GpuCanvasMode,
  type GpuRedrawPolicy
} from "./gpu/GpuSurfaceController.ts"
import type { ThemeGpuGlobals } from "./gpu/ThemeUniforms.ts"
import type { UiSlot } from "./types.ts"

export type { CoaxWgslArtifact, GpuCanvasMode, GpuRedrawPolicy, ThemeGpuGlobals }

export interface GpuCanvasPointerHit {
  readonly logicalX: number
  readonly logicalY: number
  readonly normalizedX: number
  readonly normalizedY: number
}

export interface GpuCanvasOptions<Msg, U = Uint8Array, R = never> {
  readonly key?: string | undefined
  /** Required accessible label (or set `decorative: true` when paired with adjacent ARIA state). */
  readonly label?: string | undefined
  readonly decorative?: boolean | undefined
  /** Defaults to `"webgpu"`. Use `"native-underlay"` for zero-copy Psionic/Camera/Worlds surfaces. */
  readonly mode?: GpuCanvasMode | undefined
  /** `"on-change"` renders 0 idle frames (0 watts); `"animated"` runs at ProMotion/60Hz while visible. */
  readonly redraw?: GpuRedrawPolicy | undefined
  /** Cap frame rate on battery/thermal-constrained surfaces (e.g. 30, 60, 120). */
  readonly maxFps?: 30 | 60 | 120 | undefined
  /** Tier 1 shader compiled via `coax wgsl` (hot-swappable via Vite HMR & PMU1 OTA). */
  readonly shader?: CoaxWgslArtifact | undefined
  /** Packed uniform payload or Effect Stream of high-frequency uniform/instance updates. */
  readonly uniforms?: U | Stream.Stream<U> | undefined
  readonly packUniforms?: ((u: U, globals: ThemeGpuGlobals, out: DataView) => void) | undefined
  /** Optional raw storage buffer data (`Float32Array` / `Uint8Array` / `ArrayBuffer`) bound at `@binding(2)`. */
  readonly storageData?: Float32Array | Uint8Array | ArrayBuffer | undefined
  /** Optional zero-JSON Coalesce binary slot (`psionic://shm/<slot>`) bound as a storage buffer. */
  readonly binarySlotId?: string | undefined
  /** Tier 2 native surface identifier (e.g. `"psionic.visionPreview"`, `"worlds.viewport"`). */
  readonly nativeSurfaceKind?: string | undefined
  /** Mandatory theme-aware DOM fallback rendered when WebGPU is unavailable or `prefers-reduced-motion` demands a static glyph. */
  readonly fallback: UiSlot<Msg, R>
  /** Crisp HTML/ARIA overlay rendered directly above the canvas (labels, RingGlyphs, SciFiFrames, InspectorCards). */
  readonly overlay?: UiSlot<Msg, R> | undefined
  readonly onPointerSelect?: ((hit: GpuCanvasPointerHit) => Msg) | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

interface LivePayloadEntry {
  readonly shader: CoaxWgslArtifact | undefined
  readonly uniforms: unknown
  readonly packUniforms: ((u: unknown, globals: ThemeGpuGlobals, out: DataView) => void) | undefined
  readonly storageData: Float32Array | Uint8Array | ArrayBuffer | undefined
}

/**
 * Pending payload map bridging non-JSON runtime payloads (`Stream<U>`, `packUniforms`
 * closures, `Float32Array` views) from `GpuCanvas` view calls into `AttachGpuCanvas`.
 * Entries are deleted immediately upon mount/update consumption, with a microtask sweep
 * reclaiming any unmounted VNode slots so `300+` simultaneous mounts never evict early payloads.
 */
const MAX_ORPHAN_PAYLOAD_SLOTS = 8_192
const livePayloadSlots = new Map<number, LivePayloadEntry>()
let nextPayloadSlotId = 1
let sweepScheduled = false

const scheduleOrphanPayloadSweep = (): void => {
  if (sweepScheduled) return
  sweepScheduled = true
  queueMicrotask(() => {
    sweepScheduled = false
    while (livePayloadSlots.size > MAX_ORPHAN_PAYLOAD_SLOTS) {
      const oldestKey = livePayloadSlots.keys().next().value
      if (oldestKey === undefined) break
      livePayloadSlots.delete(oldestKey)
    }
  })
}

const registerLivePayload = (entry: LivePayloadEntry): number => {
  const id = nextPayloadSlotId
  nextPayloadSlotId = nextPayloadSlotId >= 1_000_000_000 ? 1 : nextPayloadSlotId + 1
  livePayloadSlots.set(id, entry)
  if (livePayloadSlots.size > MAX_ORPHAN_PAYLOAD_SLOTS) {
    scheduleOrphanPayloadSweep()
  }
  return id
}

const GpuCanvasMountArgs = {
  payloadSlotId: Schema.Number,
  mode: Schema.Literals(["webgpu", "native-underlay", "auto"]),
  redraw: Schema.Literals(["on-change", "animated"]),
  maxFps: Schema.optional(Schema.Literals([30, 60, 120])),
  moduleId: Schema.optional(Schema.String),
  binarySlotId: Schema.optional(Schema.String),
  nativeSurfaceKind: Schema.optional(Schema.String),
  interactive: Schema.Boolean
}

const AttachGpuCanvas = Mount.makeStream(
  "openagents/AttachGpuCanvas",
  { args: GpuCanvasMountArgs },
  (stageEl: HTMLElement, initialArgs, changes) =>
    Stream.unwrap(
      Effect.gen(function* () {
        if (typeof window === "undefined" || typeof document === "undefined") {
          livePayloadSlots.delete(initialArgs.payloadSlotId)
          return Stream.empty
        }

        const maybeDeviceService = yield* Effect.serviceOption(GpuDeviceService)
        const providedDeviceManager = Option.getOrUndefined(maybeDeviceService)

        const hostEl = stageEl.parentElement ?? stageEl
        const initialPayload = livePayloadSlots.get(initialArgs.payloadSlotId)
        livePayloadSlots.delete(initialArgs.payloadSlotId)

        const resolvedMode: GpuCanvasMode =
          initialArgs.mode === "auto" ? "webgpu" : initialArgs.mode

        const canvas =
          resolvedMode === "native-underlay" ? null : document.createElement("canvas")
        if (canvas !== null) {
          canvas.setAttribute("class", "oa-gpu-canvas-surface")
          canvas.setAttribute("aria-hidden", "true")
          stageEl.replaceChildren(canvas)
        } else {
          stageEl.replaceChildren()
        }

        const initialUniformValue =
          initialPayload && !Stream.isStream(initialPayload.uniforms)
            ? initialPayload.uniforms
            : undefined

        let lastAppliedShaderModuleId = initialPayload?.shader?.moduleId
        let lastAppliedShaderWgsl = initialPayload?.shader?.wgsl
        let lastAppliedPackUniforms = initialPayload?.packUniforms
        let lastAppliedStorageData = initialPayload?.storageData

        const controller = createGpuSurfaceController<unknown>({
          hostEl,
          canvas,
          mode: resolvedMode,
          redraw: initialArgs.redraw,
          maxFps: initialArgs.maxFps,
          shader: initialPayload?.shader,
          uniforms: initialUniformValue,
          packUniforms: initialPayload?.packUniforms,
          storageData: initialPayload?.storageData,
          binarySlotId: initialArgs.binarySlotId,
          nativeSurfaceKind: initialArgs.nativeSurfaceKind,
          deviceManager: providedDeviceManager
        })
        attachMountedGpuSurfaceController(hostEl, controller)

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            attachMountedGpuSurfaceController(hostEl, null)
            controller.dispose()
            stageEl.replaceChildren()
          })
        )

        if (initialPayload && Stream.isStream(initialPayload.uniforms)) {
          const uniformStream = initialPayload.uniforms as Stream.Stream<unknown, unknown, never>
          yield* uniformStream.pipe(
            Stream.runForEach((u) =>
              Effect.sync(() => {
                controller.setUniforms(u)
              })
            ),
            Effect.catchCause(() => Effect.void),
            Effect.forkScoped
          )
        }

        // Apply subsequent reactive prop changes in place without recreating `<canvas>`
        yield* changes.pipe(
          Stream.drop(1),
          Stream.runForEach((nextArgs) =>
            Effect.sync(() => {
              const nextPayload = livePayloadSlots.get(nextArgs.payloadSlotId)
              livePayloadSlots.delete(nextArgs.payloadSlotId)

              controller.setRedraw(nextArgs.redraw)
              controller.setMaxFps(nextArgs.maxFps)
              controller.setBinarySlotId(nextArgs.binarySlotId)

              if (!nextPayload) return

              if (nextPayload.packUniforms !== lastAppliedPackUniforms) {
                lastAppliedPackUniforms = nextPayload.packUniforms
                controller.setPackUniforms(nextPayload.packUniforms)
              }

              if (
                nextPayload.shader !== undefined &&
                (nextPayload.shader.moduleId !== lastAppliedShaderModuleId ||
                  nextPayload.shader.wgsl !== lastAppliedShaderWgsl)
              ) {
                lastAppliedShaderModuleId = nextPayload.shader.moduleId
                lastAppliedShaderWgsl = nextPayload.shader.wgsl
                controller.setShader(nextPayload.shader)
              }

              if (
                nextPayload.storageData !== undefined &&
                nextPayload.storageData !== lastAppliedStorageData
              ) {
                lastAppliedStorageData = nextPayload.storageData
                controller.setStorageData(nextPayload.storageData)
              }

              if (nextPayload.uniforms !== undefined && !Stream.isStream(nextPayload.uniforms)) {
                controller.setUniforms(nextPayload.uniforms)
              }
            })
          ),
          Effect.forkScoped
        )

        if (!initialArgs.interactive) {
          return Stream.never
        }

        return Stream.fromEventListener<PointerEvent>(stageEl, "pointerup").pipe(
          Stream.map((ev): GpuCanvasPointerHit | null => {
            const rect = hostEl.getBoundingClientRect()
            if (rect.width <= 0 || rect.height <= 0) return null
            const logicalX = ev.clientX - rect.left
            const logicalY = ev.clientY - rect.top
            return {
              logicalX,
              logicalY,
              normalizedX: Math.max(0, Math.min(1, logicalX / rect.width)),
              normalizedY: Math.max(0, Math.min(1, logicalY / rect.height))
            }
          }),
          Stream.filter((hit): hit is GpuCanvasPointerHit => hit !== null)
        )
      })
    )
)

export const GpuCanvas = <Msg, U = Uint8Array, R = never>(
  h: Html.H<Msg>,
  options: GpuCanvasOptions<Msg, U, R>
) => {
  const mode: GpuCanvasMode = options.mode ?? "webgpu"
  const redraw: GpuRedrawPolicy = options.redraw ?? "on-change"
  const isDecorative = options.decorative === true || options.label === undefined
  const interactive = options.onPointerSelect !== undefined
  const hasOverlay = options.overlay !== undefined

  const payloadSlotId =
    typeof window !== "undefined"
      ? registerLivePayload({
          shader: options.shader,
          uniforms: options.uniforms,
          packUniforms: options.packUniforms as
            | ((u: unknown, globals: ThemeGpuGlobals, out: DataView) => void)
            | undefined,
          storageData: options.storageData
        })
      : 0

  const stage = h.div
    .class("oa-gpu-canvas-stage")
    .attrs({
      role: hasOverlay && !isDecorative ? "img" : undefined,
      "aria-label": hasOverlay && !isDecorative ? options.label : undefined,
      "aria-hidden": !hasOverlay || isDecorative ? "true" : undefined
    })
    .onMount(
      AttachGpuCanvas({
        payloadSlotId,
        mode,
        redraw,
        maxFps: options.maxFps,
        moduleId: options.shader?.moduleId,
        binarySlotId: options.binarySlotId,
        nativeSurfaceKind: options.nativeSurfaceKind,
        interactive
      }).pipe(
        Mount.map((hit) =>
          options.onPointerSelect !== undefined ? options.onPointerSelect(hit) : Component.noop
        )
      )
    )

  const fallbackNode = h.div
    .class("oa-gpu-canvas-fallback")
    .attr("aria-hidden", isDecorative || hasOverlay ? "true" : undefined)
    .children(options.fallback)

  const overlayNode = hasOverlay
    ? h.div.class("oa-gpu-canvas-overlay").children(options.overlay)
    : null

  const root = h.div
    .class(options.className ? `oa-gpu-canvas ${options.className}` : "oa-gpu-canvas")
    .attrs({
      role: hasOverlay || isDecorative ? undefined : "img",
      "aria-label": hasOverlay || isDecorative ? undefined : options.label,
      "aria-hidden": !hasOverlay && isDecorative ? "true" : undefined,
      "data-gpu-mode": mode,
      "data-gpu-redraw": redraw,
      "data-gpu-active": "false",
      "data-interactive": interactive ? "true" : undefined,
      "data-coalesce-underlay":
        mode === "native-underlay" ? (options.nativeSurfaceKind ?? "backdrop") : undefined,
      "data-testid": options.testId
    })
    .children(stage, fallbackNode, overlayNode)

  return options.key !== undefined ? root.key(options.key) : root
}
