import { Effect, Schema, Stream } from "effect"
import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { ARCADE_TOKENS, subscribeColorThemeChanges } from "../Theme.ts"
import type { UiSlot } from "../types.ts"

const roundedRectPath = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void => {
  const radius = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

export const AttachArcadeBackgroundGradient = Mount.makeStream(
  "openagents/AttachArcadeBackgroundGradient",
  {
    args: {
      width: Schema.optional(Schema.Number),
      height: Schema.optional(Schema.Number),
      padding: Schema.optional(Schema.Number)
    }
  },
  (hostEl: HTMLElement, props) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined" || typeof document === "undefined") {
            return () => {}
          }
          const canvasHolder =
            hostEl.querySelector<HTMLElement>(".oa-arcade-bg-gradient-canvas") ?? hostEl
          const canvas = document.createElement("canvas")
          canvas.setAttribute("aria-hidden", "true")
          canvasHolder.replaceChildren(canvas)

          const pad = props.padding ?? 28
          const reducedMotion =
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches

          let rafId: number | null = null
          let visible = true
          let startMs: number | null = null

          const draw = (blurPx: number) => {
            const rect = hostEl.getBoundingClientRect()
            const innerW = Math.max(48, Math.round(props.width ?? (rect.width || 240)))
            const innerH = Math.max(48, Math.round(props.height ?? (rect.height || 120)))
            const totalW = innerW + pad
            const totalH = innerH + pad
            const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1))

            if (canvas.width !== Math.round(totalW * dpr) || canvas.height !== Math.round(totalH * dpr)) {
              canvas.width = Math.round(totalW * dpr)
              canvas.height = Math.round(totalH * dpr)
              canvas.style.width = `${totalW}px`
              canvas.style.height = `${totalH}px`
            }

            const ctx = canvas.getContext("2d")
            if (!ctx) return
            ctx.save()
            ctx.clearRect(0, 0, canvas.width, canvas.height)
            ctx.scale(dpr, dpr)

            const cx = totalW / 2
            const cy = totalH / 2
            if (typeof ctx.createConicGradient === "function") {
              const grad = ctx.createConicGradient(0, cx, cy)
              grad.addColorStop(0, ARCADE_TOKENS.conicCyan)
              grad.addColorStop(0.35, ARCADE_TOKENS.conicAqua)
              grad.addColorStop(0.7, ARCADE_TOKENS.cyan400)
              grad.addColorStop(1, ARCADE_TOKENS.conicCyan)
              ctx.fillStyle = grad
            } else {
              ctx.fillStyle = ARCADE_TOKENS.cyan400
            }

            ctx.shadowColor = ARCADE_TOKENS.conicAqua
            ctx.shadowBlur = 6 + blurPx * 1.6
            roundedRectPath(ctx, pad / 2, pad / 2, innerW, innerH, 20)
            ctx.fill()
            ctx.restore()
          }

          if (reducedMotion || typeof window.requestAnimationFrame !== "function") {
            draw(4)
            const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => draw(4)) : null
            ro?.observe(hostEl)
            return () => {
              ro?.disconnect()
              canvasHolder.replaceChildren()
            }
          }

          const tick = (nowMs: number) => {
            if (!visible) {
              rafId = null
              return
            }
            if (startMs === null) startMs = nowMs
            // 2000ms yoyo 0 -> 10 -> 0 matching `withRepeat(withTiming(10, { duration: 2000 }), -1, true)`
            const cycle = ((nowMs - startMs) % 4000) / 2000
            const t = cycle <= 1 ? cycle : 2 - cycle
            draw(t * 10)
            rafId = window.requestAnimationFrame(tick)
          }

          const start = () => {
            if (rafId === null && visible) {
              rafId = window.requestAnimationFrame(tick)
            }
          }

          const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => draw(5)) : null
          ro?.observe(hostEl)

          const io =
            typeof IntersectionObserver !== "undefined"
              ? new IntersectionObserver((entries) => {
                  const entry = entries[0]
                  if (!entry) return
                  visible = entry.isIntersecting
                  if (visible) start()
                  else if (rafId !== null) {
                    window.cancelAnimationFrame(rafId)
                    rafId = null
                  }
                })
              : null
          io?.observe(hostEl)
          start()

          const unsubTheme = subscribeColorThemeChanges(() => draw(5))

          return () => {
            visible = false
            if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
              window.cancelAnimationFrame(rafId)
            }
            ro?.disconnect()
            io?.disconnect()
            unsubTheme()
            canvasHolder.replaceChildren()
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export interface ArcadeBackgroundGradientOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly padding?: number | undefined
  readonly children?: UiSlot<Msg, R> | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Port of `OpenAgentsInc/arcade` `BackgroundGradient`: conic cyan/aqua sweep
 * gradient around a rounded card with a `2000 ms` yoyo pulsing `0..10px` halo.
 */
export const ArcadeBackgroundGradient = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ArcadeBackgroundGradientOptions<Msg, R>
) => {
  const cls = options.className
    ? `oa-arcade-bg-gradient ${options.className}`
    : "oa-arcade-bg-gradient"
  const styleObj: Record<string, string> = {}
  if (options.width !== undefined) styleObj["width"] = `${options.width}px`
  if (options.height !== undefined) styleObj["height"] = `${options.height}px`

  const node = h.div
    .class(cls)
    .style(styleObj)
    .attrs({ "data-testid": options.testId })
    .onMount(
      AttachArcadeBackgroundGradient({
        width: options.width,
        height: options.height,
        padding: options.padding
      }).pipe(Mount.map((never) => never))
    )
    .children(
      h.span.class("oa-arcade-bg-gradient-canvas").attr("aria-hidden", "true"),
      h.div.class("oa-arcade-bg-gradient-body").children(options.children ?? null)
    )

  return options.key !== undefined ? node.key(options.key) : node
}
