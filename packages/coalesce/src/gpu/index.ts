/**
 * Coalesce Browser GPU Fallback Surface (`CWGL` v1).
 *
 * Exports the compact little-endian `"CWGL"` v1 WebGL2 binary command encoder
 * (`CwglBuf`), zero-dependency runner (`createCwglRunner`), and optional WebGL2
 * fallback acquisition helper for environments without WebGPU.
 */
export * from "./cwglEncoder.js"
export * from "./cwglRunner.js"

import { type CwglRunner, createCwglRunner } from "./cwglRunner.js"

export type CoalesceWebGpuBackendKind = "webgpu" | "webgl2-cwgl" | "none"

export interface CoalesceCwglFallbackCanvasLike {
  getContext(
    contextId: "webgl2",
    options?: WebGLContextAttributes
  ): WebGL2RenderingContext | null
}

/** Returns `true` when `navigator.gpu` is exposed in the current runtime. */
export function isCoalesceWebGpuAvailable(): boolean {
  const nav = (globalThis as { navigator?: { gpu?: unknown } }).navigator
  return nav !== undefined && nav.gpu !== undefined && nav.gpu !== null
}

/**
 * Attempts to initialize an optional `"CWGL"` v1 WebGL2 fallback runner for a canvas.
 * Returns `null` when WebGL2 is unavailable (e.g. SSR or headless without GL).
 */
export function createCwglFallbackRenderer(
  canvas: CoalesceCwglFallbackCanvasLike,
  attributes?: WebGLContextAttributes | undefined
): CwglRunner | null {
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
    ...attributes
  })
  if (!gl) return null
  return createCwglRunner(gl)
}

/**
 * Selects `"webgpu"` when available (unless `preferWebGl2Fallback` is forced),
 * otherwise falls back to `"webgl2-cwgl"` when `canvas` supports WebGL2, else `"none"`.
 */
export function resolveCoalesceWebGpuFallback(
  canvas: CoalesceCwglFallbackCanvasLike | null,
  options?: { readonly preferWebGl2Fallback?: boolean | undefined } | undefined
): { readonly backend: CoalesceWebGpuBackendKind; readonly runner: CwglRunner | null } {
  if (!options?.preferWebGl2Fallback && isCoalesceWebGpuAvailable()) {
    return { backend: "webgpu", runner: null }
  }
  if (canvas !== null) {
    const runner = createCwglFallbackRenderer(canvas)
    if (runner !== null) {
      return { backend: "webgl2-cwgl", runner }
    }
  }
  return { backend: "none", runner: null }
}
