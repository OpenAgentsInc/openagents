import { Effect, Schema, Stream } from "effect"
import { Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { subscribeColorThemeChanges } from "../Theme.ts"
import type { UiSlot } from "../types.ts"

const SVG_NS = "http://www.w3.org/2000/svg"
const FRAME_EASE = "cubic-bezier(0.22, 1, 0.36, 1)"

export type ArcadeCornerType = "topLeft" | "topRight" | "bottomLeft" | "bottomRight"
export type ArcadeScalerType = "scale" | "scaleX" | "scaleY"

export interface ArcadeScalerOptions<Msg, R = never> {
  readonly scaleOrigin: { readonly x: number; readonly y: number }
  readonly scale?: number | undefined
  readonly type?: ArcadeScalerType | undefined
  readonly children: UiSlot<Msg, R>
}

export const computeScalerTransform = (
  scaleOrigin: { readonly x: number; readonly y: number },
  scale: number,
  type: ArcadeScalerType = "scale"
): string => {
  const sx = type === "scaleY" ? 1 : scale
  const sy = type === "scaleX" ? 1 : scale
  return `translate(${scaleOrigin.x} ${scaleOrigin.y}) scale(${sx} ${sy}) translate(${-scaleOrigin.x} ${-scaleOrigin.y})`
}

export const ArcadeScaler = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ArcadeScalerOptions<Msg, R>
) =>
  h.g
    .class("oa-arcade-scaler")
    .attrs({
      transform: computeScalerTransform(
        options.scaleOrigin,
        options.scale ?? 1,
        options.type ?? "scale"
      )
    })
    .children(options.children)

export interface ArcadeFrameSquareOptions {
  readonly x: number
  readonly y: number
  readonly size: number
  readonly strokeWidth?: number | undefined
  readonly corner?: ArcadeCornerType | undefined
}

export const ArcadeFrameSquare = <Msg>(
  h: Html.H<Msg>,
  options: ArcadeFrameSquareOptions
) =>
  h.rect.class("oa-arcade-frame-square").attrs({
    x: String(options.x),
    y: String(options.y),
    width: String(Math.max(0, options.size)),
    height: String(Math.max(0, options.size)),
    fill: "none",
    "stroke-width": String(options.strokeWidth ?? 3),
    "data-corner": options.corner
  })

export interface ArcadeAnimatedRectBorderOptions {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly strokeWidth?: number | undefined
  readonly scale?: number | undefined
}

export const ArcadeAnimatedRectBorder = <Msg>(
  h: Html.H<Msg>,
  options: ArcadeAnimatedRectBorderOptions
) => {
  const { x, y, width, height } = options
  const sw = String(options.strokeWidth ?? 1.5)
  const scale = options.scale ?? 1
  const cx = x + width / 2
  const cy = y + height / 2
  return h.g.class("oa-arcade-rect-border").children(
    ArcadeScaler(h, {
      type: "scaleX",
      scale,
      scaleOrigin: { x: cx, y },
      children: h.line.class("oa-arcade-border-line").attrs({
        x1: String(x),
        y1: String(y),
        x2: String(x + width),
        y2: String(y),
        "stroke-width": sw,
        "data-edge": "top"
      })
    }),
    ArcadeScaler(h, {
      type: "scaleY",
      scale,
      scaleOrigin: { x, y: cy },
      children: h.line.class("oa-arcade-border-line").attrs({
        x1: String(x),
        y1: String(y),
        x2: String(x),
        y2: String(y + height),
        "stroke-width": sw,
        "data-edge": "left"
      })
    }),
    ArcadeScaler(h, {
      type: "scaleY",
      scale,
      scaleOrigin: { x: x + width, y: cy },
      children: h.line.class("oa-arcade-border-line").attrs({
        x1: String(x + width),
        y1: String(y),
        x2: String(x + width),
        y2: String(y + height),
        "stroke-width": sw,
        "data-edge": "right"
      })
    }),
    ArcadeScaler(h, {
      type: "scaleX",
      scale,
      scaleOrigin: { x: cx, y: y + height },
      children: h.line.class("oa-arcade-border-line").attrs({
        x1: String(x),
        y1: String(y + height),
        x2: String(x + width),
        y2: String(y + height),
        "stroke-width": sw,
        "data-edge": "bottom"
      })
    })
  )
}

export const ArcadeFrameMountProps = {
  width: Schema.optional(Schema.Number),
  height: Schema.optional(Schema.Number),
  strokeWidth: Schema.optional(Schema.Number),
  internalSquareBorderWidth: Schema.optional(Schema.Number),
  internalSquareSize: Schema.optional(Schema.Number),
  visible: Schema.optional(Schema.Boolean),
  highlighted: Schema.optional(Schema.Boolean),
  alwaysShowBackground: Schema.optional(Schema.Boolean),
  alwaysShowBorder: Schema.optional(Schema.Boolean),
  durationMs: Schema.optional(Schema.Number)
}

