/**
 * Effect/UI DOM mount adapters for Arwes-adapted sci-fi SVG panes and ASCII
 * text deciphering (`AttachSciFiFrame` and `AttachDecipherText`).
 *
 * Uses native Web Animations API and `ResizeObserver` with zero external motion
 * libraries, adheres to Darklit's easing curve `cubic-bezier(0.22, 1, 0.36, 1)`,
 * and degrades cleanly to instant assembled states under `prefers-reduced-motion`
 * or headless DOM environments.
 */
import { Effect, Schema, Stream } from "effect"
import { Mount } from "effect/ui"
import {
  createFrameCornersPaths,
  createFrameKranoxPaths,
  createFrameLinesPaths,
  createFrameNefrexPaths,
  createFrameNeroPaths,
  createFrameOctagonPaths,
  evaluateFrameDimension,
  formatFramePath,
  type FrameElementSpec,
  type FrameVariant
} from "./geometry.ts"

const SVG_NS = "http://www.w3.org/2000/svg"
const DARKLIT_EASE = "cubic-bezier(0.22, 1, 0.36, 1)"
const DEFAULT_DECIPHER_CHARS = "01/:;+-=*<>[]{}#$%&~^_|abcdefghijklmnopqrstuvwxyz0123456789"

export const SciFiFrameMountProps = {
  variant: Schema.Literals(["kranox", "octagon", "nefrex", "nero", "corners", "lines"]),
  padding: Schema.optional(Schema.Number),
  strokeWidth: Schema.optional(Schema.Number),
  bgStrokeWidth: Schema.optional(Schema.Number),
  squareSize: Schema.optional(Schema.Number),
  smallLineLength: Schema.optional(Schema.Number),
  largeLineLength: Schema.optional(Schema.Number),
  cornerLength: Schema.optional(Schema.Number),
  cornerWidth: Schema.optional(Schema.Number),
  leftTop: Schema.optional(Schema.Boolean),
  rightTop: Schema.optional(Schema.Boolean),
  rightBottom: Schema.optional(Schema.Boolean),
  leftBottom: Schema.optional(Schema.Boolean),
  includeBg: Schema.optional(Schema.Boolean),
  animated: Schema.optional(Schema.Boolean),
  durationMs: Schema.optional(Schema.Number),
  delayMs: Schema.optional(Schema.Number)
}

export interface SciFiFrameMountInput {
  readonly variant: FrameVariant
  readonly padding?: number | undefined
  readonly strokeWidth?: number | undefined
  readonly bgStrokeWidth?: number | undefined
  readonly squareSize?: number | undefined
  readonly smallLineLength?: number | undefined
  readonly largeLineLength?: number | undefined
  readonly cornerLength?: number | undefined
  readonly cornerWidth?: number | undefined
  readonly leftTop?: boolean | undefined
  readonly rightTop?: boolean | undefined
  readonly rightBottom?: boolean | undefined
  readonly leftBottom?: boolean | undefined
  readonly includeBg?: boolean | undefined
  readonly animated?: boolean | undefined
  readonly durationMs?: number | undefined
  readonly delayMs?: number | undefined
}

const buildFrameSpecs = (props: SciFiFrameMountInput): ReadonlyArray<FrameElementSpec> => {
  switch (props.variant) {
    case "kranox":
      return createFrameKranoxPaths({
        padding: props.padding,
        strokeWidth: props.strokeWidth,
        bgStrokeWidth: props.bgStrokeWidth,
        squareSize: props.squareSize,
        smallLineLength: props.smallLineLength,
        largeLineLength: props.largeLineLength
      })
    case "octagon":
      return createFrameOctagonPaths({
        padding: props.padding,
        strokeWidth: props.strokeWidth,
        squareSize: props.squareSize,
        leftTop: props.leftTop,
        rightTop: props.rightTop,
        rightBottom: props.rightBottom,
        leftBottom: props.leftBottom
      })
    case "nefrex":
      return createFrameNefrexPaths({
        padding: props.padding,
        strokeWidth: props.strokeWidth,
        squareSize: props.squareSize,
        smallLineLength: props.smallLineLength,
        largeLineLength: props.largeLineLength,
        leftTop: props.leftTop,
        rightTop: props.rightTop,
        rightBottom: props.rightBottom,
        leftBottom: props.leftBottom
      })
    case "nero":
      return createFrameNeroPaths({
        padding: props.padding,
        cornerLength: props.cornerLength,
        cornerWidth: props.cornerWidth,
        includeBg: props.includeBg
      })
    case "corners":
      return createFrameCornersPaths({
        padding: props.padding,
        strokeWidth: props.strokeWidth,
        cornerLength: props.cornerLength,
        includeBg: props.includeBg
      })
    case "lines":
      return createFrameLinesPaths({
        padding: props.padding,
        largeLineWidth: props.strokeWidth,
        smallLineWidth: props.strokeWidth,
        smallLineLength: props.smallLineLength,
        includeBg: props.includeBg
      })
  }
}

