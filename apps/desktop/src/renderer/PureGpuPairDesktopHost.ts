/**
 * Electron Desktop Renderer Host for the Single-Source Coax 3D Pure-GPU Pair & 120 Hz Voice Scene
 * (`#15079`, `SPEC.md` §2.4 & §3.2).
 *
 * Bridges `@openagentsinc/ui`'s `PureGpuSceneWebHost` (`pair_slab.wgsl`, `glyph_quad.wgsl`,
 * `InputAirlock`, `A11yAirlock`) with `window.OpenAgentsDesktop` (`coalesce.readBinarySlot`
 * zero-copy `CSHM` voice/slab slots, clipboard copy, and workstation pairing preview/redeem).
 */
import {
  A11Y_NODE_RECT_BYTES,
  GLYPH_QUAD_INSTANCE_STRIDE_BYTES,
  GPU_DRAW_SLAB_HEADER_BYTES,
  INPUT_AIRLOCK_RECT_BYTES,
  PureGpuPairSceneController,
  THEME_GPU_GLOBALS_STRIDE_BYTES,
  UI3D_INSTANCE_STRIDE_BYTES,
  mountPureGpuSceneWebHost,
  verifyGpuDrawSlabHeader,
  type DiscoveredLanHostItem,
  type GpuDrawSlabSnapshot,
  type MountedPureGpuSceneWebHost,
  type PureGpuPairPreview,
  type PureGpuSceneWebHostOptions
} from "../../../../packages/ui/src/gpu/PureGpuSceneWebHost.ts"
import { resolveThemeGpuGlobals } from "../../../../packages/ui/src/gpu/ThemeUniforms.ts"

export interface DesktopCoalesceSlotBridge {
  readonly readBinarySlot: (
    slotId: string,
    expectedGen?: bigint
  ) => Promise<{
    readonly generation: bigint
    readonly dtype: number
    readonly buffer: ArrayBuffer
  }>
}

export interface PureGpuPairDesktopHostOptions extends PureGpuSceneWebHostOptions {
  readonly coalesceBridge?: DesktopCoalesceSlotBridge | undefined
  readonly writeClipboardText?: ((text: string) => Promise<void> | void) | undefined
}

export interface PureGpuPairDesktopSession {
  readonly controller: PureGpuPairSceneController
  readonly mountedDom: MountedPureGpuSceneWebHost | null
  readonly lastCopiedText: () => string | null
  readonly stepHeadless: (widthPt: number, heightPt: number, dpr?: number, dtSec?: number) => GpuDrawSlabSnapshot
  readonly pullVoiceSlotMetrics: (slotId?: string, expectedGen?: bigint) => Promise<boolean>
  readonly dispose: () => void
}

export const DESKTOP_GPU_SLAB_ABI_BYTES = {
  ThemeGpuGlobals: THEME_GPU_GLOBALS_STRIDE_BYTES,
  Ui3dInstance: UI3D_INSTANCE_STRIDE_BYTES,
  GlyphQuadInstance: GLYPH_QUAD_INSTANCE_STRIDE_BYTES,
  InputAirlockRect: INPUT_AIRLOCK_RECT_BYTES,
  A11yNodeRect: A11Y_NODE_RECT_BYTES,
  GpuDrawSlabHeader: GPU_DRAW_SLAB_HEADER_BYTES
} as const

// CSHM slot scalar dtype codes (`packages/coalesce/src/CoalesceHostPort.ts`):
//   0 = u8 (0..255), 1 = i16 (-32768..32767), 3 = f32 (0.0..1.0)
const CSHM_DTYPE_U8 = 0
const CSHM_DTYPE_I16 = 1
const CSHM_DTYPE_F32 = 3

function decodeNormalizedSlotSample(dv: DataView, index: number, dtype: number): number | null {
  if (dtype === CSHM_DTYPE_U8) {
    if (index >= dv.byteLength) return null
    return dv.getUint8(index) / 255
  }
  if (dtype === CSHM_DTYPE_I16) {
    const byteOff = index * 2
    if (byteOff + 2 > dv.byteLength) return null
    return Math.min(1, Math.abs(dv.getInt16(byteOff, true)) / 32767)
  }
  if (dtype === CSHM_DTYPE_F32) {
    const byteOff = index * 4
    if (byteOff + 4 > dv.byteLength) return null
    const val = dv.getFloat32(byteOff, true)
    return Number.isFinite(val) ? Math.max(0, Math.min(1, val)) : 0
  }
  return null
}

