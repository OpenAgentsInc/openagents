/**
 * Theme-resolved Canvas2D static fallback for `GpuGraphLayer` when WebGPU is
 * unavailable or `prefers-reduced-motion: reduce` is active (`#15056`).
 */
import { GRAPH_INSTANCE_FLOATS } from "./GpuGraphPacker.ts"
import type { RgbaTuple, ThemeGpuGlobals } from "./ThemeUniforms.ts"

const rgbaCss = (rgba: RgbaTuple, alphaScale = 1): string => {
  const r = Math.round(Math.max(0, Math.min(1, rgba[0])) * 255)
  const g = Math.round(Math.max(0, Math.min(1, rgba[1])) * 255)
  const b = Math.round(Math.max(0, Math.min(1, rgba[2])) * 255)
  const a = Math.max(0, Math.min(1, rgba[3] * alphaScale))
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`
}

const resolveToneRgba = (g: ThemeGpuGlobals, toneCode: number): RgbaTuple => {
  const code = Math.round(toneCode)
  if (code <= 0) {
    return [g.inkMuted[0], g.inkMuted[1], g.inkMuted[2], 0.44]
  }
  if (code === 1) {
    return [g.inkMuted[0], g.inkMuted[1], g.inkMuted[2], 0.78]
  }
  if (code === 2) return g.inkPrimary
  if (code === 3) return g.accentTint
  if (code === 4) return g.semOk
  if (code === 5) return g.semAlert
  if (code === 6) return g.semWarn
  return g.semInfo
}

export const drawGraphCanvas2dFallback = (
  ctx: CanvasRenderingContext2D,
  instances: Float32Array,
  instanceCount: number,
  globals: ThemeGpuGlobals,
  viewW: number,
  viewH: number,
  scrollX: number,
  scrollY: number,
  dpr: number
): void => {
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, viewW * dpr, viewH * dpr)
  ctx.scale(dpr, dpr)
  ctx.translate(-scrollX, -scrollY)

  const minVisX = scrollX - 48
  const minVisY = scrollY - 48
  const maxVisX = scrollX + viewW + 48
  const maxVisY = scrollY + viewH + 48

  for (let i = 0; i < instanceCount; i += 1) {
    const base = i * GRAPH_INSTANCE_FLOATS
    const p0x = instances[base + 0] ?? 0
    const p0y = instances[base + 1] ?? 0
    const p0z = instances[base + 2] ?? 0
    const p0w = instances[base + 3] ?? 0
    const p1x = instances[base + 4] ?? 0
    const p1y = instances[base + 5] ?? 0
    const p1z = instances[base + 6] ?? 0
    const p1w = instances[base + 7] ?? 0
    const kind = Math.round(instances[base + 8] ?? 0)
    const toneCode = instances[base + 9] ?? 0
    const rawSw = instances[base + 10] ?? 1
    const dim = instances[base + 11] ?? 1
    if (dim <= 0.001) continue

    const sw = rawSw >= 20 ? rawSw - 20 : rawSw >= 10 ? rawSw - 10 : rawSw
    const tone = resolveToneRgba(globals, toneCode)

    if (kind === 0) {
      const bx0 = Math.min(p0x, p0z, p1x, p1z)
      const bx1 = Math.max(p0x, p0z, p1x, p1z)
      const by0 = Math.min(p0y, p0w, p1y, p1w)
      const by1 = Math.max(p0y, p0w, p1y, p1w)
      if (bx1 < minVisX || bx0 > maxVisX || by1 < minVisY || by0 > maxVisY) continue
      ctx.beginPath()
      ctx.strokeStyle = rgbaCss(tone, dim)
      ctx.lineWidth = sw
      if (rawSw >= 19.5) ctx.setLineDash([3, 4])
      else ctx.setLineDash([])
      ctx.moveTo(p0x, p0y)
      ctx.bezierCurveTo(p0z, p0w, p1x, p1y, p1z, p1w)
      ctx.stroke()
    } else if (kind === 1) {
      if (p0x < minVisX || p0x > maxVisX || p0y < minVisY || p0y > maxVisY) continue
      ctx.setLineDash([])
      ctx.beginPath()
      ctx.arc(p0x, p0y, Math.max(1.5, p0z), 0, Math.PI * 2)
      if (p0w >= 0.5 && p0w < 1.5) {
        ctx.fillStyle = rgbaCss(tone, dim)
        ctx.fill()
      } else {
        ctx.strokeStyle = rgbaCss(tone, dim)
        ctx.lineWidth = sw
        ctx.stroke()
      }
    } else if (kind === 2) {
      if (p0x + p0z < minVisX || p0x > maxVisX || p0y + p0w < minVisY || p0y > maxVisY) continue
      ctx.setLineDash([])
      ctx.strokeStyle = rgbaCss(tone, dim)
      ctx.lineWidth = sw
      ctx.beginPath()
      if (typeof ctx.roundRect === "function") {
        ctx.roundRect(p0x, p0y, p0z, p0w, p1x)
      } else {
        ctx.rect(p0x, p0y, p0z, p0w)
      }
      ctx.stroke()
    } else if (kind === 3) {
      ctx.setLineDash([])
      ctx.strokeStyle = rgbaCss(tone, dim * 0.25)
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.arc(p0x, p0y, p0z, 0, Math.PI * 2)
      ctx.stroke()
    }
  }
  ctx.restore()
}