const applyElementStyling = (el: SVGElement, spec: FrameElementSpec): void => {
  el.setAttribute("data-name", spec.role)
  el.setAttribute("class", `oa-frame-el oa-frame-${spec.role}`)

  if (spec.kind === "path") {
    if (spec.fillMode === "bg") {
      el.style.fill = "var(--_frame-bg, var(--oa-void))"
    } else if (spec.fillMode === "deco") {
      el.style.fill = "var(--_frame-deco, var(--oa-psionic-accent))"
    } else {
      el.style.fill = "none"
    }

    if (spec.strokeMode === "line") {
      el.style.stroke = "var(--_frame-line, var(--oa-psionic-electric))"
      el.style.strokeLinecap = "round"
      el.style.strokeLinejoin = "round"
      el.style.strokeWidth = String(spec.strokeWidth ?? 1.5)
    } else if (spec.strokeMode === "bg-stroke") {
      el.style.stroke = "var(--_frame-bg-stroke, var(--oa-hairline))"
      el.style.strokeWidth = String(spec.strokeWidth ?? 1)
    } else if (spec.strokeMode === "deco") {
      el.style.stroke = "var(--_frame-deco, var(--oa-psionic-accent))"
      el.style.strokeLinecap = "round"
      el.style.strokeWidth = String(spec.strokeWidth ?? 1.5)
    } else {
      el.style.stroke = "none"
      el.style.strokeWidth = "0"
    }

    if (spec.offsetX !== undefined) {
      el.setAttribute("data-offset-x", String(spec.offsetX))
    }
    if (spec.offsetY !== undefined) {
      el.setAttribute("data-offset-y", String(spec.offsetY))
    }
  } else {
    el.style.fill =
      spec.fillMode === "deco"
        ? "var(--_frame-deco, var(--oa-psionic-accent))"
        : spec.fillMode === "none"
          ? "none"
          : "var(--_frame-bg, var(--oa-void))"
    el.style.stroke = "none"
  }
}

const renderSvgSpecs = (
  svg: SVGSVGElement,
  specs: ReadonlyArray<FrameElementSpec>,
  width: number,
  height: number
): void => {
  const safeW = Math.max(2, Math.round(width))
  const safeH = Math.max(2, Math.round(height))
  svg.setAttribute("viewBox", `0 0 ${safeW} ${safeH}`)
  svg.setAttribute("width", String(safeW))
  svg.setAttribute("height", String(safeH))

  while (svg.childNodes.length > specs.length) {
    svg.lastChild?.remove()
  }

  for (let i = 0; i < specs.length; i += 1) {
    const spec = specs[i]!
    const tag = spec.kind === "path" ? "path" : "rect"
    let el = svg.children.item(i) as SVGElement | null
    if (el === null || el.tagName.toLowerCase() !== tag) {
      const next = document.createElementNS(SVG_NS, tag)
      if (el !== null) {
        svg.replaceChild(next, el)
      } else {
        svg.appendChild(next)
      }
      el = next
      applyElementStyling(el, spec)
    }

    if (spec.kind === "path") {
      el.setAttribute("d", formatFramePath(safeW, safeH, spec.path))
    } else {
      const rx = evaluateFrameDimension(safeW, spec.x)
      const ry = evaluateFrameDimension(safeH, spec.y)
      const rw = Math.max(0, evaluateFrameDimension(safeW, spec.width))
      const rh = Math.max(0, evaluateFrameDimension(safeH, spec.height))
      el.setAttribute("x", String(rx))
      el.setAttribute("y", String(ry))
      el.setAttribute("width", String(rw))
      el.setAttribute("height", String(rh))
    }
  }
}