function resolveDesktopCoalesceBridge(
  explicit?: DesktopCoalesceSlotBridge
): DesktopCoalesceSlotBridge | null {
  if (explicit) return explicit
  if (typeof window === "undefined") return null
  const maybeDesktop = (
    window as unknown as {
      readonly OpenAgentsDesktop?: {
        readonly coalesce?: DesktopCoalesceSlotBridge
      }
    }
  ).OpenAgentsDesktop
  return maybeDesktop?.coalesce ?? null
}

export function createPureGpuPairDesktopHost(
  container: HTMLElement | null,
  options?: PureGpuPairDesktopHostOptions
): PureGpuPairDesktopSession {
  let copiedText: string | null = null
  let headlessTimeSec = 0
  const coalesceBridge = resolveDesktopCoalesceBridge(options?.coalesceBridge)

  const mergedOptions: PureGpuSceneWebHostOptions = {
    ...options,
    onCopyCommand: (cmd: string) => {
      copiedText = cmd
      if (options?.writeClipboardText) {
        void options.writeClipboardText(cmd)
      } else if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(cmd).catch((err: unknown) => {
          void err
        })
      }
      options?.onCopyCommand?.(cmd)
    }
  }

  const mounted = container ? mountPureGpuSceneWebHost(container, mergedOptions) : null
  const controller = mounted?.controller ?? new PureGpuPairSceneController(mergedOptions)

  return {
    controller,
    mountedDom: mounted,
    lastCopiedText: () => copiedText,
    stepHeadless: (widthPt: number, heightPt: number, dpr = 2, dtSec = 1 / 120): GpuDrawSlabSnapshot => {
      const safeDt = Number.isFinite(dtSec) ? Math.max(0, Math.min(0.05, dtSec)) : 1 / 120
      const safeDpr = Number.isFinite(dpr) ? Math.max(1, Math.min(4, dpr)) : 2
      headlessTimeSec += safeDt
      const physW = Math.max(1, Math.round(widthPt * safeDpr))
      const physH = Math.max(1, Math.round(heightPt * safeDpr))
      const globals = resolveThemeGpuGlobals({
        themeId: options?.themeId ?? "psionic",
        element: mounted?.root ?? container,
        widthPhysical: physW,
        heightPhysical: physH,
        dpr: safeDpr,
        timeSec: headlessTimeSec,
        deltaSec: safeDt,
        reducedMotion: controller.reducedMotion,
        voiceEnergy: controller.voiceRms
      })
      const snap = controller.stepAndBuildSlab(widthPt, heightPt, safeDpr, safeDt, globals)
      if (!verifyGpuDrawSlabHeader(snap.binaryHeader)) {
        throw new Error("Desktop PureGpuPair slab header failed SLAB binary verification.")
      }
      return snap
    },
    pullVoiceSlotMetrics: async (slotId = "voice.vad", expectedGen = 0n): Promise<boolean> => {
      if (!coalesceBridge) return false
      const slot = await coalesceBridge.readBinarySlot(slotId, expectedGen)
      if (!(slot.buffer instanceof ArrayBuffer) || slot.buffer.byteLength === 0) return false
      const dv = new DataView(slot.buffer)
      const first = decodeNormalizedSlotSample(dv, 0, slot.dtype)
      if (first === null) return false
      const rmsQ15 = Math.round(first * 32767)
      const barsQ8 = new Uint8Array(16)
      for (let i = 0; i < 16; i += 1) {
        const v = decodeNormalizedSlotSample(dv, i + 1, slot.dtype) ?? first
        barsQ8[i] = Math.round(Math.max(0, Math.min(1, v)) * 255)
      }
      controller.ingestVoiceMetrics(rmsQ15, barsQ8)
      mounted?.renderNow()
      return true
    },
    dispose: () => {
      mounted?.dispose()
    }
  }
}

export type { DiscoveredLanHostItem, GpuDrawSlabSnapshot, PureGpuPairPreview }
