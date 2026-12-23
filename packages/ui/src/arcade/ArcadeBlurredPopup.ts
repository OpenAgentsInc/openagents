import { Effect, Queue, Schema, Stream } from "effect"
import { Component, Mount } from "effect/ui"
import type { Html } from "effect/ui/html"
import { Icon, type IconName } from "../Icon.ts"
import type { UiSlot } from "../types.ts"

export type ArcadePopupAlignment =
  | "bottom-left"
  | "bottom-right"
  | "top-left"
  | "top-right"

export interface ArcadePopupOption<Msg, R = never> {
  readonly id: string
  readonly label: string
  readonly icon?: IconName | undefined
  readonly trailing?: UiSlot<Msg, R> | undefined
  readonly disabled?: boolean | undefined
  readonly onSelect: Msg
}

export const AttachArcadeTouchablePopup = Mount.makeStream(
  "openagents/AttachArcadeTouchablePopup",
  { args: { longPressMs: Schema.Number, disabled: Schema.Boolean } },
  (hostEl: HTMLElement, props) =>
    Stream.callback<"open" | "press">((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined") return () => {}
          let timer: ReturnType<typeof setTimeout> | null = null
          let longPressed = false

          const clearTimer = () => {
            if (timer !== null) {
              clearTimeout(timer)
              timer = null
            }
          }

          const onPointerDown = (event: PointerEvent) => {
            if (props.disabled || event.button !== 0) return
            longPressed = false
            clearTimer()
            timer = setTimeout(() => {
              longPressed = true
              Queue.offerUnsafe(queue, "open")
            }, Math.max(150, props.longPressMs))
          }

          const onPointerUp = (event: PointerEvent) => {
            if (props.disabled || event.button !== 0) return
            const wasLong = longPressed
            clearTimer()
            if (!wasLong) {
              Queue.offerUnsafe(queue, "press")
            }
          }

          const onContextMenu = (event: MouseEvent) => {
            if (props.disabled) return
            event.preventDefault()
            clearTimer()
            Queue.offerUnsafe(queue, "open")
          }

          const onKeyDown = (event: KeyboardEvent) => {
            if (props.disabled) return
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
              event.preventDefault()
              Queue.offerUnsafe(queue, "open")
            }
          }

          hostEl.addEventListener("pointerdown", onPointerDown)
          hostEl.addEventListener("pointerup", onPointerUp)
          hostEl.addEventListener("pointercancel", clearTimer)
          hostEl.addEventListener("pointerleave", clearTimer)
          hostEl.addEventListener("contextmenu", onContextMenu)
          hostEl.addEventListener("keydown", onKeyDown)

          return () => {
            clearTimer()
            hostEl.removeEventListener("pointerdown", onPointerDown)
            hostEl.removeEventListener("pointerup", onPointerUp)
            hostEl.removeEventListener("pointercancel", clearTimer)
            hostEl.removeEventListener("pointerleave", clearTimer)
            hostEl.removeEventListener("contextmenu", onContextMenu)
            hostEl.removeEventListener("keydown", onKeyDown)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export interface ArcadeTouchablePopupHandlerOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly longPressMs?: number | undefined
  readonly disabled?: boolean | undefined
  readonly label?: string | undefined
  readonly onOpenPopup: Msg
  readonly onPress?: Msg | undefined
  readonly children: UiSlot<Msg, R>
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Port of `OpenAgentsInc/arcade` `TouchablePopupHandler`: triggers a blurred
 * context popup on `500 ms` long-press, right-click, or `Shift+F10`, while
 * forwarding quick taps to `onPress`.
 */
export const ArcadeTouchablePopupHandler = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ArcadeTouchablePopupHandlerOptions<Msg, R>
) => {
  const cls = options.className
    ? `oa-arcade-popup-handler ${options.className}`
    : "oa-arcade-popup-handler"
  const node = h.div
    .class(cls)
    .attrs({
      tabindex: options.disabled ? undefined : "0",
      role: "button",
      "aria-haspopup": "menu",
      "aria-label": options.label,
      "data-disabled": options.disabled ? "true" : undefined,
      "data-testid": options.testId
    })
    .onMount(
      AttachArcadeTouchablePopup({
        longPressMs: options.longPressMs ?? 500,
        disabled: Boolean(options.disabled)
      }).pipe(
        Mount.map((kind) =>
          kind === "open"
            ? options.onOpenPopup
            : options.onPress !== undefined
              ? options.onPress
              : Component.noop
        )
      )
    )
    .children(options.children)

  return options.key !== undefined ? node.key(options.key) : node
}

export const AttachArcadePopupMenu = Mount.makeStream(
  "openagents/AttachArcadePopupMenu",
  { args: { open: Schema.Boolean } },
  (hostEl: HTMLElement, props) =>
    Stream.callback<"dismiss">((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (typeof window === "undefined" || typeof document === "undefined" || !props.open) {
            return () => {}
          }

          const items = () =>
            Array.from(
              hostEl.querySelectorAll<HTMLButtonElement>(
                '[role="menuitem"]:not(:disabled)'
              )
            )

          const first = items()[0]
          first?.focus({ preventScroll: true })

          const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
              event.preventDefault()
              event.stopPropagation()
              Queue.offerUnsafe(queue, "dismiss")
              return
            }
            const list = items()
            if (list.length === 0) return
            const activeIdx = list.indexOf(document.activeElement as HTMLButtonElement)
            if (event.key === "ArrowDown") {
              event.preventDefault()
              const next = list[(activeIdx + 1) % list.length]
              next?.focus({ preventScroll: true })
            } else if (event.key === "ArrowUp") {
              event.preventDefault()
              const prev = list[(activeIdx - 1 + list.length) % list.length]
              prev?.focus({ preventScroll: true })
            } else if (event.key === "Home") {
              event.preventDefault()
              list[0]?.focus({ preventScroll: true })
            } else if (event.key === "End") {
              event.preventDefault()
              list[list.length - 1]?.focus({ preventScroll: true })
            }
          }

          document.addEventListener("keydown", onKeyDown)
          return () => {
            document.removeEventListener("keydown", onKeyDown)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export interface ArcadeBlurredPopupOptions<Msg, R = never> {
  readonly key?: string | undefined
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => Msg
  readonly triggerLabel?: string | undefined
  readonly trigger?: UiSlot<Msg, R> | undefined
  readonly options: ReadonlyArray<ArcadePopupOption<Msg, R>>
  readonly maxBlur?: number | undefined
  readonly alignment?: ArcadePopupAlignment | undefined
  readonly menuLabel?: string | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
}

/**
 * Port of `OpenAgentsInc/arcade` `BlurredPopupProvider`: anchored action menu
 * with animated `backdrop-filter: blur(0 -> maxBlur)` veil, arrow-key focus
 * traversal, Escape/outside dismissal, and ARIA `menu`/`menuitem` roles.
 */
export const ArcadeBlurredPopup = <Msg, R = never>(
  h: Html.H<Msg>,
  options: ArcadeBlurredPopupOptions<Msg, R>
) => {
  const maxBlur = Math.max(2, options.maxBlur ?? 10)
  const alignment = options.alignment ?? "bottom-left"
  const testId = options.testId ?? "arcade-blurred-popup"
  const cls = options.className
    ? `oa-arcade-popup ${options.className}`
    : "oa-arcade-popup"

  const node = h.div
    .class(cls)
    .style({ "--_popup-blur": `${maxBlur}px` })
    .attrs({
      "data-open": options.open ? "true" : "false",
      "data-alignment": alignment,
      "data-testid": testId
    })
    .onMount(
      AttachArcadePopupMenu({ open: options.open }).pipe(
        Mount.map((ev) => (ev === "dismiss" ? options.onOpenChange(false) : Component.noop))
      )
    )
    .children(
      h.button
        .class("oa-arcade-popup-trigger")
        .attrs({
          type: "button",
          "aria-haspopup": "menu",
          "aria-expanded": options.open ? "true" : "false",
          "data-testid": `${testId}-trigger`
        })
        .on("click", options.onOpenChange(!options.open))
        .children(options.trigger ?? options.triggerLabel ?? "Actions"),
      options.open
        ? h.div.class("oa-arcade-popup-layer").children(
            h.div
              .class("oa-arcade-popup-backdrop")
              .attrs({
                "aria-hidden": "true",
                "data-testid": `${testId}-backdrop`
              })
              .on("click", options.onOpenChange(false)),
            h.div
              .class("oa-arcade-popup-menu")
              .attrs({
                role: "menu",
                "aria-label": options.menuLabel ?? "Actions",
                "data-alignment": alignment,
                "data-testid": `${testId}-menu`
              })
              .children(
                options.options.map((item) =>
                  h.button
                    .key(item.id)
                    .class("oa-arcade-popup-item")
                    .attrs({
                      type: "button",
                      role: "menuitem",
                      "data-testid": `${testId}-item-${item.id}`
                    })
                    .prop("disabled", Boolean(item.disabled))
                    .on("click", item.onSelect)
                    .children(
                      item.icon !== undefined
                        ? Icon(h, { name: item.icon, size: 16, className: "oa-arcade-popup-item-icon" })
                        : null,
                      h.span.class("oa-arcade-popup-item-label").children(item.label),
                      item.trailing !== undefined
                        ? h.span.class("oa-arcade-popup-item-trailing").children(item.trailing)
                        : null
                    )
                )
              )
          )
        : null
    )

  return options.key !== undefined ? node.key(options.key) : node
}