/**
 * Arwes `animateFrameAssembler` adapted to native Web Animations API:
 * fades in `[data-name=bg]`, draws `[data-name=line]` strokes via `getTotalLength()`,
 * and flicker-locks `[data-name=deco]` brackets into place.
 */
export const animateFrameAssembler = (options: {
  readonly element: SVGElement
  readonly durationMs?: number | undefined
  readonly delayMs?: number | undefined
}): (() => void) => {
  const { element, durationMs = 560, delayMs = 0 } = options
  const bgs = Array.from(element.querySelectorAll<SVGElement>('[data-name="bg"]'))
  const lines = Array.from(element.querySelectorAll<SVGPathElement>('[data-name="line"]'))
  const decos = Array.from(element.querySelectorAll<SVGElement>('[data-name="deco"]'))

  const reducedMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches

  if (reducedMotion || typeof element.animate !== "function") {
    for (const el of [...bgs, ...lines, ...decos]) {
      el.style.opacity = "1"
    }
    return () => {}
  }

  const animations: Array<Animation> = []

  for (const bg of bgs) {
    const anim = bg.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: Math.max(160, Math.round(durationMs * 0.55)),
      delay: delayMs,
      easing: DARKLIT_EASE,
      fill: "both"
    })
    animations.push(anim)
  }

  for (const line of lines) {
    let length = 0
    try {
      length = typeof line.getTotalLength === "function" ? line.getTotalLength() : 0
    } catch {
      length = 0
    }
    const ox = Number.parseFloat(line.getAttribute("data-offset-x") ?? "0") || 0
    const oy = Number.parseFloat(line.getAttribute("data-offset-y") ?? "0") || 0
    if (length > 0) {
      line.style.strokeDasharray = `${length} ${length}`
      const anim = line.animate(
        [
          {
            strokeDashoffset: length,
            opacity: 0.4,
            transform: ox !== 0 || oy !== 0 ? `translate(${ox}px, ${oy}px)` : "none"
          },
          {
            strokeDashoffset: 0,
            opacity: 1,
            transform: "translate(0px, 0px)"
          }
        ],
        {
          duration: durationMs,
          delay: delayMs,
          easing: DARKLIT_EASE,
          fill: "both"
        }
      )
      void anim.finished
        .then(() => {
          line.style.strokeDasharray = ""
          line.style.strokeDashoffset = ""
          line.style.opacity = "1"
        })
        .catch(() => {})
      animations.push(anim)
    }
  }

  for (const deco of decos) {
    const ox = Number.parseFloat(deco.getAttribute("data-offset-x") ?? "0") || 0
    const oy = Number.parseFloat(deco.getAttribute("data-offset-y") ?? "0") || 0
    const anim = deco.animate(
      [
        { opacity: 0, transform: `translate(${ox}px, ${oy}px)` },
        { opacity: 1, transform: `translate(${ox * 0.25}px, ${oy * 0.25}px)` },
        { opacity: 0.45, transform: "translate(0px, 0px)" },
        { opacity: 1, transform: "translate(0px, 0px)" }
      ],
      {
        duration: Math.max(200, Math.round(durationMs * 0.6)),
        delay: delayMs + Math.round(durationMs * 0.35),
        easing: DARKLIT_EASE,
        fill: "both"
      }
    )
    animations.push(anim)
  }

  return () => {
    for (const anim of animations) {
      try {
        anim.cancel()
      } catch {
        // ignore cancel errors on detached nodes
      }
    }
    for (const line of lines) {
      line.style.strokeDasharray = ""
      line.style.strokeDashoffset = ""
    }
  }
}

