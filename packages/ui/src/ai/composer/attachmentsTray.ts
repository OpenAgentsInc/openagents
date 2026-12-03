import type { Html } from "effect/ui/html"
import { formatTerminalContextChipLabel } from "@openagentsinc/shared/pty-protocol.ts"
import { formatVoiceStateLabel } from "@openagentsinc/shared/voice.ts"
import type { DetectedPasteableWebUrl } from "@openagentsinc/shared/web-reader.ts"
import type { ContextChipRecord, FileAttachmentRef, ImageAttachment } from "@openagentsinc/shared/wire.ts"
import { Icon } from "../../Icon.ts"
import { renderContextChip, renderFileAttachmentChip } from "../ContextChip.ts"
import { attachmentPreviewUrl } from "../ImageAttachments.ts"
import {
  modelTargetKey,
  type OAContextChip,
  type OASelectedModelTarget,
  type OAVoiceState
} from "./types.ts"
import { primitiveButton } from "../../primitives/ControlPrimitives.ts"

export interface RenderAttachmentsTrayOpts<Msg> {
  readonly isEditingQueued: boolean
  readonly showVoiceBar: boolean
  readonly voiceState: OAVoiceState
  readonly voiceDuplexActive: boolean
  readonly voiceError: string | null
  readonly voicePartial: string
  readonly voiceBarHeights: ReadonlyArray<string>
  readonly chips: ReadonlyArray<ContextChipRecord>
  readonly fileAttachments: ReadonlyArray<FileAttachmentRef>
  readonly processingDocuments: boolean
  readonly pasteNotice: string | null
  readonly contextChips: ReadonlyArray<OAContextChip>
  readonly attachments: ReadonlyArray<ImageAttachment>
  readonly processingImages: boolean
  readonly attachmentError: string | null
  readonly isMultiModelMode: boolean
  readonly multiModels: ReadonlyArray<OASelectedModelTarget>
  readonly showUrlIngestChip: boolean
  readonly detectedPasteableUrl: DetectedPasteableWebUrl | null
  readonly isIngestingDetectedUrl: boolean
  readonly onCancelEditQueued: () => Msg
  readonly onSaveEditQueued: () => Msg
  readonly onStopVoice: () => Msg
  readonly onRemoveChip: (id: string) => Msg
  readonly onRemoveFileAttachment: (id: string) => Msg
  readonly onDismissPasteNotice: () => Msg
  readonly onRemoveContextChip: (id: string) => Msg
  readonly onRemoveAttachment: (id: string) => Msg
  readonly onDismissAttachmentError: () => Msg
  readonly onRemoveMultiModel: (key: string) => Msg
  readonly onClearMultiModels: () => Msg
  readonly onIngestUrl: (url: string) => Msg
}

