import { Effect, Schema, Stream } from "effect"
import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { ARCADE_TOKENS, subscribeColorThemeChanges } from "../Theme.ts"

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
  stiffness: 180,
  damping: 15
}

/**
 * Semi-implicit Euler step for Arcade's outer damped-spring loop
 * (`mass: 1.5, initial velocity: 100, damping: 15`). Loops back to `0` once
 * settled near `1` so the indicator pulses continuously like Skia `useSpring({ loop: true })`.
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
  if (Math.abs(1 - nextPosition) < 0.008 && Math.abs(nextVelocity) < 0.08) {
    return { position: 0, velocity: 100 / 60 }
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
 * Declarative SVG dual-arc (`0..90°` and `180..270°`) primitive matching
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
        "stroke-width": String(options.strokeWidth ?? 3),
        "stroke-linecap": "round"
      })
    )
}

export const AttachArcadeActivityIndicator = Mount.makeStream(
  "openagents/AttachArcadeActivityIndicator",
  {
    args: {
      type: Schema.Literals(["small", "large"]),
      size: Schema.Number,
      strokeWidth: Schema.Number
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
          const size = Math.max(20, props.size)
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

          let tintColor: string = ARCADE_TOKENS.tint
          const refreshThemeColor = () => {
            if (typeof getComputedStyle === "function") {
              const raw = getComputedStyle(hostEl).getPropertyValue("--oa-arcade-tint").trim()
              if (raw.length > 0) tintColor = raw
            }
          }
          refreshThemeColor()

          const reducedMotion =
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches

          const drawDualArc = (
            radius: number,
            rotationRad: number,
            alpha: number,
            lineWidth: number
          ) => {
            const cx = size / 2
            const cy = size / 2
            ctx.save()
            ctx.scale(dpr, dpr)
            ctx.translate(cx, cy)
            ctx.rotate(rotationRad)
            ctx.strokeStyle = tintColor
            ctx.lineWidth = lineWidth
            ctx.lineCap = "round"
            ctx.globalAlpha = alpha
            ctx.shadowColor = tintColor
            ctx.shadowBlur = Math.max(2, radius * 0.25)

            ctx.beginPath()
            ctx.arc(0, 0, radius, 0, Math.PI / 2)
            ctx.stroke()

            ctx.beginPath()
            ctx.arc(0, 0, radius, Math.PI, (3 * Math.PI) / 2)
            ctx.stroke()
            ctx.restore()
          }

          const innerR = size * 0.22
          const outerR = size * 0.39
          const sw = props.strokeWidth

          const renderFrame = (innerProg: number, outerProg: number) => {
            ctx.clearRect(0, 0, canvas.width, canvas.height)
            if (props.type === "large") {
              const outerAlpha = 0.55 + 0.45 * Math.min(1, Math.max(0, outerProg))
              drawDualArc(outerR, -outerProg * Math.PI, outerAlpha, sw)
            }
            drawDualArc(innerR, innerProg * Math.PI * 2, 0.95, sw)
          }

          if (reducedMotion || typeof window.requestAnimationFrame !== "function") {
            renderFrame(0.12, 0.5)
            const unsub = subscribeColorThemeChanges(() => {
              refreshThemeColor()
              renderFrame(0.12, 0.5)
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
          let spring: DampedSpringState = { position: 0, velocity: 100 / 60 }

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
            refreshThemeColor()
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
 * Port of `OpenAgentsInc/arcade` `ActivityIndicator`: concentric dual-arc
 * Canvas2D `Mount` with outer damped-spring loop and inner `500 ms` linear loop.
 */
export const ArcadeActivityIndicator = <Msg>(
  h: Html.H<Msg>,
  options?: ArcadeActivityIndicatorOptions | undefined
) => {
  const type = options?.type ?? "small"
  const size = options?.size ?? (type === "large" ? 72 : 36)
  const strokeWidth = options?.strokeWidth ?? (type === "large" ? 3.5 : 2.5)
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
      AttachArcadeActivityIndicator({ type, size, strokeWidth }).pipe(Mount.map((never) => never))
    )
    .children(h.span.class("sr-only oa-sr-only").children(label))

  return options?.key !== undefined ? node.key(options.key) : node
}
