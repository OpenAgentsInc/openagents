import { Effect, Schema, Stream } from "effect"
import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import {
  ARCADE_TOKENS,
  DARKLIT_TOKENS,
  getActiveColorTheme,
  PSIONIC_TOKENS,
  subscribeColorThemeChanges
} from "../Theme.ts"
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

          // Exact `BackgroundGradient.tsx:18`: `canvasPadding = 40`
          const pad = props.padding ?? 40
          const reducedMotion =
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches

          let rafId: number | null = null
          let visible = true
          let startMs: number | null = null
          let currentBlurPx = 5

          const resolveStops = (): readonly [string, string, string, string] => {
            const themeAttr =
              hostEl.closest("[data-color-theme]")?.getAttribute("data-color-theme") ??
              getActiveColorTheme()
            if (themeAttr === "darklit") {
              return [
                DARKLIT_TOKENS.inkPrimary,
                DARKLIT_TOKENS.hairlineStrong,
                DARKLIT_TOKENS.hairlineStrong,
                DARKLIT_TOKENS.inkPrimary
              ]
            }
            if (themeAttr === "psionic") {
              return [
                PSIONIC_TOKENS.conicStart,
                PSIONIC_TOKENS.conicMid,
                PSIONIC_TOKENS.conicMid,
                PSIONIC_TOKENS.conicStart
              ]
            }
            // Exact `BackgroundGradient.tsx:41`:
            // colors={['cyan', 'rgb(0, 248, 248)', 'rgb(0, 248, 248)', 'cyan']}
            return [
              ARCADE_TOKENS.conicCyan,
              ARCADE_TOKENS.conicAqua,
              ARCADE_TOKENS.conicAqua,
              ARCADE_TOKENS.conicCyan
            ]
          }

          const draw = (blurPx: number) => {
            currentBlurPx = blurPx
            const rect = hostEl.getBoundingClientRect()
            const innerW = Math.max(
              48,
              Math.round(props.width ?? Math.max(48, (rect.width || 296) - pad))
            )
            const innerH = Math.max(
              48,
              Math.round(props.height ?? Math.max(48, (rect.height || 200) - pad))
            )
            const totalW = innerW + pad
            const totalH = innerH + pad
            const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1))

            if (
              canvas.width !== Math.round(totalW * dpr) ||
              canvas.height !== Math.round(totalH * dpr)
            ) {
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
            const [c0, c1, c2, c3] = resolveStops()
            let fillStyle: string | CanvasGradient = c0
            if (typeof ctx.createConicGradient === "function") {
              const grad = ctx.createConicGradient(0, cx, cy)
              grad.addColorStop(0, c0)
              grad.addColorStop(1 / 3, c1)
              grad.addColorStop(2 / 3, c2)
              grad.addColorStop(1, c3)
              fillStyle = grad
            }

            const rx = pad / 2
            const ry = pad / 2

            // Exact Skia `<BlurMask blur={skValue} style="solid" />` (`kSolid_SkBlurStyle`):
            // Pass 1: Gaussian outer emission (`0..10px`)
            if (blurPx > 0.08) {
              ctx.save()
              ctx.fillStyle = fillStyle
              if (typeof ctx.filter === "string") {
                ctx.filter = `blur(${(blurPx * dpr).toFixed(2)}px)`
              } else {
                ctx.shadowColor = c1
                ctx.shadowBlur = blurPx * 2
              }
              roundedRectPath(ctx, rx, ry, innerW, innerH, 20)
              ctx.fill()
              ctx.restore()
            }

            // Pass 2: Unblurred solid crisp `RoundedRect(pad/2, pad/2, width, height, 20)`
            ctx.save()
            ctx.fillStyle = fillStyle
            if (typeof ctx.filter === "string") {
              ctx.filter = "none"
            }
            ctx.shadowBlur = 0
            roundedRectPath(ctx, rx, ry, innerW, innerH, 20)
            ctx.fill()
            ctx.restore()

            ctx.restore()
          }

          if (reducedMotion || typeof window.requestAnimationFrame !== "function") {
            draw(5)
            const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => draw(5)) : null
            ro?.observe(hostEl)
            const unsub = subscribeColorThemeChanges(() => draw(5))
            return () => {
              ro?.disconnect()
              unsub()
              canvasHolder.replaceChildren()
            }
          }

          const tick = (nowMs: number) => {
            if (!visible) {
              rafId = null
              return
            }
            if (startMs === null) startMs = nowMs - 1200
            // Exact `withRepeat(withTiming(10, { duration: 2000 }), -1, true)` ease-in-out yoyo
            const cycle = ((nowMs - startMs) % 4000) / 2000
            const linearT = cycle <= 1 ? cycle : 2 - cycle
            const easedT = 0.5 - 0.5 * Math.cos(Math.PI * linearT)
            draw(easedT * 10)
            rafId = window.requestAnimationFrame(tick)
          }

          const start = () => {
            if (rafId === null && visible) {
              rafId = window.requestAnimationFrame(tick)
            }
          }

          const ro =
            typeof ResizeObserver !== "undefined"
              ? new ResizeObserver(() => draw(currentBlurPx))
              : null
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

          const unsubTheme = subscribeColorThemeChanges(() => draw(currentBlurPx))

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
  readonly borderInset?: number | undefined
  readonly children?: UiSlot<Msg, R> | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Pixel-faithful port of `OpenAgentsInc/arcade` `BackgroundGradient`
 * (`app/components/BackgroundGradient.tsx`):
 * `(width + 40) × (height + 40)` unclipped canvas drawing a `r = 20`
 * `SweepGradient` (`#00ffff`, `rgb(0,248,248)`, `rgb(0,248,248)`, `#00ffff`)
 * with 2-pass Skia `BlurMask(style="solid")` (`0 -> 10 -> 0` over `2000 ms`).
 * When `children` is omitted, renders the pure glowing slab; when `children` is
 * provided, insets a `--oa-void` rounded card leaving a crisp `4px` neon rim.
 */
export const ArcadeBackgroundGradient = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ArcadeBackgroundGradientOptions<Msg, R>
) => {
  const width = options.width ?? 256
  const height = options.height ?? 160
  const padding = options.padding ?? 40
  const inset = options.borderInset ?? 4
  const cls = options.className
    ? `oa-arcade-bg-gradient ${options.className}`
    : "oa-arcade-bg-gradient"

  const node = h.div
    .class(cls)
    .style({
      width: `${width + padding}px`,
      height: `${height + padding}px`
    })
    .attrs({
      "data-has-body": options.children !== undefined ? "true" : "false",
      "data-testid": options.testId
    })
    .onMount(
      AttachArcadeBackgroundGradient({
        width,
        height,
        padding
      }).pipe(Mount.map((never) => never))
    )
    .children(
      h.span.class("oa-arcade-bg-gradient-canvas").attr("aria-hidden", "true"),
      options.children !== undefined
        ? h.div
            .class("oa-arcade-bg-gradient-body")
            .style({
              width: `${Math.max(32, width - inset * 2)}px`,
              height: `${Math.max(32, height - inset * 2)}px`
            })
            .children(options.children)
        : null
    )

  return options.key !== undefined ? node.key(options.key) : node
}