export const renderAttachmentsTray = <Msg>(
  h: Html.H<Msg>,
  opts: RenderAttachmentsTrayOpts<Msg>
) => {
  const isSpeaking = opts.voiceState === "speaking"
  const hasChips = opts.chips.length > 0
  const hasFileAttachments = opts.fileAttachments.length > 0
  const hasContextChips = opts.contextChips.length > 0
  const hasAttachments = opts.attachments.length > 0

  return [
    opts.isEditingQueued
      ? h.div
          .key("composer-editing-banner")
          .class("oa-composer-editing-banner")
          .attrs({ "data-testid": "composer-editing-queued-banner" })
          .children(
            h.span("Editing queued follow-up · Enter to save · ⌘Enter to send now · Esc to cancel"),
            h.div.class("flex items-center gap-1.5").children(
              primitiveButton(h)
                .class("oa-queued-action-btn")
                .attrs({
                  type: "button",
                  "data-testid": "composer-cancel-queued-edit-btn"
                })
                .on("click", () => opts.onCancelEditQueued())
                .children("Cancel"),
              primitiveButton(h)
                .class("oa-queued-action-btn oa-queued-action-btn--primary")
                .attrs({
                  type: "button",
                  "data-testid": "composer-save-queued-edit-btn"
                })
                .on("click", () => opts.onSaveEditQueued())
                .children("Save")
            )
          )
      : null,

    opts.showVoiceBar
      ? h.div
          .key("composer-voice-bar")
          .class("oa-composer-voice-bar")
          .attrs({
            role: "status",
            "aria-live": "polite",
            "data-testid": "composer-voice-bar",
            "data-voice-state": opts.voiceState
          })
          .children(
            h.div.class("flex min-w-0 flex-1 items-center gap-2").children(
              opts.voiceState !== "error"
                ? h.span
                    .class("oa-composer-voice-meter")
                    .attrs({ "aria-hidden": "true" })
                    .children(
                      ...opts.voiceBarHeights.map((height) =>
                        h.span.class("oa-composer-voice-meter-bar").style({ height })
                      )
                    )
                : Icon(h, { name: "alert-circle", size: 13 }),
              h.span
                .class("shrink-0 font-medium text-primary")
                .attrs({ "data-testid": "composer-voice-status" })
                .children(opts.voiceError ?? formatVoiceStateLabel(opts.voiceState, opts.voiceDuplexActive)),
              opts.voicePartial.length > 0
                ? h.span
                    .class("truncate italic text-secondary")
                    .attrs({ "data-testid": "composer-voice-partial" })
                    .children(`“${opts.voicePartial}”`)
                : null
            ),
            primitiveButton(h)
              .class("oa-composer-voice-stop")
              .attrs({
                type: "button",
                "aria-label": isSpeaking ? "Interrupt voice" : "Stop voice",
                "data-testid": "composer-voice-stop-btn"
              })
              .on("click", () => opts.onStopVoice())
              .children(
                Icon(h, { name: isSpeaking ? "volume-x" : "x", size: 11 }),
                h.span(isSpeaking ? "Interrupt" : "Stop")
              )
          )
      : null,

    hasChips || hasFileAttachments || opts.processingDocuments
      ? h.div
          .key("composer-context-chip-strip")
          .class("oa-context-chip-strip")
          .attrs({ "data-testid": "oa-composer-context-chips" })
          .children(
            ...opts.chips.map((chip) =>
              renderContextChip(h, {
                chip,
                removable: true,
                onRemove: opts.onRemoveChip
              })
            ),
            ...opts.fileAttachments.map((file) =>
              renderFileAttachmentChip(h, {
                file,
                removable: true,
                onRemove: opts.onRemoveFileAttachment
              })
            ),
            opts.processingDocuments
              ? h.span
                  .class("oa-context-chip")
                  .attrs({ role: "status" })
                  .children(
                    Icon(h, {
                      name: "loader",
                      size: 12,
                      className: "animate-spin opacity-75"
                    }),
                    h.span.class("oa-context-chip-label").children("Extracting file…")
                  )
              : null
          )
      : null,

    opts.pasteNotice !== null
      ? h.div
          .key("composer-paste-notice")
          .class("oa-composer-paste-notice")
          .attrs({ role: "status", "data-testid": "composer-paste-notice" })
          .children(
            h.span(opts.pasteNotice),
            primitiveButton(h)
              .class("oa-composer-attach-error-dismiss")
              .attrs({ type: "button", "aria-label": "Dismiss paste notice" })
              .on("click", () => opts.onDismissPasteNotice())
              .children(Icon(h, { name: "x", size: 12 }))
          )
      : null,

    hasContextChips
      ? h.div
          .key("composer-terminal-context-chips")
          .class("oa-composer-context-chips")
          .attrs({ "data-testid": "composer-context-chips" })
          .children(
            ...opts.contextChips.map((chip) =>
              h.span
                .key(chip.id)
                .class("oa-composer-context-chip")
                .attrs({
                  title: chip.text.slice(0, 240),
                  "data-testid": `composer-context-chip-${chip.id}`
                })
                .children(
                  Icon(h, { name: "terminal", size: 11, className: "shrink-0 opacity-80" }),
                  h.span
                    .class("truncate max-w-52 font-mono text-2xs")
                    .children(formatTerminalContextChipLabel(chip)),
                  primitiveButton(h)
                    .class("oa-composer-context-chip-remove")
                    .attrs({
                      type: "button",
                      "aria-label": `Remove ${formatTerminalContextChipLabel(chip)}`,
                      "data-testid": `composer-context-chip-remove-${chip.id}`
                    })
                    .on("click", () => opts.onRemoveContextChip(chip.id))
                    .children(Icon(h, { name: "x", size: 10 }))
                )
            )
          )
      : null,

    hasAttachments || opts.processingImages || opts.attachmentError !== null
      ? h.div
          .key("composer-attachments")
          .class("oa-composer-attachments")
          .attrs({ "data-testid": "oa-composer-attachments" })
          .children(
            ...opts.attachments.map((att) =>
              h.div
                .class("oa-composer-thumb")
                .attrs({ "data-testid": "oa-attachment-preview" })
                .children(
                  h.img
                    .attrs({
                      src: attachmentPreviewUrl(att),
                      alt: att.name
                    })
                    .class("oa-composer-thumb-img"),
                  primitiveButton(h)
                    .class("oa-composer-thumb-remove")
                    .attrs({
                      type: "button",
                      "aria-label": `Remove ${att.name}`,
                      title: `Remove ${att.name}`,
                      "data-testid": "oa-remove-attachment-btn"
                    })
                    .on("click", () => opts.onRemoveAttachment(att.id))
                    .children(Icon(h, { name: "x", size: 11 }))
                )
            ),
            opts.processingImages
              ? h.div
                  .class("oa-composer-thumb-loading")
                  .attrs({ role: "status" })
                  .children(
                    Icon(h, {
                      name: "loader",
                      size: 14,
                      className: "animate-spin text-tertiary"
                    })
                  )
              : null,
            opts.attachmentError !== null
              ? h.div
                  .class("oa-composer-attach-error")
                  .attrs({ role: "alert", "data-testid": "oa-attachment-error" })
                  .children(
                    h.span(opts.attachmentError),
                    primitiveButton(h)
                      .class("oa-composer-attach-error-dismiss")
                      .attrs({
                        type: "button",
                        "aria-label": "Dismiss image error"
                      })
                      .on("click", () => opts.onDismissAttachmentError())
                      .children(Icon(h, { name: "x", size: 12 }))
                  )
              : null
          )
      : null,

    opts.isMultiModelMode
      ? h.div
          .key("composer-multi-model-strip")
          .class("oa-multi-model-strip")
          .attrs({
            role: "region",
            "aria-label": "Parallel model comparison targets",
            "data-testid": "oa-multi-model-strip"
          })
          .children(
            h.span.class("oa-multi-model-label").children(`Compare (${opts.multiModels.length})`),
            ...opts.multiModels.map((target, idx) => {
              const key = modelTargetKey(
                target.model,
                target.providerAccountId,
                target.runtimeId
              )
              return h.span
                .key(key)
                .class("oa-multi-model-chip")
                .attrs({ "data-testid": `oa-multi-model-chip-${idx + 1}` })
                .children(
                  h.span.class("truncate max-w-36").children(target.label),
                  target.executionScope === "local_only"
                    ? h.span.class("text-[10px] text-tertiary").children("Local")
                    : null,
                  primitiveButton(h)
                    .class("oa-multi-model-chip-remove")
                    .attrs({
                      type: "button",
                      "aria-label": `Remove ${target.label}`,
                      "data-testid": `oa-multi-model-remove-${idx + 1}`
                    })
                    .on("click", () => opts.onRemoveMultiModel(key))
                    .children(Icon(h, { name: "x", size: 10 }))
                )
            }),
            primitiveButton(h)
              .class("oa-multi-model-clear")
              .attrs({
                type: "button",
                "data-testid": "oa-multi-model-clear-btn"
              })
              .on("click", () => opts.onClearMultiModels())
              .children("Clear")
          )
      : null,

    opts.showUrlIngestChip && opts.detectedPasteableUrl !== null
      ? h.div.key("composer-url-ingest-strip").class("oa-url-ingest-strip").children(
          primitiveButton(h)
            .class("oa-context-chip oa-url-ingest-chip")
            .attrs({
              type: "button",
              "data-testid": "oa-url-ingest-chip",
              "data-url": opts.detectedPasteableUrl.url,
              "data-loading": opts.isIngestingDetectedUrl ? "true" : undefined,
              title: `Fetch clean text and attach ${opts.detectedPasteableUrl.url}`
            })
            .prop("disabled", opts.isIngestingDetectedUrl)
            .on("click", () => opts.onIngestUrl(opts.detectedPasteableUrl!.url))
            .children(
              Icon(h, {
                name: opts.isIngestingDetectedUrl ? "loader" : "globe",
                size: 12,
                className: opts.isIngestingDetectedUrl
                  ? "shrink-0 animate-spin opacity-75"
                  : "shrink-0 opacity-75"
              }),
              h.span.class("oa-context-chip-label").children(
                opts.isIngestingDetectedUrl
                  ? `Reading ${opts.detectedPasteableUrl.displayPath}…`
                  : opts.detectedPasteableUrl.label
              )
            )
        )
      : null
  ]
}
