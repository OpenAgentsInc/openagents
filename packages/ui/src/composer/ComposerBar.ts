import type { Html } from "effect/ui/html"
import { IMAGE_ATTACHMENT_MIME_TYPES, type ImageAttachment } from "@openagentsinc/shared/wire.ts"
import {
  attachmentPreviewUrl,
  ImageAttachmentActionButton,
  ImageFilePickerControl
} from "../ai/ImageAttachments.ts"
import { Icon } from "../Icon.ts"
import { Button, LoadingIndicator, Textarea } from "../primitives/index.ts"

const IMAGE_ACCEPT_ATTR = IMAGE_ATTACHMENT_MIME_TYPES.join(",")

export interface ComposerBarOptions<Msg> {
  readonly draft: string
  readonly placeholder: string
  readonly draggingImages: boolean
  readonly attachments: ReadonlyArray<ImageAttachment>
  readonly processingImages: boolean
  readonly attachmentError: string | null
  readonly attachDisabled: boolean
  readonly attachTitle: string
  readonly attachAriaLabel: string
  readonly isBusy: boolean
  readonly canSubmit: boolean
  readonly onDraftChanged: (value: string) => Msg
  readonly onSubmit: Msg
  readonly onInterrupt: Msg
  readonly onAddedImageFiles: (files: ReadonlyArray<File>) => Msg | undefined
  readonly onRemovedAttachment: (id: string) => Msg
  readonly onDismissedAttachmentError: Msg
}

/**
 * Zero-ProseMirror lightweight composer bar for OpenAgents App (Desktop, Web & Mobile WebView hosts)
 * (`@openagentsinc/ui/composer`).
 */
export const ComposerBar = <Msg>(
  h: Html.H<Msg>,
  options: ComposerBarOptions<Msg>
) =>
  h.div
    .class("oa-app-bar")
    .attrs({
      "data-dragging": options.draggingImages ? "true" : "false",
      "data-testid": "app-composer-bar"
    })
    .children(
      options.draggingImages
        ? h.div
            .key("app-drop-banner")
            .class("oa-app-drop-banner")
            .attrs({ "data-testid": "app-drop-banner" })
            .children(
              Icon(h, { name: "image", size: 14 }),
              h.span("Drop images to attach")
            )
        : null,
      options.attachments.length > 0 || options.processingImages
        ? h.div
            .key("app-attachments")
            .class("oa-app-attachments")
            .attrs({ "data-testid": "app-composer-attachments" })
            .children(
              ...options.attachments.map((att) => {
                const src = attachmentPreviewUrl(att)
                return h.div
                  .key(att.id)
                  .class("oa-app-thumb")
                  .attrs({
                    title: att.name,
                    "data-testid": "app-composer-thumb"
                  })
                  .children(
                    src.length > 0
                      ? h.img.class("oa-app-thumb-img").attrs({
                          src,
                          alt: att.name
                        })
                      : null,
                    ImageAttachmentActionButton(h, {
                      className: "oa-app-thumb-remove",
                      ariaLabel: `Remove ${att.name}`,
                      testId: "app-composer-thumb-remove",
                      iconSize: 11,
                      onClick: options.onRemovedAttachment(att.id)
                    })
                  )
              }),
              options.processingImages
                ? h.div
                    .key("app-att-processing")
                    .class("oa-app-att-processing")
                    .attrs({ "data-testid": "app-att-processing" })
                    .children(
                      LoadingIndicator(h, { size: 12, label: "Processing image" }),
                      h.span("Optimizing…")
                    )
                : null
            )
        : null,
      options.attachmentError !== null
        ? h.div
            .key("app-att-error")
            .class("oa-app-att-error")
            .attrs({
              role: "alert",
              "data-testid": "app-attachment-error"
            })
            .children(
              h.span(options.attachmentError),
              ImageAttachmentActionButton(h, {
                className: "oa-app-att-error-close",
                ariaLabel: "Dismiss attachment error",
                iconSize: 13,
                onClick: options.onDismissedAttachmentError
              })
            )
        : null,
      h.div.class("oa-app-bar-row").children(
        h.label
          .class("oa-app-attach-btn")
          .attrs({
            "data-disabled": options.attachDisabled ? "true" : "false",
            "data-testid": "app-attach-image-btn",
            title: options.attachTitle,
            "aria-label": options.attachAriaLabel
          })
          .children(
            Icon(h, { name: "image", size: 16 }),
            ImageFilePickerControl(h, {
              className: "oa-app-attach-input",
              accept: IMAGE_ACCEPT_ATTR,
              disabled: options.attachDisabled,
              ariaLabel: "Attach images",
              testId: "app-attach-image-input",
              onFiles: options.onAddedImageFiles
            })
          ),
        Textarea(h, {
          value: options.draft,
          placeholder: options.placeholder,
          rows: 1,
          maxRows: 6,
          autoResize: true,
          autoFocus: true,
          variant: "outline",
          attrs: {
            "aria-label": "Message",
            "data-testid": "app-input"
          },
          onInput: options.onDraftChanged,
          onKeyDown: (evt): Msg | undefined => {
            if (evt.key === "Enter" && !evt.shift && !evt.composing) {
              return options.onSubmit
            }
            return undefined
          }
        }),
        options.isBusy
          ? Button(h, {
              type: "button",
              color: "primary",
              variant: "solid",
              size: "sm",
              pill: true,
              uniform: true,
              className: "oa-app-submit",
              onClick: options.onInterrupt,
              attrs: {
                "aria-label": "Stop",
                "data-testid": "app-stop"
              },
              children: Icon(h, { name: "stop", size: 14 })
            })
          : Button(h, {
              type: "submit",
              color: "primary",
              variant: "solid",
              size: "sm",
              pill: true,
              uniform: true,
              disabled: !options.canSubmit,
              className: "oa-app-submit",
              attrs: {
                "aria-label": "Submit",
                "data-testid": "app-submit"
              },
              children: Icon(h, { name: "arrow-up", size: 16 })
            })
      )
    )
