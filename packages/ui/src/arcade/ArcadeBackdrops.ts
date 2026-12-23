import { Effect, Queue, Schema, Stream } from "effect"
import { Component, Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import {
  ARCADE_TOKENS,
  DARKLIT_TOKENS,
  getActiveColorTheme,
  PSIONIC_TOKENS,
  subscribeColorThemeChanges
} from "../Theme.ts"
import type { UiSlot } from "../types.ts"

const cityAssetUrl = (() => {
  try {
    return new URL("../../assets/city-cyan.png", import.meta.url).href
  } catch {
    return ""
  }
})()

const splashLogoAssetUrl = (() => {
  try {
    return new URL("../../assets/arcade-splash-logo.png", import.meta.url).href
  } catch {
    return ""
  }
})()

export const AttachArcadeSpotlight = Mount.makeStream(
  "openagents/AttachArcadeSpotlight",
  { args: {} },
  (hostEl: HTMLElement) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined" || typeof document === "undefined") {
            return () => {}
          }
          const holder = hostEl.querySelector<HTMLElement>(".oa-arcade-spotlight-canvas") ?? hostEl
          const canvas = document.createElement("canvas")
          canvas.setAttribute("aria-hidden", "true")
          holder.replaceChildren(canvas)

          const paint = () => {
            const rect = hostEl.getBoundingClientRect()
            const w = Math.max(80, Math.round(rect.width || 360))
            const h = Math.max(80, Math.round(rect.height || 260))
            const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1))
            canvas.width = Math.round(w * dpr)
            canvas.height = Math.round(h * dpr)
            canvas.style.width = `${w}px`
            canvas.style.height = `${h}px`

            const ctx = canvas.getContext("2d")
            if (!ctx) return
            const themeEl = hostEl.closest("[data-color-theme]")
            const themeAttr = themeEl?.getAttribute("data-color-theme") ?? getActiveColorTheme()
            const isPsionic = themeAttr === "psionic"
            const isDarklit = themeAttr === "darklit"
            const baseVoid = isDarklit
              ? DARKLIT_TOKENS.void
              : isPsionic
                ? PSIONIC_TOKENS.void
                : ARCADE_TOKENS.black
            const spotCore = isPsionic
              ? PSIONIC_TOKENS.spotlightCore
              : isDarklit
                ? "rgba(255, 255, 255, 0.03)"
                : ARCADE_TOKENS.spotlightCore
            ctx.save()
            ctx.scale(dpr, dpr)
            ctx.fillStyle = baseVoid
            ctx.fillRect(0, 0, w, h)

            // In Psionic mode keep a pure obsidian stage (no light-blue fog or inverted alpha halo).
            if (!isPsionic) {
              // Radial stage glow centered at `(w / 2, h / 3.2)`, `r = Math.max(w / 2, h * 0.45)`.
              const r = Math.max(w / 2, h * 0.45)
              const cx = w / 2
              const cy = h / 3.2
              const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r)
              grad.addColorStop(0, spotCore)
              grad.addColorStop(1, baseVoid)
              ctx.fillStyle = grad
              ctx.beginPath()
              ctx.arc(cx, cy, r, 0, Math.PI * 2)
              ctx.fill()
            }
            ctx.restore()
          }

          paint()
          const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => paint()) : null
          ro?.observe(hostEl)
          const unsub = subscribeColorThemeChanges(() => paint())
          return () => {
            ro?.disconnect()
            unsub()
            holder.replaceChildren()
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export interface ArcadeSpotlightOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly children?: UiSlot<Msg, R> | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Port of `OpenAgentsInc/arcade` `Spotlight`: `rgba(0, 42, 59, 0.7) -> #000000`
 * radial Canvas2D stage glow centered at `(w / 2, h / 3.2)`.
 */
export const ArcadeSpotlight = <Msg, R = never>(
  h: Html.H<Msg>,
  options?: ArcadeSpotlightOptions<Msg, R> | undefined
) => {
  const cls = options?.className
    ? `oa-arcade-spotlight ${options.className}`
    : "oa-arcade-spotlight"
  const node = h.div
    .class(cls)
    .attrs({ "data-testid": options?.testId })
    .onMount(AttachArcadeSpotlight({}).pipe(Mount.map((never) => never)))
    .children(
      h.span.class("oa-arcade-spotlight-canvas").attr("aria-hidden", "true"),
      options?.children !== undefined
        ? h.div.class("oa-arcade-spotlight-content").children(options.children)
        : null
    )
  return options?.key !== undefined ? node.key(options.key) : node
}

export interface ArcadeCityBackgroundOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly imageUrl?: string | undefined
  readonly veilOpacity?: number | undefined
  readonly children?: UiSlot<Msg, R> | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Port of `OpenAgentsInc/arcade` `CityBackground`: original `city-cyan.png`
 * cyberpunk skyline behind an obsidian `rgba(0, 0, 0, 0.75)` veil.
 */
export const ArcadeCityBackground = <Msg, R = never>(
  h: Html.H<Msg>,
  options?: ArcadeCityBackgroundOptions<Msg, R> | undefined
) => {
  const src = options?.imageUrl ?? cityAssetUrl
  const veilAlpha = Math.max(0, Math.min(1, options?.veilOpacity ?? 0.75))
  const cls = options?.className
    ? `oa-arcade-city-bg ${options.className}`
    : "oa-arcade-city-bg"

  const skylineFallback = h.svg
    .class("oa-arcade-city-vector")
    .attrs({ viewBox: "0 0 640 360", preserveAspectRatio: "xMidYMid slice", "aria-hidden": "true" })
    .children(
      h.rect.attrs({ x: "0", y: "0", width: "640", height: "360", class: "oa-arcade-city-sky" }),
      h.path.attrs({
        class: "oa-arcade-city-towers",
        d: "M0 260 H70 V110 H125 V190 H165 V80 H215 V230 H260 V130 H305 V45 H335 V130 H380 V220 H425 V95 H485 V175 H535 V70 H640 V360 H0 Z"
      }),
      h.path.attrs({
        class: "oa-arcade-city-grid",
        d: "M240 260 L60 360 M280 260 L180 360 M320 260 L320 360 M360 260 L460 360 M400 260 L580 360 M120 295 H520 M60 330 H580"
      })
    )

  const node = h.div
    .class(cls)
    .attrs({ "data-testid": options?.testId })
    .children(
      skylineFallback,
      src.length > 0
        ? h.img.class("oa-arcade-city-img").attrs({
            src,
            alt: "",
            "aria-hidden": "true",
            decoding: "async"
          })
        : null,
      h.span
        .class("oa-arcade-city-veil")
        .style({ opacity: veilAlpha.toFixed(2) })
        .attr("aria-hidden", "true"),
      options?.children !== undefined
        ? h.div.class("oa-arcade-city-content").children(options.children)
        : null
    )

  return options?.key !== undefined ? node.key(options.key) : node
}

export const AttachArcadeSplashDissolve = Mount.makeStream(
  "openagents/AttachArcadeSplashDissolve",
  {
    args: {
      holdMs: Schema.Number,
      maxBlurPx: Schema.Number,
      stepPx: Schema.Number,
      tickMs: Schema.Number
    }
  },
  (hostEl: HTMLElement, props) =>
    Stream.callback<"complete">((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined") return () => {}
          const emblem = hostEl.querySelector<HTMLElement>(".oa-arcade-splash-emblem")
          if (!emblem) return () => {}

          const reducedMotion =
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches

          if (reducedMotion) {
            hostEl.setAttribute("data-dissolve-state", "complete")
            Queue.offerUnsafe(queue, "complete")
            return () => {}
          }

          let blur = 0
          let holdTimer: ReturnType<typeof setTimeout> | null = null
          let stepTimer: ReturnType<typeof setTimeout> | null = null
          const maxBlur = Math.max(20, props.maxBlurPx)
          const stepPx = Math.max(1, props.stepPx)
          const tickMs = Math.max(10, props.tickMs)

          const advance = () => {
            blur = Math.min(maxBlur, blur + stepPx)
            const ratio = blur / maxBlur
            emblem.style.filter = `blur(${blur.toFixed(1)}px)`
            emblem.style.opacity = (1 - ratio * 0.94).toFixed(3)
            hostEl.setAttribute("data-blur", String(Math.round(blur)))
            if (blur >= maxBlur) {
              hostEl.setAttribute("data-dissolve-state", "complete")
              Queue.offerUnsafe(queue, "complete")
              return
            }
            stepTimer = setTimeout(advance, tickMs)
          }

          hostEl.setAttribute("data-dissolve-state", "holding")
          holdTimer = setTimeout(() => {
            hostEl.setAttribute("data-dissolve-state", "dissolving")
            advance()
          }, Math.max(0, props.holdMs))

          return () => {
            if (holdTimer !== null) clearTimeout(holdTimer)
            if (stepTimer !== null) clearTimeout(stepTimer)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export interface ArcadeSplashDissolveOptions<Msg> {
  readonly key?: string | undefined
  readonly holdMs?: number | undefined
  readonly maxBlurPx?: number | undefined
  readonly stepPx?: number | undefined
  readonly tickMs?: number | undefined
  readonly logoUrl?: string | undefined
  readonly wordmark?: string | undefined
  readonly onComplete?: Msg | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Port of `OpenAgentsInc/arcade` `SplashScreen` (`app/screens/SplashScreen/SplashScreen.tsx`):
 * `212×212` `bootsplash_logo.png` (`arcade-splash-logo.png`) on `#000000`, `500 ms`
 * hold followed by progressive `+2px / 20ms` Gaussian blur dissolve up to `300px`.
 */
export const ArcadeSplashDissolve = <Msg>(
  h: Html.H<Msg>,
  options?: ArcadeSplashDissolveOptions<Msg> | undefined
) => {
  const holdMs = options?.holdMs ?? 500
  const maxBlurPx = options?.maxBlurPx ?? 300
  const stepPx = options?.stepPx ?? 2
  const tickMs = options?.tickMs ?? 20
  const src = options?.logoUrl ?? splashLogoAssetUrl
  const cls = options?.className
    ? `oa-arcade-splash ${options.className}`
    : "oa-arcade-splash"

  const emblemVisual =
    src.length > 0
      ? h.img.class("oa-arcade-splash-img").attrs({
          src,
          width: "212",
          height: "212",
          alt: "",
          "aria-hidden": "true"
        })
      : h.svg
          .class("oa-arcade-splash-svg")
          .attrs({ viewBox: "0 0 212 212", width: "212", height: "212", "aria-hidden": "true" })
          .children(
            h.circle.attrs({
              class: "oa-arcade-splash-stroke",
              cx: "106",
              cy: "106",
              r: "72",
              fill: "none",
              "stroke-width": "12"
            })
          )

  const node = h.div
    .class(cls)
    .attrs({
      "data-dissolve-state": "ready",
      "data-blur": "0",
      "data-testid": options?.testId
    })
    .onMount(
      AttachArcadeSplashDissolve({ holdMs, maxBlurPx, stepPx, tickMs }).pipe(
        Mount.map((ev) =>
          ev === "complete" && options?.onComplete !== undefined
            ? options.onComplete
            : Component.noop
        )
      )
    )
    .children(
      h.div.class("oa-arcade-splash-emblem").children(
        emblemVisual,
        options?.wordmark
          ? h.span
              .class("oa-arcade-wordmark")
              .attrs({ "data-accent-font": "true" })
              .children(options.wordmark)
          : null
      )
    )

  return options?.key !== undefined ? node.key(options.key) : node
}
