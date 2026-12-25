/**
 * Lifecycle controller for `<GpuCanvas>` surfaces (`#15053`, `#15056`, `SPEC.md` §2.5,
 * `docs/mobile/coalesce-spec.md` §4.3–§4.5).
 *
 * Enforces:
 * - DPR-exact `ResizeObserver` (`devicePixelContentBoxSize` physical pixel snapping).
 * - `IntersectionObserver` + `document.visibilitychange` `0`-watt loop pause within `1` frame.
 * - Mandatory `prefers-reduced-motion: reduce` static DOM fallback (`0` animated RAF frames).
 * - Reactive `redraw`, `maxFps`, `shader`, `packUniforms`, and `binarySlotId` updates without recreating `<canvas>`.
 * - Live `ThemeGpuGlobals` (`192 B`) repacking on `"oa:color-theme-change"` & scoped `[data-color-theme]` (`0` hardcoded shader hex).
 * - Race-safe `GPUDevice.lost` pipeline & buffer re-hydration and `"oa:coax-wgsl-hmr"` hot-swap.
 * - Tier-2 `<GpuCanvas mode="native-underlay">` scroll-clip intersection & native `gpu.surface.set` bridge sync.
 */
import { uiFetch } from "../dom/httpTransport.ts"
import {
  type CoaxWgslArtifact,
  type CompiledGpuPipelineEntry,
  getWindowGpuDeviceManager,
  GPU_BUFFER_USAGE,
  type GpuDeviceManager,
  type WebGpuBindGroup,
  type WebGpuBuffer,
  type WebGpuCanvasContext,
  type WebGpuDevice
} from "./GpuDeviceService.ts"
import {
  packThemeGpuGlobals,
  resolveThemeGpuGlobals,
  subscribeThemeGpuGlobals,
  THEME_GPU_GLOBALS_BYTES,
  type ThemeGpuGlobals
} from "./ThemeUniforms.ts"

export type GpuCanvasMode = "webgpu" | "native-underlay" | "auto"
export type GpuRedrawPolicy = "on-change" | "animated"
export type GpuSurfaceStatus =
  | "initializing"
  | "ready"
  | "fallback"
  | "reduced-motion"
  | "underlay"
  | "disposed"

export interface GpuUnderlaySyncPayload {
  readonly surfaceId: string
  readonly scene: string
  readonly visible: boolean
  readonly intensity: number
  readonly reducedMotion: boolean
  readonly accentRgb: readonly [number, number, number]
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly clipX: number
  readonly clipY: number
  readonly clipW: number
  readonly clipH: number
  readonly dpr: number
}

export interface GpuSurfaceFrameContext {
  readonly timestampMs: number
  readonly timeSec: number
  readonly deltaSec: number
  readonly frameIndex: number
  readonly globals: ThemeGpuGlobals
}

export interface GpuSurfaceControllerOptions<U = Uint8Array> {
  readonly hostEl?: HTMLElement | null | undefined
  readonly canvas?: HTMLCanvasElement | null | undefined
  readonly mode?: GpuCanvasMode | undefined
  readonly redraw?: GpuRedrawPolicy | undefined
  readonly maxFps?: 30 | 60 | 120 | undefined
  readonly reducedMotion?: boolean | undefined
  readonly shader?: CoaxWgslArtifact | undefined
  readonly uniforms?: U | undefined
  readonly packUniforms?: ((u: U, globals: ThemeGpuGlobals, out: DataView) => void) | undefined
  readonly storageData?: Float32Array | Uint8Array | ArrayBuffer | undefined
  readonly binarySlotId?: string | undefined
  readonly nativeSurfaceKind?: string | undefined
  readonly voiceEnergy?: number | undefined
  readonly deviceManager?: GpuDeviceManager | undefined
  readonly canvasContextFactory?: ((canvas: HTMLCanvasElement) => WebGpuCanvasContext | null) | undefined
  readonly requestFrame?: ((cb: (timestampMs: number) => void) => number) | undefined
  readonly cancelFrame?: ((handle: number) => void) | undefined
  readonly nowMs?: (() => number) | undefined
  readonly onFrame?: ((ctx: GpuSurfaceFrameContext) => void) | undefined
  readonly onUnderlaySync?: ((payload: GpuUnderlaySyncPayload) => void) | undefined
  readonly onStatusChange?: ((status: GpuSurfaceStatus) => void) | undefined
}

export interface GpuSurfaceSnapshot {
  readonly status: GpuSurfaceStatus
  readonly reducedMotionFallbackActive: boolean
  readonly paused: boolean
  readonly intersecting: boolean
  readonly documentVisible: boolean
  readonly widthPhysical: number
  readonly heightPhysical: number
  readonly dpr: number
  readonly frameCount: number
  readonly themeCode: number
  readonly deviceEpoch: number
  readonly shaderSwapCount: number
}

export interface GpuSurfaceControllerHandle<U = Uint8Array> {
  readonly reducedMotionFallbackActive: boolean
  readonly status: GpuSurfaceStatus
  readonly frameCount: number
  readonly start: () => void
  readonly stop: () => void
  readonly markDirty: () => void
  readonly setIntersecting: (intersecting: boolean) => void
  readonly onIntersectionChange: (intersecting: boolean) => void
  readonly setVisible: (visible: boolean) => void
  readonly setDocumentVisible: (visible: boolean) => void
  readonly onVisibilityChange: (visible: boolean) => void
  readonly setReducedMotion: (reducedMotion: boolean) => void
  readonly setRedraw: (redraw: GpuRedrawPolicy) => void
  readonly setMaxFps: (maxFps: 30 | 60 | 120 | undefined) => void
  readonly setPackUniforms: (
    packUniforms: ((u: U, globals: ThemeGpuGlobals, out: DataView) => void) | undefined
  ) => void
  readonly setBinarySlotId: (binarySlotId: string | undefined) => void
  readonly setUniforms: (uniforms: U) => void
  readonly setStorageData: (data: Float32Array | Uint8Array | ArrayBuffer) => void
  readonly setShader: (shader: CoaxWgslArtifact) => void
  readonly resizePhysical: (widthPhysical: number, heightPhysical: number, dpr?: number) => void
  readonly snapshot: () => GpuSurfaceSnapshot
  readonly dispose: () => void
  readonly destroy: () => void
}