export const AttachSciFiFrame = Mount.makeStream(
  "openagents/AttachSciFiFrame",
  { args: SciFiFrameMountProps },
  (hostEl: HTMLElement, props) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined" || typeof document === "undefined") {
            return () => {}
          }

          const svg = document.createElementNS(SVG_NS, "svg")
          svg.setAttribute("class", "oa-frame-svg")
          svg.setAttribute("aria-hidden", "true")
          svg.setAttribute("preserveAspectRatio", "none")
          hostEl.replaceChildren(svg)

          const specs = buildFrameSpecs(props)
          let cancelAnim: (() => void) | null = null
          let hasAnimated = false

          const paint = () => {
            const rect = hostEl.getBoundingClientRect()
            const w = rect.width || hostEl.clientWidth
            const h = rect.height || hostEl.clientHeight
            if (w <= 0 || h <= 0) return
            renderSvgSpecs(svg, specs, w, h)
            if (!hasAnimated && props.animated !== false) {
              hasAnimated = true
              cancelAnim = animateFrameAssembler({
                element: svg,
                durationMs: props.durationMs ?? 560,
                delayMs: props.delayMs ?? 0
              })
            }
          }

          paint()

          const observer =
            typeof ResizeObserver !== "undefined"
              ? new ResizeObserver(() => {
                  paint()
                })
              : null
          observer?.observe(hostEl)

          return () => {
            cancelAnim?.()
            observer?.disconnect()
            hostEl.replaceChildren()
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

/**
 * Arwes `animateTextDecipher` adapted to Effect/UI `Mount.makeStream`:
 * deciphers an element's text from printable ASCII symbols into the final string.
 */
export const AttachDecipherText = Mount.makeStream(
  "openagents/AttachDecipherText",
  {
    args: {
      durationMs: Schema.optional(Schema.Number),
      delayMs: Schema.optional(Schema.Number),
      characters: Schema.optional(Schema.String)
    }
  },
  (hostEl: HTMLElement, props) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined") return () => {}
          const reducedMotion =
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches
          if (reducedMotion || typeof window.requestAnimationFrame !== "function") {
            return () => {}
          }

          const target = hostEl.textContent ?? ""
          if (target.length === 0) return () => {}

          const chars = props.characters ?? DEFAULT_DECIPHER_CHARS
          const durationMs = Math.max(120, props.durationMs ?? 480)
          const delayMs = Math.max(0, props.delayMs ?? 0)

          // Deterministic Fisher-Yates order so reveal feels organic & crisp
          const order = Array.from({ length: target.length }, (_, idx) => idx)
          let seed = 0x50534919
          for (let i = order.length - 1; i > 0; i -= 1) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
            const j = seed % (i + 1)
            const tmp = order[i]!
            order[i] = order[j]!
            order[j] = tmp
          }

          let rafId: number | null = null
          let startTimeMs: number | null = null

          const step = (nowMs: number) => {
            if (startTimeMs === null) startTimeMs = nowMs
            const elapsed = nowMs - startTimeMs
            if (elapsed < delayMs) {
              rafId = window.requestAnimationFrame(step)
              return
            }
            const progress = Math.min(1, (elapsed - delayMs) / durationMs)
            if (progress >= 1) {
              hostEl.textContent = target
              rafId = null
              return
            }

            const revealedCount = Math.round(target.length * progress)
            const revealed = new Uint8Array(target.length)
            for (let i = 0; i < revealedCount; i += 1) {
              revealed[order[i]!] = 1
            }

            const tickBucket = Math.floor(elapsed / 42)
            let out = ""
            for (let i = 0; i < target.length; i += 1) {
              const ch = target.charAt(i)
              if (ch === " " || revealed[i] === 1) {
                out += ch
              } else {
                const h = (Math.imul((i + 1) * 2654435761, tickBucket + 17) >>> 0) % chars.length
                out += chars.charAt(h)
              }
            }
            hostEl.textContent = out
            rafId = window.requestAnimationFrame(step)
          }

          rafId = window.requestAnimationFrame(step)

          return () => {
            if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
              window.cancelAnimationFrame(rafId)
            }
            hostEl.textContent = target
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)
