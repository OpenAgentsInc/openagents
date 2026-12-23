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

export interface DampedSpringState {
  readonly position: number
  readonly velocity: number
}

export interface DampedSpringConfig {
  readonly mass: number
  readonly stiffness: number
  readonly damping: number
}

export const ARCADE_OUTER_SPRING: DampedSpringConfig = {
  mass: 1.5,
  stiffness: 120,
  damping: 15
}

/**
 * Semi-implicit Euler step for Arcade's outer damped-spring loop
 * (`useSpring({ to: 1, from: 0 }, { mass: 1.5, velocity: 100, damping: 15, loop: true })`).
 */
export const stepDampedSpring = (
  state: DampedSpringState,
  dtSec: number,
  config: DampedSpringConfig = ARCADE_OUTER_SPRING
): DampedSpringState => {
  const dt = Math.min(0.05, Math.max(0.001, dtSec))
  const displacement = state.position - 1
  const accel = (-config.stiffness * displacement - config.damping * state.velocity) / config.mass
  const nextVelocity = state.velocity + accel * dt
  const nextPosition = state.position + nextVelocity * dt
  if (Math.abs(1 - nextPosition) < 0.006 && Math.abs(nextVelocity) < 0.06) {
    return { position: 0, velocity: 2.2 }
  }
  return { position: nextPosition, velocity: nextVelocity }
}

export interface ArcadeAnimatedArcOptions {
  readonly cx: number
  readonly cy: number
  readonly radius: number
  readonly strokeWidth?: number | undefined
  readonly rotationDeg?: number | undefined
  readonly orientation?: "clockwise" | "counter-clockwise" | undefined
}

const polarPoint = (cx: number, cy: number, r: number, deg: number) => {
  const rad = (deg * Math.PI) / 180
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) }
}