const align16 = (bytes: number): number => Math.max(16, Math.ceil(bytes / 16) * 16)
const align4 = (bytes: number): number => Math.max(16, Math.ceil(bytes / 4) * 4)
const roundCentipx = (n: number): number => {
  if (!Number.isFinite(n)) return 0
  const r = Math.round(n * 100) / 100
  return r === 0 ? 0 : r
}

export interface ParsedShmSlotSpec {
  readonly slotId: string
  readonly expectedGen: bigint
  readonly genQuery: string
}

export const parseCoalesceShmSlotSpec = (raw: string): ParsedShmSlotSpec | null => {
  let rem = raw.trim()
  if (rem.length === 0) return null
  if (rem.startsWith("psionic://shm/")) rem = rem.slice("psionic://shm/".length)
  else if (rem.startsWith("https://appassets.psionic.openagents.com/__shm/")) {
    rem = rem.slice("https://appassets.psionic.openagents.com/__shm/".length)
  }
  const qIdx = rem.indexOf("?")
  const rawSlot = qIdx === -1 ? rem : rem.slice(0, qIdx)
  const rawQuery = qIdx === -1 ? "" : rem.slice(qIdx + 1)
  let slotId = rawSlot
  try {
    slotId = decodeURIComponent(rawSlot)
  } catch (err) {
    void err
  }
  if (slotId.length === 0) return null
  let expectedGen = 0n
  let genQuery = ""
  if (rawQuery.length > 0) {
    const genStr = new URLSearchParams(rawQuery).get("gen")?.trim() ?? ""
    if (/^\d+$/.test(genStr)) {
      expectedGen = BigInt(genStr)
      genQuery = `?gen=${genStr}`
    }
  }
  return { slotId, expectedGen, genQuery }
}

const CLIP_OVERFLOW_RE = /^(auto|scroll|clip|hidden)$/

const computeClippedElementBounds = (el: HTMLElement, vw: number, vh: number) => {
  const rect = el.getBoundingClientRect()
  let clipMinX = Math.max(0, rect.left)
  let clipMinY = Math.max(0, rect.top)
  let clipMaxX = Math.min(vw, rect.right)
  let clipMaxY = Math.min(vh, rect.bottom)
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    let anc: HTMLElement | null = el.parentElement
    while (anc !== null && anc !== document.body && anc !== document.documentElement) {
      try {
        const cs = window.getComputedStyle(anc)
        if (
          CLIP_OVERFLOW_RE.test(cs.overflow) ||
          CLIP_OVERFLOW_RE.test(cs.overflowX) ||
          CLIP_OVERFLOW_RE.test(cs.overflowY)
        ) {
          const ar = anc.getBoundingClientRect()
          clipMinX = Math.max(clipMinX, ar.left)
          clipMinY = Math.max(clipMinY, ar.top)
          clipMaxX = Math.min(clipMaxX, ar.right)
          clipMaxY = Math.min(clipMaxY, ar.bottom)
        }
      } catch (err) {
        void err
      }
      anc = anc.parentElement
    }
  }
  return { rect, clipMinX, clipMinY, clipMaxX, clipMaxY }
}

const dispatchHostNativeUnderlay = (
  payload: GpuUnderlaySyncPayload,
  onBackendResolved: (backend: string, visible: boolean) => void
): boolean => {
  if (typeof window === "undefined") return false
  const win = window as unknown as {
    readonly __OA_MOBILE_BRIDGE__?: {
      readonly invoke?: (
        method: string,
        params: Record<string, unknown>
      ) => Promise<{ readonly gpuBackend?: string; readonly visible?: boolean }>
    }
    readonly webkit?: {
      readonly messageHandlers?: {
        readonly psionicMobile?: { readonly postMessage?: (msg: unknown) => void }
        readonly psionicMobileBridge?: { readonly postMessage?: (msg: unknown) => void }
      }
    }
    readonly psionicMobileAndroid?: { readonly postMessage?: (json: string) => void }
    readonly PsionicAndroidBridge?: { readonly postMessage?: (json: string) => void }
  }
  const wireParams = {
    surfaceId: payload.surfaceId, scene: payload.visible ? payload.scene : "none",
    visible: payload.visible, intensity: payload.intensity, reducedMotion: payload.reducedMotion,
    accentRgb: payload.accentRgb, x: payload.x, y: payload.y, width: payload.width, height: payload.height,
    clipX: payload.clipX, clipY: payload.clipY, clipW: payload.clipW, clipH: payload.clipH, dpr: payload.dpr
  }
  if (win.__OA_MOBILE_BRIDGE__ && typeof win.__OA_MOBILE_BRIDGE__.invoke === "function") {
    void win.__OA_MOBILE_BRIDGE__
      .invoke("gpu.surface.set", wireParams)
      .then((res) => onBackendResolved(res?.gpuBackend ?? "none", res?.visible === true))
      .catch((err) => {
        void err
        onBackendResolved("none", false)
      })
    return true
  }
  const iosHandler =
    win.webkit?.messageHandlers?.psionicMobile ?? win.webkit?.messageHandlers?.psionicMobileBridge
  if (iosHandler && typeof iosHandler.postMessage === "function") {
    try {
      iosHandler.postMessage({
        schema: "oa.psionic.mobile.v1",
        id: `underlay-${payload.surfaceId}-${Date.now()}`,
        method: "gpu.surface.set",
        params: wireParams
      })
      onBackendResolved("metal", payload.visible)
      return true
    } catch (err) {
      void err
    }
  }
  const androidBridge = win.psionicMobileAndroid ?? win.PsionicAndroidBridge
  if (androidBridge && typeof androidBridge.postMessage === "function") {
    try {
      androidBridge.postMessage(
        JSON.stringify({
          schema: "oa.psionic.mobile.v1",
          id: `underlay-${payload.surfaceId}-${Date.now()}`,
          method: "gpu.surface.set",
          params: wireParams
        })
      )
      onBackendResolved("vulkan", payload.visible)
      return true
    } catch (err) {
      void err
    }
  }
  return false
}

let nextSurfaceSeq = 1
let fallbackMicrotaskSeq = 1
const pendingMicrotaskFrames = new Set<number>()

