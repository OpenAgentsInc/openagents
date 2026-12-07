import type { Html } from "effect/ui/html"
import { inferLibraryMimeType } from "@openagentsinc/shared/project-library-files.ts"
import { Icon } from "./Icon.ts"
import type { ButtonVariant, ControlSize, SemanticColor } from "./types.ts"

export interface SelectedLibraryFile {
  readonly name: string
  readonly mimeType: string
  readonly size: number
  readonly file: File
}

export interface LibraryFilePickerOptions<Msg> {
  readonly key?: string | undefined
  readonly label?: string | undefined
  readonly accept?: string | undefined
  readonly disabled?: boolean | undefined
  readonly color?: SemanticColor | undefined
  readonly variant?: ButtonVariant | undefined
  readonly size?: ControlSize | undefined
  readonly pill?: boolean | undefined
  readonly className?: string | undefined
  readonly ariaLabel?: string | undefined
  readonly testId?: string | undefined
  readonly inputTestId?: string | undefined
  readonly onFileSelected: (file: SelectedLibraryFile) => Msg | undefined | void
}

/**
 * Quiet secondary `<label>` file-picker button wrapping a visually hidden
 * `<input type="file">`. Keeps raw HTML file controls strictly inside `src/ui/`
 * so `src/client/` pages pass `pnpm check:ui` with zero violations.
 */
export const LibraryFilePicker = <Msg>(
  h: Html.H<Msg>,
  options: LibraryFilePickerOptions<Msg>
) => {
  const labelText = options.label ?? "Upload file"
  const isDisabled = Boolean(options.disabled)

  let inputEl = h.input
    .class("sr-only")
    .attrs({
      type: "file",
      accept: options.accept,
      "aria-label": options.ariaLabel ?? labelText,
      "data-testid":
        options.inputTestId ?? (options.testId ? `${options.testId}-input` : undefined)
    })
    .prop("disabled", isDisabled)
    .value("")

  if (!isDisabled) {
    const onFileSelected = options.onFileSelected
    inputEl = inputEl.on("change", ({ files }) => {
      const file = files[0]
      if (file === undefined) return undefined
      const selected: SelectedLibraryFile = {
        name: file.name,
        mimeType: inferLibraryMimeType(file.name, file.type),
        size: file.size,
        file
      }
      const next = onFileSelected(selected)
      return next === undefined ? undefined : (next as Msg)
    })
  }

  let labelEl = h.label
    .class(options.className ? `oa-btn ${options.className}` : "oa-btn")
    .attrs({
      "data-color": options.color ?? "secondary",
      "data-variant": options.variant ?? "outline",
      "data-size": options.size ?? "xs",
      "data-pill": options.pill ? "" : undefined,
      "data-disabled": isDisabled ? "" : undefined,
      "aria-disabled": isDisabled ? "true" : undefined,
      "data-testid": options.testId
    })

  if (options.key !== undefined) {
    labelEl = labelEl.key(options.key)
  }

  return labelEl.children(
    h.span.class("oa-btn-inner").children(
      Icon(h, { name: "paperclip", size: 14 }),
      h.span(labelText)
    ),
    inputEl
  )
}