export interface ArcadeFrameMountInput {
  readonly width?: number | undefined
  readonly height?: number | undefined
  readonly strokeWidth?: number | undefined
  readonly internalSquareBorderWidth?: number | undefined
  readonly internalSquareSize?: number | undefined
  readonly visible?: boolean | undefined
  readonly highlighted?: boolean | undefined
  readonly alwaysShowBackground?: boolean | undefined
  readonly alwaysShowBorder?: boolean | undefined
  readonly durationMs?: number | undefined
}

const isReducedMotion = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches

export const AttachArcadeFrame = Mount.makeStream(
  "openagents/AttachArcadeFrame",
  { args: ArcadeFrameMountProps },
  (hostEl: HTMLElement, props) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined" || typeof document === "undefined") {
            return () => {}
          }
          const canvasEl = hostEl.querySelector<HTMLElement>(".oa-arcade-frame-canvas") ?? hostEl
          const svg = document.createElementNS(SVG_NS, "svg")
          svg.setAttribute("class", "oa-arcade-frame-svg")
          svg.setAttribute("aria-hidden", "true")

          const bgRect = document.createElementNS(SVG_NS, "rect")
          bgRect.setAttribute("class", "oa-arcade-frame-bg")
          const glowRect = document.createElementNS(SVG_NS, "rect")
          glowRect.setAttribute("class", "oa-arcade-frame-highlight")

          const corners: Array<{
            readonly corner: ArcadeCornerType
            readonly group: SVGGElement
            readonly rect: SVGRectElement
          }> = (["topLeft", "topRight", "bottomLeft", "bottomRight"] as const).map((corner) => {
            const group = document.createElementNS(SVG_NS, "g")
            group.setAttribute("class", "oa-arcade-scaler")
            group.setAttribute("data-corner-group", corner)
            const rect = document.createElementNS(SVG_NS, "rect")
            rect.setAttribute("class", "oa-arcade-frame-square")
            rect.setAttribute("fill", "none")
            rect.setAttribute("data-corner", corner)
            group.appendChild(rect)
            return { corner, group, rect }
          })

          const edges: Array<{
            readonly edge: "top" | "right" | "bottom" | "left"
            readonly type: "scaleX" | "scaleY"
            readonly group: SVGGElement
            readonly line: SVGLineElement
          }> = (
            [
              ["top", "scaleX"],
              ["left", "scaleY"],
              ["right", "scaleY"],
              ["bottom", "scaleX"]
            ] as const
          ).map(([edge, type]) => {
            const group = document.createElementNS(SVG_NS, "g")
            group.setAttribute("class", "oa-arcade-scaler")
            group.setAttribute("data-edge-group", edge)
            const line = document.createElementNS(SVG_NS, "line")
            line.setAttribute("class", "oa-arcade-border-line")
            line.setAttribute("data-edge", edge)
            group.appendChild(line)
            return { edge, type, group, line }
          })

          // Exact Skia `Frame.tsx:174-233` painter's order (back -> front):
          //   1. 4 `FrameSquare`s at the corners
          //   2. `AnimatedRectBorder` (4 edge lines)
          //   3. Opaque `almostBlack` (`--oa-void`) interior rect — masks out the
          //      inner half of every `FrameSquare`, leaving sleek outer `cyan400`
          //      L-brackets (`┌ ┐ └ ┘`) with zero hollow squares inside!
          //   4. Luminous `borderColor` (`--oa-arcade-border`) fill (`0.2` rest,
          //      `0.7` highlighted, `0.1` `alwaysShowBackground` floor)
          svg.append(
            ...corners.map((c) => c.group),
            ...edges.map((e) => e.group),
            bgRect,
            glowRect
          )
          canvasEl.replaceChildren(svg)

          const animations: Array<Animation> = []
          const readVisible = (): boolean => {
            const attr = hostEl.getAttribute("data-visible")
            if (attr === "false") return false
            if (attr === "true") return true
            return props.visible !== false
          }
          const readAlwaysBorder = (): boolean =>
            props.alwaysShowBorder === true || hostEl.getAttribute("data-always-border") === "true"
          const readAlwaysBg = (): boolean =>
            props.alwaysShowBackground === true || hostEl.getAttribute("data-always-bg") === "true"

          let prevVisible = readVisible()
          let hasRevealed = false

          const cancelAnimations = () => {
            while (animations.length > 0) {
              try {
                animations.pop()?.cancel()
              } catch {
                // ignore detached cancel errors
              }
            }
          }

          const syncHighlight = () => {
            const isHighlighted =
              props.highlighted === true ||
              hostEl.getAttribute("data-highlighted") === "true" ||
              hostEl.closest("[data-highlighted='true']") !== null
            const visible = readVisible()
            const alwaysBg = readAlwaysBg()
            // Exact Skia `Frame.tsx:157-165`:
            // highlightedProgress = isHighlighted ? 0.7 : 0.2
            // backgroundOpacity = max(scale * highlightedProgress, alwaysShowBackground ? 0.1 : 0)
            const floor = alwaysBg ? 0.1 : 0
            const base = isHighlighted ? 0.7 : 0.2
            const targetOpacity = visible ? Math.max(base, floor) : floor
            glowRect.style.opacity = String(targetOpacity)
          }

          const animateVisibility = (fromVisible: boolean, toVisible: boolean) => {
            const finalScale = toVisible ? 1 : 0
            const alwaysBorder = readAlwaysBorder()
            const borderScale = alwaysBorder ? 1 : finalScale
            for (const c of corners) {
              c.group.style.transform = `scale(${finalScale})`
            }
            for (const e of edges) {
              e.group.style.transform =
                e.type === "scaleX" ? `scaleX(${borderScale})` : `scaleY(${borderScale})`
            }
            syncHighlight()

            if (!isReducedMotion() && typeof svg.animate === "function") {
              const duration = Math.max(100, props.durationMs ?? 200)
              const fromS = fromVisible ? 1 : 0
              const toS = toVisible ? 1 : 0
              cancelAnimations()
              for (const c of corners) {
                animations.push(
                  c.group.animate(
                    [{ transform: `scale(${fromS})` }, { transform: `scale(${toS})` }],
                    { duration, easing: FRAME_EASE, fill: "both" }
                  )
                )
              }
              if (!alwaysBorder) {
                for (const e of edges) {
                  const from = e.type === "scaleX" ? `scaleX(${fromS})` : `scaleY(${fromS})`
                  const to = e.type === "scaleX" ? `scaleX(${toS})` : `scaleY(${toS})`
                  animations.push(
                    e.group.animate([{ transform: from }, { transform: to }], {
                      duration,
                      easing: FRAME_EASE,
                      fill: "both"
                    })
                  )
                }
              }
            }
          }

          const layout = () => {
            const rect = hostEl.getBoundingClientRect()
            const w = Math.max(16, Math.round(props.width ?? (rect.width || hostEl.clientWidth || 200)))
            const h = Math.max(16, Math.round(props.height ?? (rect.height || hostEl.clientHeight || 60)))
            const sqBorder = props.internalSquareBorderWidth ?? 3
            const strokeWidth = props.strokeWidth ?? 1.5
            const containerW = Math.max(4, w - sqBorder * 2)
            const containerH = Math.max(4, h - sqBorder * 2)
            const ox = (w - containerW) / 2
            const oy = (h - containerH) / 2
            const rawSqSize = props.internalSquareSize ?? w * 0.1
            const sqSize = Math.max(6, Math.min(Math.min(w, h) * 0.45, rawSqSize))

            svg.setAttribute("viewBox", `0 0 ${w} ${h}`)
            svg.setAttribute("width", String(w))
            svg.setAttribute("height", String(h))

            for (const target of [bgRect, glowRect]) {
              target.setAttribute("x", String(ox))
              target.setAttribute("y", String(oy))
              target.setAttribute("width", String(containerW))
              target.setAttribute("height", String(containerH))
            }

            const cornerCoords: Record<
              ArcadeCornerType,
              { readonly x: number; readonly y: number; readonly ox: number; readonly oy: number }
            > = {
              topLeft: { x: ox / 2, y: oy / 2, ox: 0, oy: 0 },
              topRight: { x: w - sqSize - ox / 2, y: oy / 2, ox: w, oy: 0 },
              bottomLeft: { x: ox / 2, y: h - sqSize - oy / 2, ox: 0, oy: h },
              bottomRight: { x: w - sqSize - ox / 2, y: h - sqSize - oy / 2, ox: w, oy: h }
            }

            const visible = readVisible()
            const finalScale = visible ? 1 : 0
            for (const c of corners) {
              const coord = cornerCoords[c.corner]
              c.rect.setAttribute("x", String(coord.x))
              c.rect.setAttribute("y", String(coord.y))
              c.rect.setAttribute("width", String(sqSize))
              c.rect.setAttribute("height", String(sqSize))
              c.rect.setAttribute("stroke-width", String(sqBorder))
              c.group.style.transformOrigin = `${coord.ox}px ${coord.oy}px`
              c.group.style.transform = `scale(${finalScale})`
            }

            const borderScale = readAlwaysBorder() ? 1 : finalScale
            const cx = ox + containerW / 2
            const cy = oy + containerH / 2
            const edgeSpecs = {
              top: { x1: ox, y1: oy, x2: ox + containerW, y2: oy, ox: cx, oy },
              left: { x1: ox, y1: oy, x2: ox, y2: oy + containerH, ox, oy: cy },
              right: {
                x1: ox + containerW,
                y1: oy,
                x2: ox + containerW,
                y2: oy + containerH,
                ox: ox + containerW,
                oy: cy
              },
              bottom: {
                x1: ox,
                y1: oy + containerH,
                x2: ox + containerW,
                y2: oy + containerH,
                ox: cx,
                oy: oy + containerH
              }
            } as const

            for (const e of edges) {
              const s = edgeSpecs[e.edge]
              e.line.setAttribute("x1", String(s.x1))
              e.line.setAttribute("y1", String(s.y1))
              e.line.setAttribute("x2", String(s.x2))
              e.line.setAttribute("y2", String(s.y2))
              e.line.setAttribute("stroke-width", String(strokeWidth))
              e.group.style.transformOrigin = `${s.ox}px ${s.oy}px`
              e.group.style.transform =
                e.type === "scaleX" ? `scaleX(${borderScale})` : `scaleY(${borderScale})`
            }

            syncHighlight()

            if (!hasRevealed) {
              hasRevealed = true
              prevVisible = visible
              if (visible && !isReducedMotion() && typeof svg.animate === "function") {
                animateVisibility(false, true)
              }
            }
          }

          layout()

          const resizeObserver =
            typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => layout()) : null
          resizeObserver?.observe(hostEl)

          const attrObserver =
            typeof MutationObserver !== "undefined"
              ? new MutationObserver(() => {
                  const nextVisible = readVisible()
                  if (nextVisible !== prevVisible) {
                    const wasVisible = prevVisible
                    prevVisible = nextVisible
                    animateVisibility(wasVisible, nextVisible)
                  } else {
                    syncHighlight()
                  }
                })
              : null
          attrObserver?.observe(hostEl, {
            attributes: true,
            attributeFilter: ["data-highlighted", "data-visible", "data-always-border", "data-always-bg"]
          })
          const parentButton = hostEl.closest("button")
          if (parentButton && parentButton !== hostEl) {
            attrObserver?.observe(parentButton, {
              attributes: true,
              attributeFilter: ["data-highlighted"]
            })
          }

          const unsubscribeTheme = subscribeColorThemeChanges(() => {
            syncHighlight()
          })

          return () => {
            cancelAnimations()
            resizeObserver?.disconnect()
            attrObserver?.disconnect()
            unsubscribeTheme()
            canvasEl.replaceChildren()
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export interface ArcadeFrameOptions<Msg, R = never> extends ArcadeFrameMountInput {
  readonly key?: string | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
  readonly attrs?: Readonly<Record<string, string | undefined>> | undefined
  readonly children?: UiSlot<Msg, R> | undefined
}

/**
 * Pixel-faithful port of `OpenAgentsInc/arcade` `Frame`:
 * 4 corner `FrameSquare`s + center-origin `AnimatedRectBorder` drawn behind the
 * opaque `--oa-void` mask rect (producing outer `cyan400` L-brackets) and a
 * `0.2 -> 0.7` `borderColor` HUD glow fill animated over `200 ms`.
 */
export const ArcadeFrame = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ArcadeFrameOptions<Msg, R>
) => {
  const { key, className, testId, attrs, children, ...mountProps } = options
  const cls = className ? `oa-arcade-frame ${className}` : "oa-arcade-frame"
  const styleObj: Record<string, string> = {}
  if (mountProps.width !== undefined) styleObj["width"] = `${mountProps.width}px`
  if (mountProps.height !== undefined) styleObj["height"] = `${mountProps.height}px`

  const node = h.div
    .class(cls)
    .style(styleObj)
    .attrs({
      ...attrs,
      "data-visible": mountProps.visible === false ? "false" : "true",
      "data-highlighted": mountProps.highlighted ? "true" : "false",
      "data-always-border": mountProps.alwaysShowBorder ? "true" : undefined,
      "data-always-bg": mountProps.alwaysShowBackground ? "true" : undefined,
      "data-testid": testId ?? attrs?.["data-testid"]
    })
    .onMount(AttachArcadeFrame(mountProps).pipe(Mount.map((never) => never)))
    .children(
      h.span.class("oa-arcade-frame-canvas").attr("aria-hidden", "true"),
      children !== undefined ? h.div.class("oa-arcade-frame-content").children(children) : null
    )

  return key !== undefined ? node.key(key) : node
}
