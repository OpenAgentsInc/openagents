import { Effect, Queue, Schema, Stream } from "effect"
import { Component, Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Icon } from "../Icon.ts"
import type { UiSlot } from "../types.ts"
import { ArcadeAnimatedDonut } from "./ArcadeAnimatedDonut.ts"

export const clampSwipeValue = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value))

export const AttachArcadeSwipeable = Mount.makeStream(
  "openagents/AttachArcadeSwipeable",
  {
    args: {
      swipeDirection: Schema.Literals(["left", "right"]),
      maxScrollableAmount: Schema.Number,
      disabled: Schema.Boolean
    }
  },
  (hostEl: HTMLElement, props) =>
    Stream.callback<"complete">((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined") return () => {}
          const trackEl = hostEl.querySelector<HTMLElement>(".oa-arcade-swipe-content")
          const revealEl = hostEl.querySelector<HTMLElement>(".oa-arcade-swipe-reveal")
          const donutHost = hostEl.querySelector<HTMLElement>(".oa-arcade-donut")
          if (!trackEl) return () => {}

          const maxAmount = Math.max(36, props.maxScrollableAmount)
          const minTx = props.swipeDirection === "left" ? -maxAmount : 0
          const maxTx = props.swipeDirection === "right" ? maxAmount : 0

          let startX = 0
          let startY = 0
          let currentTx = 0
          let activePointerId: number | null = null
          let dragging = false
          let snapRaf: number | null = null

          const applyTranslation = (tx: number) => {
            currentTx = tx
            const progress = clampSwipeValue(Math.abs(tx) / maxAmount, 0, 1)
            const donutPct = progress * progress
            const swiped = progress >= 1

            trackEl.style.transform = `translate3d(${tx.toFixed(1)}px, 0, 0)`
            hostEl.setAttribute("data-swipe-progress", progress.toFixed(3))
            hostEl.setAttribute("data-fully-swiped", swiped ? "true" : "false")
            donutHost?.setAttribute("data-progress", donutPct.toFixed(4))
            donutHost?.setAttribute("aria-valuenow", String(Math.round(donutPct * 100)))
            if (donutHost) {
              // Exact `SwipeableItem/index.tsx:101-116`: donut pops to scale(2) & fades at completion
              donutHost.style.transform = swiped ? "scale(2)" : "scale(1)"
              donutHost.style.opacity = swiped ? "0" : "1"
            }

            if (revealEl) {
              // Exact `SwipeableItem/index.tsx:78-97`: appears at `progress > 0.3`, translates `tx / 10`
              revealEl.style.opacity = progress > 0.3 ? "1" : "0"
              revealEl.style.transform = `translate3d(${(tx / 10).toFixed(1)}px, 0, 0)`
            }
          }

          const animateBackToZero = () => {
            if (typeof window.requestAnimationFrame !== "function") {
              applyTranslation(0)
              return
            }
            let velocity = 0
            const step = () => {
              const force = -220 * currentTx - 22 * velocity
              const accel = force / 0.5
              velocity += accel * (1 / 60)
              const next = currentTx + velocity * (1 / 60)
              if (
                (currentTx > 0 && next <= 0) ||
                (currentTx < 0 && next >= 0) ||
                Math.abs(next) < 0.6
              ) {
                applyTranslation(0)
                snapRaf = null
                return
              }
              applyTranslation(next)
              snapRaf = window.requestAnimationFrame(step)
            }
            snapRaf = window.requestAnimationFrame(step)
          }

          const onPointerDown = (event: PointerEvent) => {
            if (props.disabled || event.button !== 0) return
            if ((event.target as HTMLElement | null)?.closest(".oa-arcade-swipe-key-action")) return
            if (snapRaf !== null) {
              window.cancelAnimationFrame(snapRaf)
              snapRaf = null
            }
            activePointerId = event.pointerId
            startX = event.clientX - currentTx
            startY = event.clientY
            dragging = false
          }

          const onPointerMove = (event: PointerEvent) => {
            if (activePointerId !== event.pointerId || props.disabled) return
            const dx = event.clientX - startX
            const dy = event.clientY - startY
            if (!dragging) {
              if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
                activePointerId = null
                return
              }
              if (Math.abs(dx) < 10) return
              dragging = true
              try {
                hostEl.setPointerCapture?.(event.pointerId)
              } catch {
                // synthetic PointerEvents in headless tests may have no active pointer id
              }
            }
            applyTranslation(clampSwipeValue(dx, minTx, maxTx))
          }

          const finishGesture = (event: PointerEvent) => {
            if (activePointerId !== event.pointerId) return
            activePointerId = null
            if (!dragging) return
            dragging = false
            const progress = clampSwipeValue(Math.abs(currentTx) / maxAmount, 0, 1)
            if (progress >= 1) {
              Queue.offerUnsafe(queue, "complete")
            }
            animateBackToZero()
          }

          hostEl.addEventListener("pointerdown", onPointerDown)
          window.addEventListener("pointermove", onPointerMove)
          window.addEventListener("pointerup", finishGesture)
          window.addEventListener("pointercancel", finishGesture)

          return () => {
            if (snapRaf !== null && typeof window.cancelAnimationFrame === "function") {
              window.cancelAnimationFrame(snapRaf)
            }
            hostEl.removeEventListener("pointerdown", onPointerDown)
            window.removeEventListener("pointermove", onPointerMove)
            window.removeEventListener("pointerup", finishGesture)
            window.removeEventListener("pointercancel", finishGesture)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export interface ArcadeSwipeableItemOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly swipeDirection?: "left" | "right" | undefined
  readonly maxScrollableAmount?: number | undefined
  readonly disabled?: boolean | undefined
  readonly actionLabel?: string | undefined
  readonly onSwipeComplete?: Msg | undefined
  readonly children: UiSlot<Msg, R>
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Port of `OpenAgentsInc/arcade` `SwipeableItem`: horizontal pan gesture with
 * `[-10, 10]` deadzone, `35×35` `cyan950` badge + `rgba(255,255,255,0.5)`
 * `ArcadeAnimatedDonut` (`radius: 17.5, strokeWidth: 3`), clamped `mass: 0.5`
 * spring snap-back, and accessible keyboard trigger.
 */
export const ArcadeSwipeableItem = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ArcadeSwipeableItemOptions<Msg, R>
) => {
  const direction = options.swipeDirection ?? "left"
  const maxScrollableAmount = options.maxScrollableAmount ?? 100
  const actionLabel = options.actionLabel ?? "Reply"
  const testId = options.testId ?? "arcade-swipeable-item"
  const cls = options.className
    ? `oa-arcade-swipe ${options.className}`
    : "oa-arcade-swipe"

  let fallbackBtn = h.button
    .class("oa-arcade-swipe-key-action")
    .attrs({
      type: "button",
      "aria-label": actionLabel,
      "data-testid": `${testId}-action`
    })
    .prop("disabled", Boolean(options.disabled))
    .children(
      Icon(h, {
        name: direction === "left" ? "arrow-left" : "arrow-right",
        size: 14
      })
    )

  if (options.onSwipeComplete !== undefined && !options.disabled) {
    fallbackBtn = fallbackBtn.on("click", options.onSwipeComplete)
  }

  const node = h.div
    .class(cls)
    .attrs({
      "data-direction": direction,
      "data-swipe-progress": "0.000",
      "data-fully-swiped": "false",
      "data-testid": testId
    })
    .onMount(
      AttachArcadeSwipeable({
        swipeDirection: direction,
        maxScrollableAmount,
        disabled: Boolean(options.disabled)
      }).pipe(
        Mount.map((ev) =>
          ev === "complete" && options.onSwipeComplete !== undefined
            ? options.onSwipeComplete
            : Component.noop
        )
      )
    )
    .children(
      h.div
        .class("oa-arcade-swipe-reveal")
        .attrs({ "aria-hidden": "true", "data-side": direction })
        .children(
          h.span.class("oa-arcade-swipe-badge").children(
            Icon(h, {
              name: direction === "left" ? "arrow-left" : "arrow-right",
              size: 14
            })
          ),
          ArcadeAnimatedDonut(h, {
            percentageComplete: 0,
            radius: 17.5,
            strokeWidth: 3,
            tone: "swipe",
            label: actionLabel
          })
        ),
      h.div.class("oa-arcade-swipe-content").children(options.children),
      options.onSwipeComplete !== undefined ? fallbackBtn : null
    )

  return options.key !== undefined ? node.key(options.key) : node
}

export const AttachArcadeTouchableFeedback = Mount.makeStream(
  "openagents/AttachArcadeTouchableFeedback",
  { args: { disabled: Schema.Boolean } },
  (hostEl: HTMLElement, props) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined") return () => {}
          const setPressed = (active: boolean) => {
            hostEl.setAttribute("data-pressed", !props.disabled && active ? "true" : "false")
          }
          const down = () => setPressed(true)
          const up = () => setPressed(false)
          const keyDown = (e: KeyboardEvent) => {
            if (e.key === "Enter" || e.key === " ") setPressed(true)
          }
          const keyUp = (e: KeyboardEvent) => {
            if (e.key === "Enter" || e.key === " ") setPressed(false)
          }

          hostEl.addEventListener("pointerdown", down)
          hostEl.addEventListener("pointerup", up)
          hostEl.addEventListener("pointercancel", up)
          hostEl.addEventListener("pointerleave", up)
          hostEl.addEventListener("keydown", keyDown)
          hostEl.addEventListener("keyup", keyUp)
          hostEl.addEventListener("blur", up)

          return () => {
            hostEl.removeEventListener("pointerdown", down)
            hostEl.removeEventListener("pointerup", up)
            hostEl.removeEventListener("pointercancel", up)
            hostEl.removeEventListener("pointerleave", up)
            hostEl.removeEventListener("keydown", keyDown)
            hostEl.removeEventListener("keyup", keyUp)
            hostEl.removeEventListener("blur", up)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export interface ArcadeTouchableFeedbackOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly disabled?: boolean | undefined
  readonly onClick?: Msg | undefined
  readonly ariaLabel?: string | undefined
  readonly children: UiSlot<Msg, R>
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Port of `OpenAgentsInc/arcade` `TouchableFeedback`: smooth `100 ms` press
 * `rgba(69, 210, 255, 0.11)` wash wrapper for touch/pointer/keyboard surfaces.
 */
export const ArcadeTouchableFeedback = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ArcadeTouchableFeedbackOptions<Msg, R>
) => {
  const cls = options.className
    ? `oa-arcade-touchable ${options.className}`
    : "oa-arcade-touchable"

  if (options.onClick !== undefined) {
    let btn = h.button
      .class(cls)
      .attrs({
        type: "button",
        "aria-label": options.ariaLabel,
        "data-pressed": "false",
        "data-testid": options.testId
      })
      .prop("disabled", Boolean(options.disabled))
      .onMount(
        AttachArcadeTouchableFeedback({ disabled: Boolean(options.disabled) }).pipe(
          Mount.map((never) => never)
        )
      )
      .children(options.children)

    if (!options.disabled) {
      btn = btn.on("click", options.onClick)
    }
    return options.key !== undefined ? btn.key(options.key) : btn
  }

  const div = h.div
    .class(cls)
    .attrs({
      "data-pressed": "false",
      "data-testid": options.testId
    })
    .onMount(
      AttachArcadeTouchableFeedback({ disabled: Boolean(options.disabled) }).pipe(
        Mount.map((never) => never)
      )
    )
    .children(options.children)

  return options.key !== undefined ? div.key(options.key) : div
}
