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
 * Pixel-faithful port of `OpenAgentsInc/arcade` `ArwesButton`:
 * `200×60` (default) HUD button wrapping `ArcadeFrame` with outer `cyan400`
 * L-brackets, `0.2 -> 0.7` cyan interior press flash (`200 ms`), and bold white
 * typography (`size: "sm"` provides compact `36px` mobile action buttons).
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
    ? ArcadeActivityIndicator(h, { type: "small", size: 16, strokeWidth: 2 })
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
        alwaysShowBackground: frameProps.alwaysShowBackground ?? false,
        alwaysShowBorder: frameProps.alwaysShowBorder ?? false
      }),
      h.span.class("oa-arcade-arwes-btn-inner").children(
        leadingSlot !== undefined
          ? h.span.class("oa-arcade-arwes-btn-accessory").children(leadingSlot)
          : null,
        h.span.class("oa-arcade-arwes-btn-label").children(children ?? label ?? "Arcade"),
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

export const AttachArcadeArwesTextInput = Mount.makeStream(
  "openagents/AttachArcadeArwesTextInput",
  { args: { disabled: Schema.optional(Schema.Boolean) } },
  (hostEl: HTMLElement, props) =>
    Stream.callback<never>(() =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined") return () => {}
          const frameEl = hostEl.querySelector<HTMLElement>(".oa-arcade-frame")

          const setFocused = (focused: boolean) => {
            const active = !props.disabled && focused
            hostEl.setAttribute("data-focused", active ? "true" : "false")
            frameEl?.setAttribute("data-visible", active ? "true" : "false")
          }

          const onFocusIn = () => setFocused(true)
          const onFocusOut = () => setFocused(false)

          hostEl.addEventListener("focusin", onFocusIn)
          hostEl.addEventListener("focusout", onFocusOut)

          return () => {
            hostEl.removeEventListener("focusin", onFocusIn)
            hostEl.removeEventListener("focusout", onFocusOut)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export interface ArcadeArwesTextInputOptions<Msg> {
  readonly key?: string | undefined
  readonly value: string
  readonly onInput?: ((value: string) => Msg | undefined) | undefined
  readonly placeholder?: string | undefined
  readonly ariaLabel?: string | undefined
  readonly disabled?: boolean | undefined
  readonly focused?: boolean | undefined
  readonly internalSquareSize?: number | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Port of `OpenAgentsInc/arcade` `TextInput` (`app/components/TextInput/index.tsx`):
 * `60px` high `ArcadeFrame` input with `alwaysShowBackground`, `alwaysShowBorder`,
 * and `15px` outer `cyan400` corner L-brackets that snap out on focus (`visible={focused}`).
 */
export const ArcadeArwesTextInput = <Msg>(
  h: Html.H<Msg>,
  options: ArcadeArwesTextInputOptions<Msg>
) => {
  const isDisabled = Boolean(options.disabled)
  const initialFocused = Boolean(options.focused)
  const cls = options.className
    ? `oa-arcade-arwes-input-wrap ${options.className}`
    : "oa-arcade-arwes-input-wrap"

  let inputEl = h.input
    .class("oa-arcade-arwes-input")
    .attrs({
      type: "text",
      placeholder: options.placeholder ?? "Enter text",
      "aria-label": options.ariaLabel ?? options.placeholder ?? "Text input",
      "data-testid": options.testId ? `${options.testId}-field` : undefined
    })
    .prop("disabled", isDisabled)
    .value(options.value)

  const onInput = options.onInput
  if (onInput !== undefined && !isDisabled) {
    inputEl = inputEl.on("input", ({ value }) => onInput(value))
  }

  const node = h.div
    .class(cls)
    .attrs({
      "data-focused": initialFocused ? "true" : "false",
      "data-disabled": isDisabled ? "true" : undefined,
      "data-testid": options.testId
    })
    .onMount(
      AttachArcadeArwesTextInput({ disabled: isDisabled }).pipe(Mount.map((never) => never))
    )
    .children(
      ArcadeFrame(h, {
        visible: initialFocused,
        alwaysShowBackground: true,
        alwaysShowBorder: true,
        internalSquareSize: options.internalSquareSize ?? 15
      }),
      inputEl
    )

  return options.key !== undefined ? node.key(options.key) : node
}
