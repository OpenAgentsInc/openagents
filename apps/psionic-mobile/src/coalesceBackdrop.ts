import { invokeMobileBridgeRpc } from "./bridge.ts"

const PAIR_BACKDROP_SURFACE_ID = "pair-backdrop"
// Matches `[data-color-theme="psionic"]` `--oa-arcade-tint` / `--oa-sem-info`
const PSIONIC_THEME_BLUE_RGB: readonly [number, number, number] = [0.420, 0.765, 0.847]

export type CoalesceUnderlayScene =
  | "none"
  | "psionic-pair"
  | "psionic.visionPreview"
  | "worlds.viewport"
  | "backdrop"

export interface CoalesceUnderlayRect {
  readonly surfaceId: string
  readonly scene: CoalesceUnderlayScene
  readonly visible: boolean
  readonly intensity?: number | undefined
  readonly reducedMotion?: boolean | undefined
  readonly accentRgb?: readonly [number, number, number] | undefined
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

export interface BindCoalesceUnderlayOptions {
  readonly surfaceId: string
  readonly scene?: CoalesceUnderlayScene | undefined
  readonly clipContainer?: Element | null | undefined
  readonly intensity?: number | undefined
  readonly accentRgb?: readonly [number, number, number] | undefined
}

let lastRequestedVisible: boolean | undefined
const activeSurfaceSeq = new Map<string, number>()

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

function isSupportedUnderlayBackend(backend: string | undefined): boolean {
  return backend === "metal" || backend === "vulkan"
}

function setUnderlayAttribute(active: boolean, backend?: string | undefined): void {
  if (typeof document === "undefined" || !document.documentElement) return
  if (active) {
    document.documentElement.dataset.coalesceUnderlay = "active"
    if (backend) {
      document.documentElement.dataset.coalesceGpuBackend = backend
    }
  } else {
    delete document.documentElement.dataset.coalesceUnderlay
    delete document.documentElement.dataset.coalesceGpuBackend
  }
}

function roundCentipx(v: number): number {
  if (!Number.isFinite(v)) return 0
  const r = Math.round(v * 100) / 100
  return r === 0 ? 0 : r
}

/**
 * Computes the logical viewport rect and hardware scissor intersection rect (`clipX..clipH`)
 * for a transparent punch-through DOM region inside an optional scrollable container.
 */
export function computeElementUnderlayRect(
  element: Element,
  options?: {
    readonly surfaceId?: string | undefined
    readonly scene?: CoalesceUnderlayScene | undefined
    readonly clipContainer?: Element | null | undefined
    readonly intensity?: number | undefined
    readonly accentRgb?: readonly [number, number, number] | undefined
  }
): CoalesceUnderlayRect {
  const rect = element.getBoundingClientRect()
  const rawVw = typeof window !== "undefined" ? window.innerWidth : 1
  const rawVh = typeof window !== "undefined" ? window.innerHeight : 1
  const vw = typeof rawVw === "number" && Number.isFinite(rawVw) && rawVw > 0 ? Math.max(1, rawVw) : 1
  const vh = typeof rawVh === "number" && Number.isFinite(rawVh) && rawVh > 0 ? Math.max(1, rawVh) : 1
  const rawDpr = typeof window !== "undefined" ? window.devicePixelRatio : 1
  const dpr =
    typeof rawDpr === "number" && Number.isFinite(rawDpr) && rawDpr > 0
      ? Math.max(1, rawDpr)
      : 1

  let clipLeft = Math.max(0, rect.left)
  let clipTop = Math.max(0, rect.top)
  let clipRight = Math.min(vw, rect.right)
  let clipBottom = Math.min(vh, rect.bottom)

  if (options?.clipContainer) {
    const cr = options.clipContainer.getBoundingClientRect()
    clipLeft = Math.max(clipLeft, cr.left)
    clipTop = Math.max(clipTop, cr.top)
    clipRight = Math.min(clipRight, cr.right)
    clipBottom = Math.min(clipBottom, cr.bottom)
  }

  const rawClipW = Math.max(0, clipRight - clipLeft)
  const rawClipH = Math.max(0, clipBottom - clipTop)
  const roundedWidth = Math.max(0, roundCentipx(rect.width))
  const roundedHeight = Math.max(0, roundCentipx(rect.height))
  const roundedClipW = Math.max(0, roundCentipx(rawClipW))
  const roundedClipH = Math.max(0, roundCentipx(rawClipH))

  const docVisible =
    typeof document === "undefined" ? true : document.visibilityState !== "hidden"
  const scene: CoalesceUnderlayScene = options?.scene ?? "psionic-pair"
  const visible =
    docVisible &&
    scene !== "none" &&
    roundedWidth > 0 &&
    roundedHeight > 0 &&
    roundedClipW > 0 &&
    roundedClipH > 0

  return {
    surfaceId: options?.surfaceId ?? "underlay-viewport",
    scene: visible ? scene : "none",
    visible,
    intensity: options?.intensity ?? 1.0,
    reducedMotion: prefersReducedMotion(),
    accentRgb: options?.accentRgb ?? PSIONIC_THEME_BLUE_RGB,
    x: roundCentipx(rect.left),
    y: roundCentipx(rect.top),
    width: roundedWidth,
    height: roundedHeight,
    clipX: roundCentipx(clipLeft),
    clipY: roundCentipx(clipTop),
    clipW: roundedClipW,
    clipH: roundedClipH,
    dpr
  }
}

/**
 * Sends a generalized `gpu.surface.set` scissor/bounds update to iOS (`CAMetalLayer`)
 * or Android (`SurfaceView` + Vulkan `1.1+`).
 */
export function syncCoalesceUnderlaySurface(rect: CoalesceUnderlayRect): void {
  const nextSeq = (activeSurfaceSeq.get(rect.surfaceId) ?? 0) + 1
  activeSurfaceSeq.set(rect.surfaceId, nextSeq)

  if (!rect.visible) {
    setUnderlayAttribute(false)
  }

  const wireVisible = rect.visible && rect.width > 0 && rect.height > 0 && rect.clipW > 0 && rect.clipH > 0
  void invokeMobileBridgeRpc("gpu.surface.set", {
    surfaceId: rect.surfaceId,
    scene: wireVisible ? rect.scene : "none",
    visible: wireVisible,
    intensity: rect.intensity ?? 1.0,
    reducedMotion: rect.reducedMotion ?? prefersReducedMotion(),
    accentRgb: rect.accentRgb ?? PSIONIC_THEME_BLUE_RGB,
    x: roundCentipx(rect.x),
    y: roundCentipx(rect.y),
    width: rect.width,
    height: rect.height,
    clipX: rect.clipX,
    clipY: rect.clipY,
    clipW: rect.clipW,
    clipH: rect.clipH,
    dpr: Number.isFinite(rect.dpr) && rect.dpr > 0 ? Math.max(1, rect.dpr) : 1
  })
    .then((res) => {
      if (activeSurfaceSeq.get(rect.surfaceId) !== nextSeq) return
      const active = isSupportedUnderlayBackend(res.gpuBackend) && res.visible === true
      setUnderlayAttribute(active, res.gpuBackend)
    })
    .catch(() => {
      if (activeSurfaceSeq.get(rect.surfaceId) !== nextSeq) return
      setUnderlayAttribute(false)
    })
}

/**
 * Binds a DOM punch-through element to Tier-2 native underlay scissor clipping across
 * `ResizeObserver`, scroll containers, and `visibilitychange`, halting GPU submission on dispose.
 */
export function bindCoalesceUnderlayElement(
  element: HTMLElement,
  options: BindCoalesceUnderlayOptions
): () => void {
  let disposed = false

  const pushRect = (): void => {
    if (disposed) return
    const next = computeElementUnderlayRect(element, options)
    syncCoalesceUnderlaySurface(next)
  }

  let ro: ResizeObserver | null = null
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(pushRect)
    ro.observe(element)
    if (options.clipContainer) {
      ro.observe(options.clipContainer)
    }
  }