const quarterArcPath = (cx: number, cy: number, r: number, startDeg: number): string => {
  const start = polarPoint(cx, cy, r, startDeg)
  const end = polarPoint(cx, cy, r, startDeg + 90)
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r.toFixed(2)} ${r.toFixed(2)} 0 0 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`
}

/**
 * Declarative SVG dual-arc (`0..90°` and `180..270°`, butt caps) matching
 * `OpenAgentsInc/arcade` `AnimatedArc`.
 */
export const ArcadeAnimatedArc = <Msg>(
  h: Html.H<Msg>,
  options: ArcadeAnimatedArcOptions
) => {
  const sign = options.orientation === "counter-clockwise" ? -1 : 1
  const angle = (options.rotationDeg ?? 0) * sign
  const d = `${quarterArcPath(options.cx, options.cy, options.radius, 0)} ${quarterArcPath(
    options.cx,
    options.cy,
    options.radius,
    180
  )}`
  return h.g
    .class("oa-arcade-arc-group")
    .attrs({
      transform: `rotate(${angle.toFixed(2)} ${options.cx} ${options.cy})`
    })
    .children(
      h.path.class("oa-arcade-arc-path").attrs({
        d,
        fill: "none",
        "stroke-width": String(options.strokeWidth ?? 6),
        "stroke-linecap": "butt"
      })
    )
}

export const AttachArcadeActivityIndicator = Mount.makeStream(
  "openagents/AttachArcadeActivityIndicator",
  {
    args: {
      type: Schema.Literals(["small", "large"]),
      size: Schema.Number,
      strokeWidth: Schema.optional(Schema.Number)
    }
  },
  (hostEl: HTMLElement, props) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined" || typeof document === "undefined") {
            return () => {}
          }
          const canvas = document.createElement("canvas")
          canvas.className = "oa-arcade-activity-canvas"
          canvas.setAttribute("aria-hidden", "true")
          hostEl.prepend(canvas)

          const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1))
          const size = Math.max(14, props.size)
          canvas.width = Math.round(size * dpr)
          canvas.height = Math.round(size * dpr)
          canvas.style.width = `${size}px`
          canvas.style.height = `${size}px`

          const ctx = canvas.getContext("2d")
          if (!ctx) {
            return () => {
              canvas.remove()
            }
          }

          const resolvePalette = (): { readonly tint: string; readonly core: string } => {
            const themeAttr =
              hostEl.closest("[data-color-theme]")?.getAttribute("data-color-theme") ??
              getActiveColorTheme()
            if (themeAttr === "darklit") {
              return { tint: DARKLIT_TOKENS.inkPrimary, core: DARKLIT_TOKENS.void }
            }
            if (themeAttr === "psionic") {
              return { tint: PSIONIC_TOKENS.tint, core: PSIONIC_TOKENS.void }
            }
            return { tint: ARCADE_TOKENS.tint, core: ARCADE_TOKENS.black }
          }

          const reducedMotion =
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches

          // Exact Skia `ActivityIndicator/index.tsx` + `AnimatedArc.tsx` geometry:
          // Reference size = 240, internalOffset = 30, strokeWidth = 10,
          // internalRadius = (240/2 - 30)/2 = 45 (arc radius = 22.5, outer 1.8x = 40.5).
          // For compact inline spinners (< 40px, e.g. buttons/headers), keep readable stroke/radii.
          const compact = size < 40
          const unit = size / 240
          const sw =
            props.strokeWidth ?? (compact ? Math.max(1.8, size * 0.12) : 10 * unit)
          const innerInternalR = compact ? size * 0.48 : 45 * unit
          const outerInternalR = compact ? size * 0.78 : 45 * 1.8 * unit

          const drawSkiaAnimatedArc = (
            internalRadius: number,
            rotationRad: number,
            tintColor: string,
            coreColor: string
          ) => {
            const cx = size / 2
            const cy = size / 2
            const arcR = internalRadius / 2
            const discR = internalRadius / 2 + sw / 2
            const blurSigma = Math.max(0.8, discR / 4)

            ctx.save()
            ctx.scale(dpr, dpr)

            // 1. `<Circle cx cy r={r} color={color}><BlurMask style="solid" blur={r / 4} /></Circle>`
            if (!compact) {
              ctx.save()
              ctx.fillStyle = tintColor
              if (typeof ctx.filter === "string") {
                ctx.filter = `blur(${(blurSigma * dpr).toFixed(2)}px)`
              } else {
                ctx.shadowColor = tintColor
                ctx.shadowBlur = blurSigma * 2
              }
              ctx.beginPath()
              ctx.arc(cx, cy, discR, 0, Math.PI * 2)
              ctx.fill()
              ctx.restore()

              // 2. `<Circle cx cy r={r} />` (solid black interior cutout leaving outer halo)
              ctx.save()
              ctx.fillStyle = coreColor
              ctx.beginPath()
              ctx.arc(cx, cy, discR, 0, Math.PI * 2)
              ctx.fill()
              ctx.restore()
            }

            // 3. Two opposing 90° butt-cap arcs (`0..π/2` and `π..3π/2`) rotated around center
            ctx.save()
            ctx.translate(cx, cy)
            ctx.rotate(rotationRad)
            ctx.strokeStyle = tintColor
            ctx.lineWidth = sw
            ctx.lineCap = "butt"

            ctx.beginPath()
            ctx.arc(0, 0, arcR, 0, Math.PI / 2)
            ctx.stroke()

            ctx.beginPath()
            ctx.arc(0, 0, arcR, Math.PI, (3 * Math.PI) / 2)
            ctx.stroke()
            ctx.restore()

            ctx.restore()
          }

          const renderFrame = (innerProg: number, outerProg: number) => {
            const { tint, core } = resolvePalette()
            ctx.clearRect(0, 0, canvas.width, canvas.height)
            // Outer ("large") draws first, counter-clockwise `0 -> -π`
            if (props.type === "large") {
              drawSkiaAnimatedArc(outerInternalR, -outerProg * Math.PI, tint, core)
            }
            // Inner draws on top, clockwise `0 -> +π` every 500ms
            drawSkiaAnimatedArc(innerInternalR, innerProg * Math.PI, tint, core)
          }

          if (reducedMotion || typeof window.requestAnimationFrame !== "function") {
            renderFrame(0.18, 0.45)
            const unsub = subscribeColorThemeChanges(() => {
              renderFrame(0.18, 0.45)
            })
            return () => {
              unsub()
              canvas.remove()
            }
          }

          let rafId: number | null = null
          let visible = true
          let lastMs: number | null = null
          let innerElapsedMs = 0
          let spring: DampedSpringState = { position: 0, velocity: 2.2 }

          const tick = (nowMs: number) => {
            if (!visible) {
              rafId = null
              return
            }
            const dtMs = lastMs === null ? 16 : Math.min(48, Math.max(1, nowMs - lastMs))
            lastMs = nowMs
            innerElapsedMs = (innerElapsedMs + dtMs) % 500
            spring = stepDampedSpring(spring, dtMs / 1000)
            renderFrame(innerElapsedMs / 500, spring.position)
            rafId = window.requestAnimationFrame(tick)
          }

          const start = () => {
            if (rafId === null && visible) {
              lastMs = null
              rafId = window.requestAnimationFrame(tick)
            }
          }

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

          const unsubTheme = subscribeColorThemeChanges(() => {
            renderFrame(innerElapsedMs / 500, spring.position)
          })

          return () => {
            visible = false
            if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
              window.cancelAnimationFrame(rafId)
            }
            io?.disconnect()
            unsubTheme()
            canvas.remove()
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export interface ArcadeActivityIndicatorOptions {
  readonly key?: string | undefined
  readonly type?: "small" | "large" | undefined
  readonly size?: number | undefined
  readonly strokeWidth?: number | undefined
  readonly label?: string | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Pixel-faithful port of `OpenAgentsInc/arcade` `ActivityIndicator`:
 * Skia `AnimatedArc` concentric HUD rings (`BlurMask(solid, r/4)` outer cyan
 * glow + black core disc + butt-capped dual `90°` arcs; outer damped spring
 * counter-clockwise + inner `500 ms` linear clockwise).
 */
export const ArcadeActivityIndicator = <Msg>(
  h: Html.H<Msg>,
  options?: ArcadeActivityIndicatorOptions | undefined
) => {
  const type = options?.type ?? "small"
  const size = options?.size ?? (type === "large" ? 200 : 120)
  const label = options?.label ?? "Loading"
  const cls = options?.className
    ? `oa-arcade-activity ${options.className}`
    : "oa-arcade-activity"

  const node = h.div
    .class(cls)
    .style({ width: `${size}px`, height: `${size}px` })
    .attrs({
      role: "status",
      "aria-label": label,
      "data-indicator-type": type,
      "data-testid": options?.testId
    })
    .onMount(
      AttachArcadeActivityIndicator({
        type,
        size,
        strokeWidth: options?.strokeWidth
      }).pipe(Mount.map((never) => never))
    )
    .children(h.span.class("sr-only oa-sr-only").children(label))

  return options?.key !== undefined ? node.key(options.key) : node
}
