import { FileDrop as KitFileDrop, type FileDropRejectReason } from "@effect/ui-kit"
import type { Html } from "@effect/ui/html"
import type { ByteSize } from "effect"
import { Icon } from "./Icon.ts"

export type { FileDropRejectReason }

export interface FileDropOptions<Msg> {
  readonly key?: string | undefined
  readonly accept?: readonly string[] | undefined
  readonly multiple?: boolean | undefined
  readonly maxSize?: ByteSize.ByteSize | undefined
  readonly disabled?: boolean | undefined
  readonly label?: string | undefined
  readonly hint?: string | undefined
  readonly buttonLabel?: string | undefined
  readonly className?: string | undefined
  readonly testId?: string | undefined
  readonly onPicked: (files: readonly File[]) => Msg
  readonly onRejected?:
    | ((payload: { readonly files: readonly File[]; readonly reason: FileDropRejectReason }) => Msg)
    | undefined
}

/**
 * Accessible file drop zone and picker trigger backed by `@effect/ui-kit`'s `FileDrop`.
 *
 * Shares one `accept` / `multiple` / `maxSize` classifier across drag-and-drop and
 * keyboard-accessible file picker activation, and exposes `data-drag-over` / `data-disabled`.
 */
export const FileDrop = <Msg>(h: Html.H<Msg>, options: FileDropOptions<Msg>) =>
  KitFileDrop(h, {
    ...(options.key !== undefined ? { key: options.key } : {}),
    props: {
      ...(options.accept !== undefined ? { accept: [...options.accept] } : {}),
      ...(options.multiple !== undefined ? { multiple: options.multiple } : {}),
      ...(options.maxSize !== undefined ? { maxSize: options.maxSize } : {}),
      ...(options.disabled !== undefined ? { disabled: options.disabled } : {})
    },
    onEmit: {
      Picked: ({ files }) => options.onPicked(files),
      Rejected: (payload) => options.onRejected?.(payload)
    },
    view: (fileDrop) =>
      fileDrop
        .root(
          h.div
            .class(
              options.className
                ? `oa-file-drop ${options.className}`
                : "oa-file-drop"
            )
            .attrs({
              "data-testid": options.testId ?? "oa-file-drop"
            })
        )
        .children(
          h.div.class("oa-file-drop-copy").children(
            Icon(h, { name: "paperclip", size: 15, className: "shrink-0 text-tertiary" }),
            h.div.class("min-w-0").children(
              h.div.class("text-xs font-medium text-primary").children(
                options.label ?? "Drop files here"
              ),
              options.hint
                ? h.div.class("text-[11px] text-secondary").children(options.hint)
                : null
            )
          ),
          fileDrop
            .trigger(
              h.button.class("oa-btn").attrs({
                "data-color": "secondary",
                "data-variant": "outline",
                "data-size": "xs",
                "data-testid": `${options.testId ?? "oa-file-drop"}-trigger`
              })
            )
            .children(options.buttonLabel ?? "Choose files")
        )
  })