const defaultRequestFrame = (cb: (ts: number) => void): number => {
  if (typeof requestAnimationFrame === "function") {
    return requestAnimationFrame(cb)
  }
  const id = fallbackMicrotaskSeq++
  pendingMicrotaskFrames.add(id)
  queueMicrotask(() => {
    if (!pendingMicrotaskFrames.delete(id)) return
    cb(typeof performance !== "undefined" ? performance.now() : 0)
  })
  return id
}

const defaultCancelFrame = (handle: number): void => {
  if (typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(handle)
    return
  }
  pendingMicrotaskFrames.delete(handle)
}

const querySystemReducedMotion = (): boolean => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false
  }
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches
  } catch (err) {
    void err
    return false
  }
}

const queryDocumentVisible = (): boolean => {
  if (typeof document === "undefined" || typeof document.visibilityState !== "string") {
    return true
  }
  return document.visibilityState !== "hidden"
}

const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.byteLength !== b.byteLength) return false
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export function createGpuSurfaceController<U = Uint8Array>(
  options: GpuSurfaceControllerOptions<U>
): GpuSurfaceControllerHandle<U> {
  const hostEl = options.hostEl ?? null
  const canvas = options.canvas ?? null
  const mode: GpuCanvasMode = options.mode ?? "webgpu"
  let redraw: GpuRedrawPolicy = options.redraw ?? "on-change"
  let maxFps: 30 | 60 | 120 | undefined = options.maxFps
  let minFrameIntervalMs = maxFps !== undefined ? 1000 / maxFps - 0.5 : 0
  let currentPackUniforms = options.packUniforms
  let currentBinarySlotId = options.binarySlotId
  const reqFrame = options.requestFrame ?? defaultRequestFrame
  const cancelFrame = options.cancelFrame ?? defaultCancelFrame
  const surfaceId = options.nativeSurfaceKind ?? `oa-gpu-surface-${nextSurfaceSeq++}`

  const deviceManager =
    options.deviceManager ??
    (canvas !== null || options.shader !== undefined ? getWindowGpuDeviceManager() : undefined)

  let disposed = false
  let started = false
  let reducedMotion = options.reducedMotion ?? querySystemReducedMotion()
  let intersecting = true
  let documentVisible = queryDocumentVisible()
  let status: GpuSurfaceStatus = reducedMotion ? "reduced-motion" : "initializing"
  let nativeUnderlayBackendActive = options.onUnderlaySync !== undefined
  let ignoredGpuErrors = 0

  const rawInitDpr =
    typeof window !== "undefined" && typeof window.devicePixelRatio === "number"
      ? window.devicePixelRatio
      : 1
  let dpr = Number.isFinite(rawInitDpr) && rawInitDpr > 0 ? rawInitDpr : 1
  let widthPhysical = Math.max(1, Math.round((hostEl?.clientWidth || canvas?.width || 200) * dpr))
  let heightPhysical = Math.max(1, Math.round((hostEl?.clientHeight || canvas?.height || 200) * dpr))

  let rafHandle: number | null = null
  let dirty = true
  let frameCount = 0
  let shaderSwapCount = 0
  let originMs: number | null = null
  let lastRenderMs: number | null = null

  let currentShader: CoaxWgslArtifact | undefined = options.shader
  let currentUniforms: U | undefined = options.uniforms
  let currentStorageBytes: Uint8Array | null = null
  let storageDirty = true

  const setStorageBytesFromSource = (src: Float32Array | Uint8Array | ArrayBuffer | undefined): void => {
    if (src === undefined) return
    if (src instanceof ArrayBuffer) {
      currentStorageBytes = new Uint8Array(src)
    } else {
      currentStorageBytes = new Uint8Array(src.buffer, src.byteOffset, src.byteLength)
    }
    storageDirty = true
  }
  setStorageBytesFromSource(options.storageData)

  let themeGlobals: ThemeGpuGlobals = resolveThemeGpuGlobals({
    element: hostEl,
    widthPhysical,
    heightPhysical,
    dpr,
    reducedMotion,
    voiceEnergy: options.voiceEnergy
  })

  // CPU staging buffers (zero per-frame heap allocations during steady-state draws)
  const globalsStagingBuf = new ArrayBuffer(THEME_GPU_GLOBALS_BYTES)
  const globalsStagingView = new DataView(globalsStagingBuf)
  let customStagingBuf = new ArrayBuffer(align16(currentShader?.uniformBytes ?? 32))
  let customStagingView = new DataView(customStagingBuf)
  let lastSubmittedUniformBytes: Uint8Array | null = null
  let compareStagingBuf = new ArrayBuffer(customStagingBuf.byteLength)
  let compareStagingView = new DataView(compareStagingBuf)

  // Per-device-epoch GPU resources
  let gpuCtx: WebGpuCanvasContext | null = null
  let boundDevice: WebGpuDevice | null = null
  let boundEpoch = -1
  let activePipeline: CompiledGpuPipelineEntry | null = null
  let pipelineBuildInFlight = false
  let inFlightShaderWgsl: string | null = null
  let inFlightEpoch = -1
  let pipelineReqSeq = 0
  let globalsGpuBuffer: WebGpuBuffer | null = null
  let customGpuBuffer: WebGpuBuffer | null = null
  let storageGpuBuffer: WebGpuBuffer | null = null
  let storageGpuCapacity = 0
  let activeBindGroup: WebGpuBindGroup | null = null

  const syncDomAttributes = (): void => {
    if (hostEl === null) return
    const gpuActive =
      !reducedMotion &&
      (status === "ready" || (status === "underlay" && nativeUnderlayBackendActive))
    const isPaused = reducedMotion || !intersecting || !documentVisible
    hostEl.setAttribute("data-gpu-redraw", redraw)
    hostEl.setAttribute("data-gpu-status", status)
    hostEl.setAttribute("data-gpu-active", gpuActive ? "true" : "false")
    hostEl.setAttribute("data-gpu-paused", isPaused ? "true" : "false")
    hostEl.setAttribute("data-gpu-frames", String(frameCount))
    hostEl.setAttribute("data-gpu-theme-code", String(themeGlobals.themeCode))
    hostEl.setAttribute("data-gpu-phys-w", String(widthPhysical))
    hostEl.setAttribute("data-gpu-phys-h", String(heightPhysical))
    hostEl.setAttribute("data-gpu-epoch", String(Math.max(0, boundEpoch)))
  }

  const updateStatus = (next: GpuSurfaceStatus): void => {
    if (status === next) {
      syncDomAttributes()
      return
    }
    status = next
    syncDomAttributes()
    options.onStatusChange?.(next)
  }

  const cancelScheduledFrame = (): void => {
    if (rafHandle !== null) {
      cancelFrame(rafHandle)
      rafHandle = null
    }
  }

  const isLoopEligible = (): boolean =>
    !disposed && started && !reducedMotion && intersecting && documentVisible

  const destroyGpuBuffers = (): void => {
    try {
      globalsGpuBuffer?.destroy()
    } catch {
      ignoredGpuErrors += 1
    }
    try {
      customGpuBuffer?.destroy()
    } catch {
      ignoredGpuErrors += 1
    }
    try {
      storageGpuBuffer?.destroy()
    } catch {
      ignoredGpuErrors += 1
    }
    globalsGpuBuffer = null
    customGpuBuffer = null
    storageGpuBuffer = null
    storageGpuCapacity = 0
    activeBindGroup = null
    activePipeline = null
  }

  const syncNativeUnderlay = (): void => {
    if (mode !== "native-underlay" || hostEl === null) return
    const vw = typeof window !== "undefined" ? window.innerWidth || 1 : 1
    const vh = typeof window !== "undefined" ? window.innerHeight || 1 : 1
    const { rect, clipMinX, clipMinY, clipMaxX, clipMaxY } = computeClippedElementBounds(
      hostEl,
      vw,
      vh
    )
    const x = roundCentipx(rect.left)
    const y = roundCentipx(rect.top)
    const width = Math.max(0, roundCentipx(rect.width))
    const height = Math.max(0, roundCentipx(rect.height))
    const clipX = roundCentipx(clipMinX)
    const clipY = roundCentipx(clipMinY)
    const clipW = Math.max(0, roundCentipx(clipMaxX - clipMinX))
    const clipH = Math.max(0, roundCentipx(clipMaxY - clipMinY))
    const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1
    const visible =
      !disposed &&
      !reducedMotion &&
      intersecting &&
      documentVisible &&
      width > 0 &&
      height > 0 &&
      clipW > 0 &&
      clipH > 0

    const payload: GpuUnderlaySyncPayload = {
      surfaceId,
      scene: options.nativeSurfaceKind ?? "backdrop",
      visible,
      intensity: visible ? 1 : 0,
      reducedMotion,
      accentRgb: [
        themeGlobals.accentTint[0],
        themeGlobals.accentTint[1],
        themeGlobals.accentTint[2]
      ],
      x,
      y,
      width,
      height,
      clipX,
      clipY,
      clipW,
      clipH,
      dpr: safeDpr
    }

    hostEl.setAttribute("data-coalesce-underlay", surfaceId)
    options.onUnderlaySync?.(payload)
    const hasHostBridge = dispatchHostNativeUnderlay(payload, (backend, backendVisible) => {
      if (disposed) return
      const supported = backend === "metal" || backend === "vulkan"
      nativeUnderlayBackendActive =
        options.onUnderlaySync !== undefined || (supported && backendVisible)
      if (!reducedMotion) {
        updateStatus(nativeUnderlayBackendActive ? "underlay" : "fallback")
      }
    })
    if (!hasHostBridge && options.onUnderlaySync === undefined) {
      nativeUnderlayBackendActive = false
      if (!reducedMotion) {
        updateStatus("fallback")
      }
    }
  }

  const rebuildBindGroup = (entry: CompiledGpuPipelineEntry): void => {
    const dev = entry.device
    if (globalsGpuBuffer === null) {
      globalsGpuBuffer = dev.createBuffer({
        label: `${entry.shader.moduleId}:globals`,
        size: THEME_GPU_GLOBALS_BYTES,
        usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST
      })
    }

    const neededCustomBytes = align16(entry.shader.uniformBytes || 32)
    if (customStagingBuf.byteLength < neededCustomBytes) {
      customStagingBuf = new ArrayBuffer(neededCustomBytes)
      customStagingView = new DataView(customStagingBuf)
      compareStagingBuf = new ArrayBuffer(neededCustomBytes)
      compareStagingView = new DataView(compareStagingBuf)
      lastSubmittedUniformBytes = null
    }

    const hasBinding1 = entry.bindings.some((b) => b.binding === 1)
    if (hasBinding1 && customGpuBuffer === null) {
      customGpuBuffer = dev.createBuffer({
        label: `${entry.shader.moduleId}:uniforms`,
        size: neededCustomBytes,
        usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST
      })
    }

    const hasBinding2 = entry.bindings.some((b) => b.binding === 2)
    if (hasBinding2) {
      const minBytes = align4(currentStorageBytes?.byteLength ?? 16)
      if (storageGpuBuffer === null || storageGpuCapacity < minBytes) {
        try {
          storageGpuBuffer?.destroy()
        } catch {
          ignoredGpuErrors += 1
        }
        const nextCap = Math.max(64, 1 << Math.ceil(Math.log2(minBytes)))
        storageGpuBuffer = dev.createBuffer({
          label: `${entry.shader.moduleId}:storage`,
          size: nextCap,
          usage: GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST
        })
        storageGpuCapacity = nextCap
        storageDirty = true
      }
    }

    if (entry.bindGroupLayout !== null) {
      const groupEntries: Array<{
        readonly binding: number
        readonly resource: { readonly buffer: WebGpuBuffer }
      }> = []
      for (const b of entry.bindings) {
        if (b.binding === 0 && globalsGpuBuffer !== null) {
          groupEntries.push({ binding: 0, resource: { buffer: globalsGpuBuffer } })
        } else if (b.binding === 1 && customGpuBuffer !== null) {
          groupEntries.push({ binding: 1, resource: { buffer: customGpuBuffer } })
        } else if (b.binding === 2 && storageGpuBuffer !== null) {
          groupEntries.push({ binding: 2, resource: { buffer: storageGpuBuffer } })
        }
      }
      activeBindGroup = dev.createBindGroup({
        label: `${entry.shader.moduleId}:bg0`,
        layout: entry.bindGroupLayout,
        entries: groupEntries
      })
    }
  }

  const ensureWebGpuReady = (): void => {
    if (disposed || reducedMotion || mode === "native-underlay") {
      return
    }
    if (canvas === null) {
      return
    }
    if (currentShader === undefined || deviceManager === undefined || !deviceManager.isSupported()) {
      updateStatus("fallback")
      return
    }
    if (!intersecting || !documentVisible) {
      return
    }
    if (
      activePipeline !== null &&
      activePipeline.epoch === deviceManager.getEpoch() &&
      activePipeline.shader.moduleId === currentShader.moduleId &&
      activePipeline.shader.wgsl === currentShader.wgsl
    ) {
      return
    }
    if (
      pipelineBuildInFlight &&
      inFlightShaderWgsl === currentShader.wgsl &&
      inFlightEpoch === deviceManager.getEpoch()
    ) {
      return
    }

    const reqSeq = ++pipelineReqSeq
    const requestedShader = currentShader
    const requestedEpoch = deviceManager.getEpoch()
    pipelineBuildInFlight = true
    inFlightShaderWgsl = requestedShader.wgsl
    inFlightEpoch = requestedEpoch

    void deviceManager
      .ensurePipeline(requestedShader)
      .then((entry) => {
        if (reqSeq !== pipelineReqSeq) {
          return
        }
        pipelineBuildInFlight = false
        inFlightShaderWgsl = null
        inFlightEpoch = -1
        if (disposed) return

        // If shader changed while awaiting pipeline build, re-run immediately with latest shader
        if (
          currentShader === undefined ||
          currentShader.moduleId !== requestedShader.moduleId ||
          currentShader.wgsl !== requestedShader.wgsl
        ) {
          ensureWebGpuReady()
          return
        }

        if (entry === null) {
          if (deviceManager.getEpoch() !== requestedEpoch) {
            ensureWebGpuReady()
            return
          }
          updateStatus("fallback")
          return
        }

        // Guard against stale pipeline resolving after a subsequent DeviceLost
        if (entry.epoch !== deviceManager.getEpoch()) {
          ensureWebGpuReady()
          return
        }

        if (gpuCtx === null) {
          gpuCtx = options.canvasContextFactory
            ? options.canvasContextFactory(canvas)
            : ((canvas.getContext("webgpu") as unknown as WebGpuCanvasContext | null) ?? null)
        }
        if (gpuCtx === null) {
          updateStatus("fallback")
          return
        }

        if (boundDevice !== entry.device || boundEpoch !== entry.epoch) {
          destroyGpuBuffers()
          gpuCtx.configure({
            device: entry.device,
            format: entry.format,
            alphaMode: "premultiplied"
          })
          boundDevice = entry.device
          boundEpoch = entry.epoch
        }

        const clampedMax = entry.device.limits?.maxTextureDimension2D ?? 8192
        widthPhysical = Math.max(1, Math.min(clampedMax, widthPhysical))
        heightPhysical = Math.max(1, Math.min(clampedMax, heightPhysical))
        if (canvas.width !== widthPhysical) canvas.width = widthPhysical
        if (canvas.height !== heightPhysical) canvas.height = heightPhysical

        activePipeline = entry
        rebuildBindGroup(entry)
        dirty = true
        updateStatus("ready")
        scheduleIfNeeded()
      })
      .catch((err) => {
        void err
        if (reqSeq !== pipelineReqSeq) return
        pipelineBuildInFlight = false
        inFlightShaderWgsl = null
        inFlightEpoch = -1
        if (disposed) return
        if (deviceManager.getEpoch() !== requestedEpoch) {
          ensureWebGpuReady()
          return
        }
        updateStatus("fallback")
      })
  }

  const fetchBinarySlotIfConfigured = (): void => {
    if (!currentBinarySlotId) return
    const parsed = parseCoalesceShmSlotSpec(currentBinarySlotId)
    if (parsed === null) return

    const desktopCoalesce =
      typeof window !== "undefined"
        ? (
            window as unknown as {
              readonly OpenAgentsDesktop?: {
                readonly coalesce?: {
                  readonly readBinarySlot?: (
                    id: string,
                    expectedGen: bigint
                  ) => Promise<{ readonly buffer: ArrayBuffer }>
                }
              }
            }
          ).OpenAgentsDesktop?.coalesce
        : undefined

    const requestedRaw = currentBinarySlotId
    if (desktopCoalesce?.readBinarySlot) {
      void desktopCoalesce
        .readBinarySlot(parsed.slotId, parsed.expectedGen)
        .then((res) => {
          if (!disposed && currentBinarySlotId === requestedRaw) {
            setStorageBytesFromSource(res.buffer)
            markDirty()
          }
        })
        .catch((err) => {
          void err
          ignoredGpuErrors += 1
        })
      return
    }

    const isAndroidAssetHost =
      typeof location !== "undefined" && location.hostname === "appassets.psionic.openagents.com"
    const encodedId = encodeURIComponent(parsed.slotId)
    const url = isAndroidAssetHost
      ? `https://appassets.psionic.openagents.com/__shm/${encodedId}${parsed.genQuery}`
      : `psionic://shm/${encodedId}${parsed.genQuery}`
    void uiFetch(url)
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((buf) => {
        if (buf !== null && !disposed && currentBinarySlotId === requestedRaw) {
          setStorageBytesFromSource(buf)
          markDirty()
        }
      })
      .catch((err) => {
        void err
        ignoredGpuErrors += 1
      })
  }

  const packUniformsIntoView = (u: U | undefined, targetBuf: ArrayBuffer, targetView: DataView): void => {
    new Uint8Array(targetBuf).fill(0)
    if (currentPackUniforms !== undefined && u !== undefined) {
      currentPackUniforms(u, themeGlobals, targetView)
    } else if (u instanceof Uint8Array) {
      const copyLen = Math.min(u.byteLength, targetBuf.byteLength)
      new Uint8Array(targetBuf).set(u.subarray(0, copyLen))
    } else if (ArrayBuffer.isView(u)) {
      const viewBytes = new Uint8Array(
        u.buffer,
        u.byteOffset,
        Math.min(u.byteLength, targetBuf.byteLength)
      )
      new Uint8Array(targetBuf).set(viewBytes)
    }
  }

  const executeFrame = (timestampMs: number): void => {
    if (!isLoopEligible()) return

    if (
      redraw === "animated" &&
      minFrameIntervalMs > 0 &&
      lastRenderMs !== null &&
      timestampMs - lastRenderMs < minFrameIntervalMs
    ) {
      scheduleIfNeeded()
      return
    }

    if (originMs === null) originMs = timestampMs
    const deltaSec =
      lastRenderMs === null ? 0 : Math.max(0, Math.min(0.25, (timestampMs - lastRenderMs) / 1000))
    const timeSec = Math.max(0, (timestampMs - originMs) / 1000)
    lastRenderMs = timestampMs

    themeGlobals = {
      ...themeGlobals,
      widthPhysical,
      heightPhysical,
      dpr,
      timeSec,
      deltaSec,
      reducedMotion
    }

    if (activePipeline !== null && gpuCtx !== null && globalsGpuBuffer !== null) {
      const entry = activePipeline
      const dev = entry.device
      if (deviceManager !== undefined && entry.epoch !== deviceManager.getEpoch()) {
        destroyGpuBuffers()
        ensureWebGpuReady()
        return
      }

      packThemeGpuGlobals(themeGlobals, globalsStagingView, 0)
      dev.queue.writeBuffer(globalsGpuBuffer, 0, globalsStagingBuf, 0, THEME_GPU_GLOBALS_BYTES)

      if (customGpuBuffer !== null) {
        packUniformsIntoView(currentUniforms, customStagingBuf, customStagingView)
        if (
          lastSubmittedUniformBytes === null ||
          lastSubmittedUniformBytes.byteLength !== customStagingBuf.byteLength
        ) {
          lastSubmittedUniformBytes = new Uint8Array(customStagingBuf.byteLength)
        }
        lastSubmittedUniformBytes.set(new Uint8Array(customStagingBuf))
        dev.queue.writeBuffer(customGpuBuffer, 0, customStagingBuf, 0, customStagingBuf.byteLength)
      }

      if (storageGpuBuffer !== null && storageDirty) {
        if (currentStorageBytes !== null && currentStorageBytes.byteLength > storageGpuCapacity) {
          rebuildBindGroup(entry)
        }
        if (currentStorageBytes !== null && currentStorageBytes.byteLength > 0 && storageGpuBuffer !== null) {
          const alignedBytes = Math.floor(currentStorageBytes.byteLength / 4) * 4
          if (alignedBytes > 0) {
            dev.queue.writeBuffer(storageGpuBuffer, 0, currentStorageBytes, 0, alignedBytes)
          }
        }
        storageDirty = false
      }

      if (typeof dev.createCommandEncoder === "function" && activeBindGroup !== null) {
        try {
          const colorView = gpuCtx.getCurrentTexture().createView()
          const encoder = dev.createCommandEncoder({ label: `${entry.shader.moduleId}:frame` })
          const pass = encoder.beginRenderPass({
            colorAttachments: [
              {
                view: colorView,
                clearValue: { r: 0, g: 0, b: 0, a: 0 },
                loadOp: "clear",
                storeOp: "store"
              }
            ]
          })
          pass.setViewport?.(0, 0, widthPhysical, heightPhysical, 0, 1)
          pass.setScissorRect?.(0, 0, widthPhysical, heightPhysical)
          pass.setPipeline(entry.pipeline)
          pass.setBindGroup(0, activeBindGroup)
          pass.draw(3, 1, 0, 0)
          pass.end()
          dev.queue.submit([encoder.finish()])
        } catch {
          ignoredGpuErrors += 1
        }
      }
    }

    dirty = false
    const idx = frameCount
    frameCount += 1
    syncDomAttributes()
    options.onFrame?.({
      timestampMs,
      timeSec,
      deltaSec,
      frameIndex: idx,
      globals: themeGlobals
    })

    if (redraw === "animated") {
      scheduleIfNeeded()
    }
  }

  function scheduleIfNeeded(): void {
    if (!isLoopEligible()) {
      cancelScheduledFrame()
      return
    }
    if (redraw === "on-change" && !dirty) {
      return
    }
    if (rafHandle !== null) {
      return
    }
    rafHandle = reqFrame((ts) => {
      rafHandle = null
      executeFrame(ts)
    })
  }

  const markDirty = (): void => {
    if (disposed) return
    dirty = true
    lastSubmittedUniformBytes = null
    if (reducedMotion) {
      syncDomAttributes()
      return
    }
    ensureWebGpuReady()
    scheduleIfNeeded()
  }

  const applyReducedMotion = (nextReduced: boolean): void => {
    if (reducedMotion === nextReduced && status !== "initializing") return
    reducedMotion = nextReduced
    themeGlobals = resolveThemeGpuGlobals({
      element: hostEl,
      widthPhysical,
      heightPhysical,
      dpr,
      reducedMotion,
      voiceEnergy: options.voiceEnergy
    })
    if (reducedMotion) {
      cancelScheduledFrame()
      updateStatus("reduced-motion")
      syncNativeUnderlay()
      return
    }
    lastRenderMs = null
    if (mode === "native-underlay") {
      updateStatus(nativeUnderlayBackendActive ? "underlay" : "fallback")
      syncNativeUnderlay()
      return
    }
    if (activePipeline !== null) {
      updateStatus("ready")
    } else if (canvas === null && options.onFrame !== undefined) {
      updateStatus("ready")
    } else if (canvas !== null && currentShader !== undefined) {
      updateStatus("initializing")
      ensureWebGpuReady()
    } else {
      updateStatus("fallback")
    }
    dirty = true
    scheduleIfNeeded()
  }

  const setIntersecting = (nextIntersecting: boolean): void => {
    if (disposed) return
    intersecting = nextIntersecting
    if (!intersecting) {
      cancelScheduledFrame()
      syncDomAttributes()
      syncNativeUnderlay()
      return
    }
    lastRenderMs = null
    dirty = true
    syncDomAttributes()
    syncNativeUnderlay()
    ensureWebGpuReady()
    scheduleIfNeeded()
  }

  const setDocumentVisible = (nextDocVisible: boolean): void => {
    if (disposed) return
    documentVisible = nextDocVisible
    if (!documentVisible) {
      cancelScheduledFrame()
      syncDomAttributes()
      syncNativeUnderlay()
      return
    }
    lastRenderMs = null
    dirty = true
    syncDomAttributes()
    syncNativeUnderlay()
    ensureWebGpuReady()
    scheduleIfNeeded()
  }

  const setRedraw = (nextRedraw: GpuRedrawPolicy): void => {
    if (disposed || redraw === nextRedraw) {
      syncDomAttributes()
      return
    }
    redraw = nextRedraw
    syncDomAttributes()
    if (redraw === "animated") {
      lastRenderMs = null
      markDirty()
    } else if (!dirty) {
      cancelScheduledFrame()
    }
  }

  const setMaxFps = (nextMaxFps: 30 | 60 | 120 | undefined): void => {
    if (disposed || maxFps === nextMaxFps) return
    maxFps = nextMaxFps
    minFrameIntervalMs = maxFps !== undefined ? 1000 / maxFps - 0.5 : 0
    if (redraw === "animated") {
      scheduleIfNeeded()
    }
  }

  const resizePhysical = (nextW: number, nextH: number, nextDpr?: number): void => {
    if (disposed) return
    if (nextDpr !== undefined && Number.isFinite(nextDpr) && nextDpr > 0) {
      dpr = nextDpr
    }
    const maxDim = boundDevice?.limits?.maxTextureDimension2D ?? 8192
    const w = Math.max(1, Math.min(maxDim, Math.round(nextW)))
    const h = Math.max(1, Math.min(maxDim, Math.round(nextH)))
    if (w === widthPhysical && h === heightPhysical && canvas?.width === w && canvas?.height === h) {
      return
    }
    widthPhysical = w
    heightPhysical = h
    if (canvas !== null) {
      canvas.width = w
      canvas.height = h
    }
    themeGlobals = {
      ...themeGlobals,
      widthPhysical: w,
      heightPhysical: h,
      dpr
    }
    syncNativeUnderlay()
    markDirty()
  }

  // ---- Wire DOM observers & subscriptions when mounted in browser ----

  const unsubTheme = subscribeThemeGpuGlobals(
    (nextThemeGlobals) => {
      themeGlobals = {
        ...nextThemeGlobals,
        widthPhysical,
        heightPhysical,
        dpr,
        reducedMotion
      }
      syncNativeUnderlay()
      markDirty()
    },
    { element: hostEl, voiceEnergy: options.voiceEnergy }
  )

  const unsubDevice =
    deviceManager?.subscribe((event) => {
      if (disposed) return
      if (event._tag === "DeviceLost") {
        boundDevice = null
        pipelineBuildInFlight = false
        inFlightShaderWgsl = null
        inFlightEpoch = -1
        destroyGpuBuffers()
        // Only wake GPU immediately if surface is currently visible & intersecting (`R6` #6)
        if (!reducedMotion && intersecting && documentVisible) {
          ensureWebGpuReady()
        } else {
          syncDomAttributes()
        }
      } else if (event._tag === "ShaderUpdated") {
        if (currentShader && event.moduleId === currentShader.moduleId) {
          currentShader = event.shader
          shaderSwapCount += 1
          pipelineBuildInFlight = false
          inFlightShaderWgsl = null
          inFlightEpoch = -1
          destroyGpuBuffers()
          if (!reducedMotion && intersecting && documentVisible) {
            ensureWebGpuReady()
          }
          markDirty()
        }
      }
    }) ?? null

  let resizeObserver: ResizeObserver | null = null
  if (hostEl !== null && typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (!entry) return
      const nextDpr =
        typeof window !== "undefined" &&
        typeof window.devicePixelRatio === "number" &&
        Number.isFinite(window.devicePixelRatio) &&
        window.devicePixelRatio > 0
          ? window.devicePixelRatio
          : dpr
      const dpBox = (
        entry as unknown as {
          readonly devicePixelContentBoxSize?: ReadonlyArray<{
            readonly inlineSize: number
            readonly blockSize: number
          }>
        }
      ).devicePixelContentBoxSize?.[0]
      const cr = entry.contentRect
      if (
        dpBox &&
        dpBox.inlineSize > 0 &&
        dpBox.blockSize > 0 &&
        (cr.width <= 0 || Math.abs(dpBox.inlineSize - cr.width * nextDpr) <= 2)
      ) {
        resizePhysical(dpBox.inlineSize, dpBox.blockSize, nextDpr)
      } else if (cr.width > 0 && cr.height > 0) {
        resizePhysical(cr.width * nextDpr, cr.height * nextDpr, nextDpr)
      }
    })
    try {
      resizeObserver.observe(hostEl, { box: "device-pixel-content-box" })
    } catch {
      resizeObserver.observe(hostEl)
    }
  }

  let intersectionObserver: IntersectionObserver | null = null
  if (hostEl !== null && typeof IntersectionObserver !== "undefined") {
    intersectionObserver = new IntersectionObserver(
      (entries) => {
        const latest = entries[entries.length - 1]
        if (latest !== undefined) {
          setIntersecting(latest.isIntersecting)
        }
      },
      { threshold: 0 }
    )
    intersectionObserver.observe(hostEl)
  }

  let unsubVisibility: (() => void) | null = null
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    const onVisChange = () => {
      setDocumentVisible(document.visibilityState !== "hidden")
    }
    document.addEventListener("visibilitychange", onVisChange)
    unsubVisibility = () => {
      document.removeEventListener("visibilitychange", onVisChange)
    }
  }

  let unsubMediaQuery: (() => void) | null = null
  if (
    options.reducedMotion === undefined &&
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function"
  ) {
    try {
      const mql = window.matchMedia("(prefers-reduced-motion: reduce)")
      const onMediaChange = (ev: MediaQueryListEvent) => {
        applyReducedMotion(ev.matches)
      }
      if (typeof mql.addEventListener === "function") {
        mql.addEventListener("change", onMediaChange)
        unsubMediaQuery = () => mql.removeEventListener("change", onMediaChange)
      }
    } catch {
      ignoredGpuErrors += 1
    }
  }

  let unsubScroll: (() => void) | null = null
  if (mode === "native-underlay" && typeof window !== "undefined" && typeof window.addEventListener === "function") {
    const onScroll = () => syncNativeUnderlay()
    window.addEventListener("scroll", onScroll, { passive: true, capture: true })
    unsubScroll = () => window.removeEventListener("scroll", onScroll, { capture: true })
  }

  const start = (): void => {
    if (disposed || started) return
    started = true
    if (reducedMotion) {
      updateStatus("reduced-motion")
      syncNativeUnderlay()
      return
    }
    if (mode === "native-underlay") {
      updateStatus(nativeUnderlayBackendActive ? "underlay" : "fallback")
      syncNativeUnderlay()
      return
    }
    if (currentBinarySlotId) {
      fetchBinarySlotIfConfigured()
    }
    if (canvas !== null && currentShader !== undefined) {
      ensureWebGpuReady()
    } else if (canvas === null && options.onFrame !== undefined) {
      updateStatus("ready")
    } else {
      updateStatus("fallback")
    }
    dirty = true
    scheduleIfNeeded()
  }

  const stop = (): void => {
    started = false
    cancelScheduledFrame()
    syncDomAttributes()
  }

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    started = false
    pipelineReqSeq += 1
    pipelineBuildInFlight = false
    cancelScheduledFrame()
    unsubTheme()
    unsubDevice?.()
    resizeObserver?.disconnect()
    intersectionObserver?.disconnect()
    unsubVisibility?.()
    unsubMediaQuery?.()
    unsubScroll?.()
    if (mode === "native-underlay" && hostEl !== null) {
      const teardownPayload: GpuUnderlaySyncPayload = {
        surfaceId, scene: options.nativeSurfaceKind ?? "backdrop", visible: false, intensity: 0,
        reducedMotion, accentRgb: [0, 0, 0], x: 0, y: 0, width: 0, height: 0,
        clipX: 0, clipY: 0, clipW: 0, clipH: 0, dpr: Number.isFinite(dpr) && dpr > 0 ? dpr : 1
      }
      options.onUnderlaySync?.(teardownPayload)
      dispatchHostNativeUnderlay(teardownPayload, () => {})
    }
    destroyGpuBuffers()
    try {
      gpuCtx?.unconfigure?.()
    } catch {
      ignoredGpuErrors += 1
    }
    gpuCtx = null
    status = "disposed"
    syncDomAttributes()
    void ignoredGpuErrors
  }

  start()

  return {
    get reducedMotionFallbackActive() { return reducedMotion },
    get status() { return status },
    get frameCount() { return frameCount },
    start, stop, markDirty,
    setIntersecting, onIntersectionChange: setIntersecting, setVisible: setIntersecting,
    setDocumentVisible, onVisibilityChange: setDocumentVisible, setReducedMotion: applyReducedMotion,
    setRedraw, setMaxFps,
    setPackUniforms: (nextPack) => {
      if (currentPackUniforms === nextPack) return
      currentPackUniforms = nextPack
      lastSubmittedUniformBytes = null
      markDirty()
    },
    setBinarySlotId: (nextSlotId) => {
      if (currentBinarySlotId === nextSlotId) return
      currentBinarySlotId = nextSlotId
      if (currentBinarySlotId) {
        fetchBinarySlotIfConfigured()
      }
    },
    setUniforms: (nextUniforms: U) => {
      if (
        redraw === "on-change" &&
        lastSubmittedUniformBytes !== null &&
        lastSubmittedUniformBytes.byteLength === compareStagingBuf.byteLength
      ) {
        packUniformsIntoView(nextUniforms, compareStagingBuf, compareStagingView)
        if (bytesEqual(new Uint8Array(compareStagingBuf), lastSubmittedUniformBytes)) {
          currentUniforms = nextUniforms
          return
        }
      }
      currentUniforms = nextUniforms
      markDirty()
    },
    setStorageData: (data: Float32Array | Uint8Array | ArrayBuffer) => {
      setStorageBytesFromSource(data)
      markDirty()
    },
    setShader: (nextShader: CoaxWgslArtifact) => {
      if (
        currentShader !== undefined &&
        currentShader.moduleId === nextShader.moduleId &&
        currentShader.wgsl === nextShader.wgsl &&
        currentShader.uniformBytes === nextShader.uniformBytes
      ) {
        return
      }
      currentShader = nextShader
      shaderSwapCount += 1
      pipelineBuildInFlight = false
      inFlightShaderWgsl = null
      inFlightEpoch = -1
      destroyGpuBuffers()
      ensureWebGpuReady()
      markDirty()
    },
    resizePhysical,
    snapshot: (): GpuSurfaceSnapshot => ({
      status, reducedMotionFallbackActive: reducedMotion,
      paused: reducedMotion || !intersecting || !documentVisible,
      intersecting, documentVisible, widthPhysical, heightPhysical, dpr,
      frameCount, themeCode: themeGlobals.themeCode,
      deviceEpoch: Math.max(0, boundEpoch), shaderSwapCount
    }),
    dispose, destroy: dispose
  }
}

export const makeGpuSurfaceController = createGpuSurfaceController
export const GpuSurfaceController = createGpuSurfaceController

const MOUNTED_GPU_CONTROLLER_SYM = Symbol.for("@openagentsinc/ui/MountedGpuSurfaceController")

export const attachMountedGpuSurfaceController = (
  hostEl: HTMLElement | null,
  controller: GpuSurfaceControllerHandle<unknown> | null
): void => {
  if (hostEl === null) return
  const rec = hostEl as unknown as Record<symbol, GpuSurfaceControllerHandle<unknown> | undefined>
  if (controller === null) {
    delete rec[MOUNTED_GPU_CONTROLLER_SYM]
  } else {
    rec[MOUNTED_GPU_CONTROLLER_SYM] = controller
  }
}

export const getMountedGpuSurfaceController = (
  el: Element | null | undefined
): GpuSurfaceControllerHandle<unknown> | undefined => {
  if (!el) return undefined
  const target = el.classList.contains("oa-gpu-canvas") ? el : el.querySelector(".oa-gpu-canvas")
  if (!target) return undefined
  return (target as unknown as Record<symbol, GpuSurfaceControllerHandle<unknown> | undefined>)[
    MOUNTED_GPU_CONTROLLER_SYM
  ]
}
