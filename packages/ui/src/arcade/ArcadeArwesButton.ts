import { Effect, Queue, Schema, Stream } from "effect"
import { Component, Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import type { UiSlot } from "../types.ts"
import { ArcadeActivityIndicator } from "./ArcadeActivityIndicator.ts"
import { ArcadeFrame, type ArcadeFrameMountInput } from "./ArcadeFrame.ts"

export const AttachArcadeArwesButton = Mount.makeStream(
  "openagents/AttachArcadeArwesButton",
  { args: { disabled: Schema.optional(Schema.Boolean) } },
  (hostEl: HTMLElement, props) =>
    Stream.callback<"pressIn">((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined") return () => {}

          const setHighlighted = (active: boolean) => {
            if (props.disabled) {
              hostEl.setAttribute("data-highlighted", "false")
              return
            }
            hostEl.setAttribute("data-highlighted", active ? "true" : "false")
          }

          const onPointerDown = () => {
            if (props.disabled) return
            setHighlighted(true)
            Queue.offerUnsafe(queue, "pressIn")
          }
          const onPointerEnd = () => setHighlighted(false)
          const onKeyDown = (event: KeyboardEvent) => {
            if (props.disabled) return
            if (event.key === "Enter" || event.key === " ") {
              setHighlighted(true)
              Queue.offerUnsafe(queue, "pressIn")
            }
          }
          const onKeyUp = (event: KeyboardEvent) => {
            if (event.key === "Enter" || event.key === " ") {
              setHighlighted(false)
            }
          }

          hostEl.addEventListener("pointerdown", onPointerDown)
          hostEl.addEventListener("pointerup", onPointerEnd)
          hostEl.addEventListener("pointercancel", onPointerEnd)
          hostEl.addEventListener("pointerleave", onPointerEnd)
          hostEl.addEventListener("keydown", onKeyDown)
          hostEl.addEventListener("keyup", onKeyUp)
          hostEl.addEventListener("blur", onPointerEnd)

          return () => {
            hostEl.removeEventListener("pointerdown", onPointerDown)
            hostEl.removeEventListener("pointerup", onPointerEnd)
            hostEl.removeEventListener("pointercancel", onPointerEnd)
            hostEl.removeEventListener("pointerleave", onPointerEnd)
            hostEl.removeEventListener("keydown", onKeyDown)
            hostEl.removeEventListener("keyup", onKeyUp)
            hostEl.removeEventListener("blur", onPointerEnd)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export interface ArcadeArwesButtonOptions<Msg, R = never> extends ArcadeFrameMountInput {
  readonly key?: string | undefined
  readonly size?: "sm" | "md" | undefined
  readonly block?: boolean | undefined
  readonly loading?: boolean | undefined
  readonly label?: string | undefined
  readonly ariaLabel?: string | undefined
  readonly disabled?: boolean | undefined
  readonly accentFont?: boolean | undefined
  readonly leftAccessory?: UiSlot<Msg, R> | undefined
  readonly rightAccessory?: UiSlot<Msg, R> | undefined
  readonly children?: UiSlot<Msg, R> | undefined
  readonly onClick?: Msg | undefined
  readonly onPressIn?: Msg | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
  readonly attrs?: Readonly<Record<string, string | undefined>> | undefined
}

/**
 * Port of `OpenAgentsInc/arcade` `ArwesButton`: accessible `<button>` wrapping
 * `ArcadeFrame` with instantaneous pointer/touch/keyboard highlight feedback.
 */
export const ArcadeArwesButton = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ArcadeArwesButtonOptions<Msg, R>
) => {
  const {
    key,
    size,
    block,
    loading,
    label,
    ariaLabel,
    disabled,
    accentFont,
    leftAccessory,
    rightAccessory,
    children,
    onClick,
    onPressIn,
    className,
    testId,
    attrs,
    ...frameProps
  } = options

  const isDisabled = Boolean(disabled || loading)
  const cls = className ? `oa-arcade-arwes-btn ${className}` : "oa-arcade-arwes-btn"
  const leadingSlot = loading
    ? ArcadeActivityIndicator(h, { type: "small", size: 14, strokeWidth: 2 })
    : leftAccessory

  let btn = h.button
    .class(cls)
    .attrs({
      ...attrs,
      type: "button",
      "aria-label": ariaLabel ?? attrs?.["aria-label"],
      "data-highlighted": frameProps.highlighted ? "true" : "false",
      "data-accent-font": accentFont ? "true" : undefined,
      "data-size": size,
      "data-block": block ? "true" : undefined,
      "data-loading": loading ? "true" : undefined,
      "data-testid": testId ?? attrs?.["data-testid"]
    })
    .prop("disabled", isDisabled)
    .onMount(
      AttachArcadeArwesButton({ disabled: isDisabled }).pipe(
        Mount.map((ev) => (ev === "pressIn" && onPressIn !== undefined ? onPressIn : Component.noop))
      )
    )
    .children(
      ArcadeFrame(h, {
        ...frameProps,
        alwaysShowBackground: frameProps.alwaysShowBackground ?? true,
        alwaysShowBorder: frameProps.alwaysShowBorder ?? false
      }),
      h.span.class("oa-arcade-arwes-btn-inner").children(
        leadingSlot !== undefined
          ? h.span.class("oa-arcade-arwes-btn-accessory").children(leadingSlot)
          : null,
        h.span.class("oa-arcade-arwes-btn-label").children(children ?? label ?? "Launch"),
        rightAccessory !== undefined
          ? h.span.class("oa-arcade-arwes-btn-accessory").children(rightAccessory)
          : null
      )
    )

  if (onClick !== undefined && !isDisabled) {
    btn = btn.on("click", onClick)
  }

  return key !== undefined ? btn.key(key) : btn
}
