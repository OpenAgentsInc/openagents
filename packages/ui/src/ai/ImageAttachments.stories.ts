import type { ImageAttachment } from "@openagentsinc/shared/wire.ts"
import { control, defineStories } from "../library/story.ts"
import {
  ImageAttachmentActionButton,
  ImageFilePickerControl,
  MessageAttachmentGallery
} from "./ImageAttachments.ts"

const sampleGifBase64 = "R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs="

const sampleAttachments: ReadonlyArray<ImageAttachment> = [
  {
    id: "att-1",
    name: "trace.gif",
    mimeType: "image/gif",
    data: sampleGifBase64,
    width: 320,
    height: 200
  },
  {
    id: "att-2",
    name: "layout.gif",
    mimeType: "image/gif",
    data: sampleGifBase64,
    width: 320,
    height: 200
  }
]

export default defineStories({
  group: "Patterns",
  title: "MessageAttachmentGallery",
  covers: ["ImageAttachmentActionButton", "ImageFilePickerControl"],
  tokens: ["--oa-surface-1", "--oa-hairline", "--oa-radius-card"],
  args: {
    count: control.select([1, 2], 1),
    disabled: control.boolean(false)
  },
  render: (h, args, ctx) =>
    MessageAttachmentGallery(h, {
      key: `${ctx.key}-gallery-${String(args.count)}`,
      props: {
        attachments: sampleAttachments.slice(0, args.count)
      }
    }),
  stories: {
    Default: {},
    Pair: { args: { count: 2 } },
    Controls: {
      render: (h, args, ctx) =>
        h.div.class("flex items-center gap-3").children(
          ImageAttachmentActionButton(h, {
            className:
              "inline-flex h-7 w-7 items-center justify-center rounded-full border border-subtle bg-surface-secondary text-secondary",
            ariaLabel: "Remove attachment",
            testId: `${ctx.key}-remove-btn`,
            iconSize: 14,
            onClick: ctx.action("Removed")
          }),
          ImageFilePickerControl(h, {
            className: "text-xs text-secondary",
            accept: "image/png,image/jpeg,image/gif",
            disabled: args.disabled,
            ariaLabel: "Choose images",
            testId: `${ctx.key}-picker-input`,
            onFiles: (files) => ctx.action("PickedFiles", String(files.length))
          })
        )
    }
  },
  budget: { words: 12 }
})
