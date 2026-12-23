import { Effect, Schema, Stream } from "effect"
import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { subscribeColorThemeChanges } from "../Theme.ts"

const SVG_NS = "http://www.w3.org/2000/svg"

export const clampProgress = (value: number): number =>
  Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0

export const AttachArcadeAnimatedDonut = Mount.makeStream(
  "openagents/AttachArcadeAnimatedDonut",
  {
    args: {
      radius: Schema.Number,
      strokeWidth: Schema.Number,
      percentageComplete: Schema.Number,
      showTrack: Schema.Boolean
    }
  },
  (hostEl: HTMLElement, props) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined" || typeof document === "undefined") {
            return () => {}
          }

          const svg = document.createElementNS(SVG_NS, "svg")
          svg.setAttribute("class", "oa-arcade-donut-svg")
          svg.setAttribute("aria-hidden", "true")

          const track = props.showTrack ? document.createElementNS(SVG_NS, "circle") : null
          if (track) {
            track.setAttribute("class", "oa-arcade-donut-track")
            track.setAttribute("fill", "none")
          }

          const arc = document.createElementNS(SVG_NS, "circle")
          arc.setAttribute("class", "oa-arcade-donut-arc")
          arc.setAttribute("fill", "none")
          arc.setAttribute("stroke-linecap", "round")

          if (track) svg.append(track, arc)
          else svg.append(arc)
          hostEl.replaceChildren(svg)

          const radius = Math.max(8, props.radius)
          const sw = Math.max(1.5, props.strokeWidth)
          const innerR = Math.max(2, radius - sw / 2)
          const circumference = 2 * Math.PI * innerR

          let displayed = clampProgress(props.percentageComplete)
          let target = displayed
          let rafId: number | null = null

          const reducedMotion =
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches

          const paint = () => {
            const rect = hostEl.getBoundingClientRect()
            const w = Math.max(radius * 2, Math.round(rect.width || radius * 2))
            const h = Math.max(radius * 2, Math.round(rect.height || radius * 2))
            const cx = w / 2
            const cy = h / 2

            svg.setAttribute("viewBox", `0 0 ${w} ${h}`)
            svg.setAttribute("width", String(w))
            svg.setAttribute("height", String(h))

            const circles = track ? [track, arc] : [arc]
            for (const c of circles) {
              c.setAttribute("cx", String(cx))
              c.setAttribute("cy", String(cy))
              c.setAttribute("r", String(innerR))
              c.setAttribute("stroke-width", String(sw))
            }

            // Skia `path.addCircle(cx, cy, innerRadius)` starts at 0 rad (3 o'clock)
            if (displayed <= 0.001) {
              arc.style.opacity = "0"
            } else {
              arc.style.opacity = "1"
              arc.style.strokeDasharray = `${circumference} ${circumference}`
              arc.style.strokeDashoffset = String(circumference * (1 - displayed))
            }
          }

          const step = () => {
            const diff = target - displayed
            if (Math.abs(diff) < 0.003 || reducedMotion) {
              displayed = target
              paint()
              rafId = null
              return
            }
            displayed += diff * 0.24
            paint()
            rafId = window.requestAnimationFrame(step)
          }

          const syncFromAttr = () => {
            const raw = Number.parseFloat(hostEl.getAttribute("data-progress") ?? "")
            if (Number.isFinite(raw)) {
              target = clampProgress(raw)
              if (reducedMotion || typeof window.requestAnimationFrame !== "function") {
                displayed = target
                paint()
              } else if (rafId === null) {
                rafId = window.requestAnimationFrame(step)
              }
            }
          }

          paint()

          const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => paint()) : null
          ro?.observe(hostEl)

          const mo =
            typeof MutationObserver !== "undefined"
              ? new MutationObserver(() => syncFromAttr())
              : null
          mo?.observe(hostEl, { attributes: true, attributeFilter: ["data-progress"] })

          const unsubTheme = subscribeColorThemeChanges(() => paint())

          return () => {
            if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
              window.cancelAnimationFrame(rafId)
            }
            ro?.disconnect()
            mo?.disconnect()
            unsubTheme()
            hostEl.replaceChildren()
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export interface ArcadeAnimatedDonutOptions {
  readonly key?: string | undefined
  readonly percentageComplete: number
  readonly radius?: number | undefined
  readonly strokeWidth?: number | undefined
  readonly showTrack?: boolean | undefined
  readonly tone?: "tint" | "swipe" | undefined
  readonly label?: string | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Port of `OpenAgentsInc/arcade` `AnimatedDonut` / `DonutChart`: trackless
 * round-cap `0..1` Skia circle trim starting at `0 rad` (3 o'clock).
 */
export const ArcadeAnimatedDonut = <Msg>(
  h: Html.H<Msg>,
  options: ArcadeAnimatedDonutOptions
) => {
  const progress = clampProgress(options.percentageComplete)
  const radius = options.radius ?? 24
  const strokeWidth = options.strokeWidth ?? 4
  const showTrack = options.showTrack ?? false
  const pct = Math.round(progress * 100)
  const size = radius * 2
  const cls = options.className ? `oa-arcade-donut ${options.className}` : "oa-arcade-donut"

  const node = h.div
    .class(cls)
    .style({ minWidth: `${size}px`, minHeight: `${size}px` })
    .attrs({
      role: "progressbar",
      "aria-label": options.label ?? "Progress",
      "aria-valuemin": "0",
      "aria-valuemax": "100",
      "aria-valuenow": String(pct),
      "data-progress": progress.toFixed(4),
      "data-tone": options.tone ?? "tint",
      "data-testid": options.testId
    })
    .onMount(
      AttachArcadeAnimatedDonut({
        radius,
        strokeWidth,
        percentageComplete: progress,
        showTrack
      }).pipe(Mount.map((never) => never))
    )

  return options.key !== undefined ? node.key(options.key) : node
}

export const ArcadeDonutChart = ArcadeAnimatedDonut
