import type { Renderer } from "@effect/ui"
import type { Html } from "@effect/ui/html"
import { AttachAutoResizeTextarea, autosizeValueSignature } from "./autoResizeTextarea.ts"
import type { InputVariant } from "./types.ts"

export interface TextareaOptions<Msg> {
  readonly value: string
  readonly placeholder?: string | undefined
  readonly name?: string | undefined
  readonly id?: string | undefined
  readonly variant?: InputVariant | undefined
  readonly size?: "sm" | "md" | "lg" | "xl" | undefined
  readonly rows?: number | undefined
  readonly maxRows?: number | undefined
  readonly autoResize?: boolean | undefined
  readonly autoFocus?: boolean | undefined
  readonly ref?: Renderer.Ref<HTMLTextAreaElement> | undefined
  readonly invalid?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly readOnly?: boolean | undefined
  readonly className?: string | undefined
  readonly attrs?: Record<string, string | undefined> | undefined
  readonly onInput?: ((value: string) => Msg | undefined) | undefined
  readonly onKeyDown?:
    | ((event: { readonly key: string; readonly shift: boolean; readonly composing: boolean }) =>
      Msg | undefined)
    | undefined
  readonly preventKeyDownDefault?: boolean | undefined
}

export const Textarea = <Msg>(h: Html.H<Msg>, options: TextareaOptions<Msg>) => {
  const minRows = options.rows ?? 3
  const maxRows = options.maxRows ?? 8
  const computedRows = options.autoResize
    ? Math.min(
      maxRows,
      Math.max(minRows, options.value.split("\n").length)
    )
    : minRows

  let textareaEl = h.textarea
    .class("oa-textarea")
    .attrs({
      name: options.name,
      id: options.id,
      rows: String(computedRows),
      placeholder: options.placeholder,
      autofocus: options.autoFocus ? "" : undefined,
      "aria-invalid": options.invalid ? "true" : undefined,
      ...(options.autoResize
        ? {
            "data-autosize-sig": autosizeValueSignature(options.value),
            "data-autosize-min-rows": String(minRows),
            "data-autosize-max-rows": String(maxRows)
          }
        : undefined),
      ...options.attrs
    })
    .prop("disabled", Boolean(options.disabled))
    .prop("readOnly", Boolean(options.readOnly))
    .value(options.value)

  if (options.autoResize) {
    textareaEl = textareaEl.onMount(AttachAutoResizeTextarea())
  }

  if (options.ref !== undefined) {
    textareaEl = textareaEl.ref(options.ref)
  }

  if (options.onInput !== undefined) {
    const onInput = options.onInput
    textareaEl = textareaEl.on("input", ({ value }) => onInput(value))
  }

  if (options.onKeyDown !== undefined) {
    const onKeyDown = options.onKeyDown
    textareaEl = textareaEl.on(
      "keydown",
      (evt) => onKeyDown(evt),
      options.preventKeyDownDefault ? { preventDefault: true } : undefined
    )
  }

  return h.div
    .class(
      options.className ? `oa-textarea-container ${options.className}` : "oa-textarea-container"
    )
    .attrs({
      "data-variant": options.variant ?? "outline",
      "data-size": options.size ?? "md",
      "data-invalid": options.invalid ? "" : undefined,
      "data-disabled": options.disabled ? "" : undefined
    })
    .children(textareaEl)
}