  if (typeof window !== "undefined") {
    window.addEventListener("scroll", pushRect, { capture: true, passive: true })
    window.addEventListener("resize", pushRect, { passive: true })
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", pushRect)
  }

  pushRect()

  return () => {
    if (disposed) return
    disposed = true
    ro?.disconnect()
    if (typeof window !== "undefined") {
      window.removeEventListener("scroll", pushRect, { capture: true })
      window.removeEventListener("resize", pushRect)
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", pushRect)
    }
    syncCoalesceUnderlaySurface({
      surfaceId: options.surfaceId,
      scene: "none",
      visible: false,
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      clipX: 0,
      clipY: 0,
      clipW: 0,
      clipH: 0,
      dpr: 1
    })
  }
}

/**
 * Synchronizes the Coalesce Tier-2 native GPU underlay (`CAMetalLayer` on iOS,
 * `SurfaceView` + Vulkan `1.1+` on Android) with the Pair / Login screen lifecycle.
 */
export function syncCoalescePairBackdrop(visible: boolean): void {
  if (lastRequestedVisible === visible) return
  lastRequestedVisible = visible

  if (!visible) {
    setUnderlayAttribute(false)
  }

  void invokeMobileBridgeRpc("gpu.surface.set", {
    surfaceId: PAIR_BACKDROP_SURFACE_ID,
    scene: visible ? "psionic-pair" : "none",
    visible,
    intensity: 1.0,
    reducedMotion: prefersReducedMotion(),
    accentRgb: PSIONIC_THEME_BLUE_RGB
  })
    .then((res) => {
      if (lastRequestedVisible !== visible) return
      const active = isSupportedUnderlayBackend(res.gpuBackend) && res.visible === true
      setUnderlayAttribute(active, res.gpuBackend)
    })
    .catch(() => {
      if (lastRequestedVisible !== visible) return
      setUnderlayAttribute(false)
    })
}

export function resetCoalescePairBackdropForTests(): void {
  lastRequestedVisible = undefined
  activeSurfaceSeq.clear()
  setUnderlayAttribute(false)
}
