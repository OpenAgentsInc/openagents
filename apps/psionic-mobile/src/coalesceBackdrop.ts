import { invokeMobileBridgeRpc } from "./bridge.ts"

const PAIR_BACKDROP_SURFACE_ID = "pair-backdrop"
// Matches `[data-color-theme="psionic"]` `--oa-arcade-tint` / `--oa-sem-info`: #6bc3d8
const PSIONIC_THEME_BLUE_RGB: readonly [number, number, number] = [0.420, 0.765, 0.847]

let lastRequestedVisible: boolean | undefined

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

function setUnderlayAttribute(active: boolean): void {
  if (typeof document === "undefined" || !document.documentElement) return
  if (active) {
    document.documentElement.dataset.coalesceUnderlay = "active"
  } else {
    delete document.documentElement.dataset.coalesceUnderlay
  }
}

/**
 * Synchronizes the Coalesce Tier-2 native GPU underlay (`MTKView` behind
 * transparent `WKWebView` on iOS) with the Pair / Login screen lifecycle.
 *
 * Idempotent: redundant calls with the same visibility state are skipped.
 * Safe on Web/Android: non-Metal hosts reply `gpuBackend: "none"` and leave
 * the opaque Darklit fallback untouched.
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
      // Ignore stale responses if visibility flipped while RPC was in flight.
      if (lastRequestedVisible !== visible) return
      setUnderlayAttribute(res.gpuBackend === "metal" && res.visible === true)
    })
    .catch(() => {
      if (lastRequestedVisible !== visible) return
      setUnderlayAttribute(false)
    })
}

export function resetCoalescePairBackdropForTests(): void {
  lastRequestedVisible = undefined
  setUnderlayAttribute(false)
}
