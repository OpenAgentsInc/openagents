import type { Html } from "effect/ui/html"
import { AttachAutoResizeTextarea, autosizeValueSignature } from "../autoResizeTextarea.ts"
import { Icon, type IconName } from "../Icon.ts"
import type { UiSlot } from "../types.ts"
import { primitiveButton, primitiveTextarea } from "../primitives/ControlPrimitives.ts"

/**
 * Desktop-aligned 2-row rounded-rectangle composer card built on `InputGroup`:
 * Prompt textarea on top, quiet icon + model/effort + circular Send/Stop row
 * inside bottom, and a calm transparent foot chip strip underneath.
 */
export const InputGroup = <Msg>(
  h: Html.H<Msg>,
  options?: { readonly className?: string | undefined; readonly testId?: string | undefined }
) =>
  h.div
    .attrs({
      "data-slot": "input-group",
      role: "group",
      "data-testid": options?.testId
    })
    .class(options?.className ?? "")

export const InputGroupAddon = <Msg, R = never>(
  h: Html.H<Msg>,
  options: {
    readonly align?: "block-start" | "block-end" | "inline-start" | "inline-end" | undefined
    readonly className?: string | undefined
    readonly children: UiSlot<Msg, R>
  }
) =>
  h.div
    .attrs({
      "data-slot": "input-group-addon",
      "data-align": options.align ?? "block-end"
    })
    .class(options.className ?? "")
    .children(options.children)

export interface InputGroupTextareaOptions<Msg> {
  readonly value: string
  readonly placeholder?: string | undefined
  readonly rows?: number | undefined
  readonly maxRows?: number | undefined
  readonly autoFocus?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly attrs?: Record<string, string | undefined> | undefined
  readonly onInput: (value: string) => Msg | undefined
  readonly onKeyDown?:
    | ((event: { readonly key: string; readonly shift: boolean; readonly composing: boolean }) =>
      Msg | undefined)
    | undefined
  readonly preventKeyDownDefault?: boolean | undefined
}

export const InputGroupTextarea = <Msg>(
  h: Html.H<Msg>,
  options: InputGroupTextareaOptions<Msg>
) => {
  const minRows = options.rows ?? 2
  const maxRows = options.maxRows ?? 8
  const computedRows = Math.min(maxRows, Math.max(minRows, options.value.split("\n").length))

  let el = primitiveTextarea(h)
    .attrs({
      "data-slot": "input-group-control",
      rows: String(computedRows),
      placeholder: options.placeholder,
      "data-autosize-sig": autosizeValueSignature(options.value),
      "data-autosize-min-rows": String(minRows),
      "data-autosize-max-rows": String(maxRows),
      autofocus: options.autoFocus ? "" : undefined,
      ...options.attrs
    })
    .prop("disabled", Boolean(options.disabled))
    .value(options.value)
    .onMount(AttachAutoResizeTextarea())
    .on("input", ({ value }) => options.onInput(value))

  if (options.onKeyDown !== undefined) {
    const handler = options.onKeyDown
    el = el.on(
      "keydown",
      (evt) => handler(evt),
      options.preventKeyDownDefault ? { preventDefault: true } : undefined
    )
  }

  return el
}

export const ComposerIconControl = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly icon: IconName
    readonly label: string
    readonly title?: string | undefined
    readonly testId?: string | undefined
    readonly onClick: Msg
  }
) =>
  primitiveButton(h)
    .attrs({
      type: "button",
      "data-slot": "composer-icon-btn",
      "aria-label": options.label,
      title: options.title ?? options.label,
      "data-testid": options.testId
    })
    .on("click", options.onClick)
    .children(Icon(h, { name: options.icon, size: 15 }))

export const ComposerSendButton = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly disabled?: boolean | undefined
    readonly label?: string | undefined
    readonly title?: string | undefined
    readonly testId?: string | undefined
  }
) =>
  primitiveButton(h)
    .attrs({
      type: "submit",
      "data-slot": "composer-send-btn",
      "aria-label": options.label ?? "Send",
      title: options.title ?? "Send (Enter)",
      "data-testid": options.testId ?? "composer-send"
    })
    .prop("disabled", Boolean(options.disabled))
    .children(Icon(h, { name: "arrow-up", size: 15 }))

/**
 * Desktop circular Red Stop button (#fb414a with centered 10x10 white r=3 square).
 */
export const ComposerStopButton = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly label?: string | undefined
    readonly title?: string | undefined
    readonly testId?: string | undefined
    readonly onClick: Msg
  }
) =>
  primitiveButton(h)
    .attrs({
      type: "button",
      "data-slot": "composer-stop-btn",
      "aria-label": options.label ?? "Stop",
      title: options.title ?? "Stop turn (Esc)",
      "data-testid": options.testId ?? "composer-stop"
    })
    .on("click", options.onClick)
    .children(h.span.attrs({ "data-slot": "composer-stop-square", "aria-hidden": "true" }))

export const ComposerFoot = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly left: ReadonlyArray<UiSlot<Msg>>
    readonly right: ReadonlyArray<UiSlot<Msg>>
  }
) =>
  h.div.attrs({ "data-slot": "composer-foot" }).children(
    h.div.attrs({ "data-slot": "composer-foot-group" }).children(...options.left),
    h.div.attrs({ "data-slot": "composer-foot-group" }).children(...options.right)
  )

export const ComposerFootChip = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly icon?: IconName | undefined
    readonly label: string
    readonly ariaLabel?: string | undefined
    readonly title?: string | undefined
    readonly active?: boolean | undefined
    readonly type?: "button" | "submit" | undefined
    readonly testId?: string | undefined
    readonly onClick?: Msg | undefined
  }
) => {
  let btn = primitiveButton(h).attrs({
    type: options.type ?? "button",
    "data-slot": "composer-foot-chip",
    "data-active": options.active ? "true" : undefined,
    "aria-label": options.ariaLabel ?? options.label,
    title: options.title ?? options.label,
    "data-testid": options.testId
  })
  if (options.onClick !== undefined) {
    btn = btn.on("click", options.onClick)
  }
  return btn.children(
    options.icon ? Icon(h, { name: options.icon, size: 12 }) : null,
    h.span.class("truncate").children(options.label)
  )
}
