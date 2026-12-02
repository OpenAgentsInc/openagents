import { Command, Mount, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import {
  formatTerminalContextChipBlock,
  type TerminalContextChip
} from "@openagentsinc/shared/pty-protocol.ts"
import { PreviewContextChipSchema } from "@openagentsinc/shared/preview-schema.ts"
import {
  buildMentionPopoverItems,
  classifyAttachmentFile,
  ComposerDispatchMode,
  detectComposerTrigger,
  formatByteSize,
  MAX_COMPOSER_FILE_ATTACHMENTS,
  MAX_DOCUMENT_UPLOAD_BYTES,
  MAX_STASH_ENTRIES,
  nextPastedTextFileName,
  PromptStashEntry,
  replaceTriggerRange,
  shouldAutoAttachPastedText,
  stepPromptHistory,
  utf8ByteSize,
  writeLocalDispatchMode,
  writeLocalPromptStash
} from "@openagentsinc/shared/composer.ts"
import { AgentRuntimeKind } from "@openagentsinc/shared/agent-runtimes.ts"
import { ProviderHarnessSchema } from "@openagentsinc/shared/provider-adapter.ts"
import {
  detectPasteableWebUrl,
  WebDocumentResultSchema,
  webDocumentToContextChip
} from "@openagentsinc/shared/web-reader.ts"
import {
  ContextChipRecord,
  FileAttachmentRef,
  ImageAttachment,
  MAX_IMAGE_ATTACHMENTS
} from "@openagentsinc/shared/wire.ts"
import { DiffReviewCommentChip } from "@openagentsinc/shared/workspace.ts"
import {
  subscribeComposerCitations,
  type ComposerCitationPayload
} from "./AssistantSelectionToolbar.ts"
import { diffReviewCommentToContextChip } from "./ContextChip.ts"
import { attachmentPreviewUrl, processImageFiles } from "./ImageAttachments.ts"
import { QueuedRunsBar } from "./QueuedRunsBar.ts"
import { renderAttachmentsTray } from "./composer/attachmentsTray.ts"
import { renderComposerFooter, renderComposerSubbar } from "./composer/controlsBar.ts"
import {
  getComposerHandle,
  type ComposerEditorEvent,
  type ComposerInlineChipSpec
} from "./composer/editorPort.ts"
import { renderMentionPopover } from "./composer/mentionPopover.ts"
import {
  extractSupportedFilesFromDataTransfer,
  stripHiddenCharacters
} from "./composer/pasteSanitizer.ts"
import { renderProseMirrorEditor } from "./composer/prosemirror/mount.ts"
import { renderTextareaEditor } from "./composer/textareaAdapter.ts"
import {
  EFFORT_LEVELS,
  HistoryPositionSchema,
  MAX_MULTI_MODEL_SELECTION,
  OA_DEFAULT_MODELS,
  OAComposerEvents,
  OAComposerProps,
  OAComposerRuntimeOptionSchema,
  OAContextChipSchema,
  OAControlSize,
  OAEditorEngine,
  OAEffortLevel,
  OAHandoffHostOption,
  OAModelOptionSchema,
  OARuntimeMode,
  OASelectedModelTarget,
  OAVoiceState,
  RUNTIME_MODES,
  SavedDraftSchema,
  agentRuntimeToComposerOption,
  buildComposerModelOptions,
  filterModelCatalog,
  findActiveModelOption,
  isModelOptionDisabled,
  modelTargetKey,
  normalizeEffort,
  optionToModelTarget,
  parseLeadingSlashCommand,
  providerKindIcon,
  resolveModelsCatalog,
  runtimeKindIcon,
  type OAComposerRuntimeOption,
  type OAContextChip,
  type OAModelOption
} from "./composer/types.ts"

// Re-export every public symbol from composer/types & editorPort so external callers are unchanged
export {
  OA_DEFAULT_MODELS,
  OAComposerEvents,
  OAComposerProps,
  OAComposerRuntimeOptionSchema,
  OAContextChipSchema,
  OAControlSize,
  OAEditorEngine,
  OAEffortLevel,
  OAHandoffHostOption,
  OAModelOptionSchema,
  OARuntimeMode,
  OASelectedModelTarget,
  OAVoiceState,
  agentRuntimeToComposerOption,
  buildComposerModelOptions,
  getComposerHandle,
  providerKindIcon,
  runtimeKindIcon,
  type OAComposerRuntimeOption,
  type OAContextChip,
  type OAModelOption
}

const OAComposerModel = Schema.Struct({
  prompt: Schema.String,
  promptSyncVersion: Schema.Number,
  chips: Schema.Array(ContextChipRecord),
  attachments: Schema.Array(ImageAttachment),
  contextChips: Schema.Array(OAContextChipSchema),
  fileAttachments: Schema.Array(FileAttachmentRef),
  processingImages: Schema.Boolean,
  processingDocuments: Schema.Boolean,
  attachmentError: Schema.NullOr(Schema.String),
  pasteNotice: Schema.NullOr(Schema.String),
  draggingImages: Schema.Boolean,
  selectedModelId: Schema.String,
  selectedProviderAccountId: Schema.NullOr(Schema.String),
  selectedHarness: Schema.NullOr(ProviderHarnessSchema),
  selectedRuntimeId: Schema.NullOr(Schema.String),
  selectedRuntimeKind: Schema.NullOr(AgentRuntimeKind),
  selectedRuntimeLabel: Schema.NullOr(Schema.String),
  selectedModels: Schema.Array(OASelectedModelTarget),
  effort: OAEffortLevel,
  runtimeMode: OARuntimeMode,
  dispatchModeOverride: Schema.NullOr(ComposerDispatchMode),
  modelPickerOpen: Schema.Boolean,
  permissionsOpen: Schema.Boolean,
  handoffMenuOpen: Schema.Boolean,
  stashOpen: Schema.Boolean,
  stashEntries: Schema.Array(PromptStashEntry),
  modelSearch: Schema.String,
  highlightedModelIndex: Schema.Number,
  previewMode: Schema.NullOr(OARuntimeMode),
  mentionDismissedForPrompt: Schema.NullOr(Schema.String),
  dismissedTriggerFrom: Schema.NullOr(Schema.Number),
  mentionIndex: Schema.Number,
  historyPosition: Schema.NullOr(HistoryPositionSchema),
  editingQueuedId: Schema.NullOr(Schema.String),
  savedDraftBeforeEdit: Schema.NullOr(SavedDraftSchema),
  inlinePasteBypassActive: Schema.Boolean,
  suggestionIndex: Schema.Number,
  dismissedSuggestionsKey: Schema.NullOr(Schema.String),
  ingestingUrl: Schema.NullOr(Schema.String),
  dismissedUrlChip: Schema.NullOr(Schema.String)
})

const OAComposerMessage = UiSchema.TaggedEnum({
  Noop: {},
  UpdatedPrompt: { value: Schema.String },
  AppliedExternalPrefill: { text: Schema.String, append: Schema.Boolean },
  AddedContextChip: { chip: OAContextChipSchema },
  AddedDiffReviewChip: { chip: DiffReviewCommentChip },
  RemovedContextChip: { id: Schema.String },
  ReceivedPreviewChip: { chip: PreviewContextChipSchema },
  AppliedExternalDraft: {
    draftKey: Schema.String,
    prompt: Schema.String,
    attachments: Schema.Array(ImageAttachment)
  },
  ReceivedCitation: { messageId: Schema.String, text: Schema.String },
  ChoseFiles: { files: Schema.Array(Schema.instanceOf(File)) },
  CompletedProcessImages: {
    attachments: Schema.Array(ImageAttachment),
    error: Schema.NullOr(Schema.String)
  },
  CompletedProcessDocuments: {
    fileAttachments: Schema.Array(FileAttachmentRef),
    error: Schema.NullOr(Schema.String)
  },
  RemovedAttachment: { id: Schema.String },
  RemovedFileAttachment: { id: Schema.String },
  RemovedChip: { id: Schema.String },
  DismissedAttachmentError: {},
  DismissedPasteNotice: {},
  ChangedDraggingImages: { dragging: Schema.Boolean },
  HandledLargePaste: { text: Schema.String, bypassInline: Schema.Boolean },
  NoticedHiddenCharsStripped: { count: Schema.Number },
  ArmedInlinePasteBypass: {},
  ToggledModelPicker: {},
  ToggledPermissions: {},
  ToggledHandoffMenu: {},
  ToggledStashMenu: {},
  ClosedPopovers: {},
  UpdatedModelSearch: { value: Schema.String },
  MovedModelHighlight: { delta: Schema.Number, count: Schema.Number },
  SelectedModel: {
    id: Schema.String,
    providerAccountId: Schema.optional(Schema.String),
    harness: Schema.optional(ProviderHarnessSchema),
    runtimeId: Schema.optional(Schema.String),
    runtimeKind: Schema.optional(AgentRuntimeKind),
    runtimeLabel: Schema.optional(Schema.String)
  },
  ToggledMultiModel: { target: OASelectedModelTarget },
  RemovedMultiModel: { key: Schema.String },
  ClearedMultiModels: {},
  PickedHandoffTarget: {
    target: Schema.Literals(["cloud", "desktop"]),
    desktopHostId: Schema.optional(Schema.String)
  },
  SelectedEffort: { effort: OAEffortLevel },
  SelectedRuntimeMode: { mode: OARuntimeMode },
  SelectedDispatchMode: { mode: ComposerDispatchMode },
  HoveredRuntimeMode: { mode: Schema.NullOr(OARuntimeMode) },
  MovedMentionHighlight: { delta: Schema.Number, count: Schema.Number },
  PickedMentionIndex: { index: Schema.Number },
  DismissedMentionPopover: { triggerFrom: Schema.optional(Schema.Number) },
  SteppedHistory: { direction: Schema.Literals(["backward", "forward"]) },
  TriggeredStashShortcut: {},
  RestoredStashEntry: { id: Schema.String },
  DeletedStashEntry: { id: Schema.String },
  StartedEditingQueued: { id: Schema.String },
  CancelledEditingQueued: {},
  ClickedSendQueuedNow: { id: Schema.String },
  ClickedRemoveQueued: { id: Schema.String },
  RequestedSubmit: { overrideAction: Schema.optional(ComposerDispatchMode) },
  RequestedStop: {},
  ClickedEnvironments: {},
  AcceptedPromptSuggestion: { text: Schema.String },
  DismissedPromptSuggestion: { key: Schema.String },
  CycledPromptSuggestion: { count: Schema.Number },
  ClickedIngestUrl: { url: Schema.String },
  CompletedIngestUrl: {
    url: Schema.String,
    chip: Schema.NullOr(ContextChipRecord),
    error: Schema.NullOr(Schema.String)
  },
  ClickedDictation: {},
  ClickedLiveVoice: {},
  ClickedStopVoice: {}
})

const nextLocalId = (prefix: string): string => {
  if (
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.randomUUID === "function"
  ) {
    return `${prefix}_${globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

const InsertInlineChipCommand = Command.make(
  "oa-composer/InsertInlineChip",
  {
    args: {
      handleKey: Schema.String,
      nodeKind: Schema.Literals(["mentionChip", "skillChip", "toolChip", "contextChip"]),
      id: Schema.String,
      label: Schema.String,
      refId: Schema.optional(Schema.String),
      detail: Schema.optional(Schema.String),
      chipKind: Schema.optional(Schema.String),
      renderedText: Schema.optional(Schema.String),
      rangeFrom: Schema.Number,
      rangeTo: Schema.Number
    },
    mode: "queue"
  },
  (args) =>
    Effect.sync(() => {
      const handle = getComposerHandle(args.handleKey)
      if (handle && handle.engine === "prosemirror") {
        const spec: ComposerInlineChipSpec = {
          nodeKind: args.nodeKind,
          id: args.id,
          label: args.label,
          ...(args.refId !== undefined ? { refId: args.refId } : {}),
          ...(args.detail !== undefined ? { detail: args.detail } : {}),
          ...(args.chipKind !== undefined ? { chipKind: args.chipKind } : {}),
          ...(args.renderedText !== undefined ? { renderedText: args.renderedText } : {})
        }
        // ProseMirror text positions are 1-based inside the first paragraph
        handle.insertChip(spec, { from: args.rangeFrom + 1, to: args.rangeTo + 1 })
      }
      return OAComposerMessage.Noop()
    })
)

const ProcessComposerImages = Command.make(
  "oa-composer/ProcessImages",
  {
    args: {
      files: Schema.Array(Schema.instanceOf(File)),
      existingCount: Schema.Number
    },
    mode: "queue"
  },
  ({ files, existingCount }) =>
    Effect.promise(async () => {
      const result = await processImageFiles(files, existingCount)
      return OAComposerMessage.CompletedProcessImages({
        attachments: [...result.attachments],
        error: result.error
      })
    })
)

const uploadOrReadSingleDocument = async (
  file: File,
  sessionId?: string | undefined
): Promise<FileAttachmentRef> => {
  const classified = classifyAttachmentFile(file.name, file.type)
  if (!classified.supported) {
    throw new Error(`Unsupported file format "${file.name}".`)
  }
  if (file.size === 0) {
    throw new Error(`"${file.name}" is empty.`)
  }
  if (file.size > MAX_DOCUMENT_UPLOAD_BYTES) {
    throw new Error(
      `"${file.name}" exceeds the ${formatByteSize(MAX_DOCUMENT_UPLOAD_BYTES)} upload limit.`
    )
  }

  const canUploadToServer =
    typeof sessionId === "string" &&
    sessionId.trim().length > 0 &&
    typeof globalThis.fetch === "function" &&
    typeof window !== "undefined" &&
    typeof window.location?.origin === "string" &&
    window.location.origin.startsWith("http")

  if (canUploadToServer) {
    try {
      const form = new FormData()
      form.append("file", file, file.name)
      const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/uploads`, {
        method: "POST",
        body: form
      })
      if (res.ok) {
        const payload = (await res.json()) as { attachment?: unknown }
        const decoded = Schema.decodeUnknownOption(FileAttachmentRef)(payload.attachment)
        if (decoded._tag === "Some") {
          return decoded.value
        }
      } else {
        const errBody = (await res.json().catch(() => ({}))) as { error?: unknown }
        if (typeof errBody.error === "string" && errBody.error.length > 0) {
          throw new Error(errBody.error)
        }
      }
    } catch (err) {
      if (err instanceof Error && !err.message.toLowerCase().includes("fetch")) {
        throw err
      }
    }
  }

  let extractedText: string | undefined = undefined
  if (
    classified.category === "text" ||
    classified.category === "code" ||
    classified.category === "csv" ||
    classified.category === "ipynb" ||
    classified.category === "pasted-text"
  ) {
    extractedText = await file.text()
  }

  return {
    id: nextLocalId("doc"),
    name: file.name || "attachment",
    mimeType: classified.mimeType,
    sizeBytes: file.size,
    category: classified.category,
    ...(extractedText !== undefined
      ? { extractedText, extractedChars: extractedText.length }
      : {}),
    source: "upload",
    status: "ready"
  }
}

const ProcessComposerDocuments = Command.make(
  "oa-composer/ProcessDocuments",
  {
    args: {
      files: Schema.Array(Schema.instanceOf(File)),
      existingCount: Schema.Number,
      sessionId: Schema.optional(Schema.String)
    },
    mode: "queue"
  },
  ({ files, existingCount, sessionId }) =>
    Effect.promise(async () => {
      const remaining = Math.max(0, MAX_COMPOSER_FILE_ATTACHMENTS - existingCount)
      if (remaining === 0) {
        return OAComposerMessage.CompletedProcessDocuments({
          fileAttachments: [],
          error: `You can attach up to ${MAX_COMPOSER_FILE_ATTACHMENTS} files per message.`
        })
      }
      const accepted = files.slice(0, remaining)
      let firstError: string | null =
        files.length > remaining
          ? `Only the first ${MAX_COMPOSER_FILE_ATTACHMENTS} files can be attached per message.`
          : null
      const out: Array<FileAttachmentRef> = []
      for (const file of accepted) {
        try {
          out.push(await uploadOrReadSingleDocument(file, sessionId))
        } catch (err) {
          if (firstError === null) {
            firstError = err instanceof Error ? err.message : `Could not attach "${file.name}".`
          }
        }
      }
      return OAComposerMessage.CompletedProcessDocuments({
        fileAttachments: out,
        error: firstError
      })
    })
)

const IngestComposerUrl = Command.make(
  "oa-composer/IngestUrl",
  {
    args: {
      url: Schema.String
    },
    mode: "switch"
  },
  ({ url }) =>
    Effect.promise(async () => {
      if (typeof globalThis.fetch !== "function") {
        return OAComposerMessage.CompletedIngestUrl({
          url,
          chip: null,
          error: "Network fetch is unavailable."
        })
      }
      try {
        const res = await globalThis.fetch("/api/web/fetch", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ url })
        })
        const payload = (await res.json().catch(() => ({}))) as {
          readonly documents?: ReadonlyArray<unknown>
          readonly error?: unknown
        }
        if (!res.ok) {
          const errMsg =
            typeof payload.error === "string" && payload.error.length > 0
              ? payload.error
              : `Failed to read URL (HTTP ${res.status}).`
          return OAComposerMessage.CompletedIngestUrl({
            url,
            chip: null,
            error: errMsg
          })
        }
        const firstRaw = Array.isArray(payload.documents) ? payload.documents[0] : undefined
        const decoded = Schema.decodeUnknownOption(WebDocumentResultSchema)(firstRaw)
        if (decoded._tag === "None") {
          return OAComposerMessage.CompletedIngestUrl({
            url,
            chip: null,
            error: "No readable article or document content returned."
          })
        }
        return OAComposerMessage.CompletedIngestUrl({
          url,
          chip: webDocumentToContextChip(decoded.value, nextLocalId("web")),
          error: null
        })
      } catch (err) {
        return OAComposerMessage.CompletedIngestUrl({
          url,
          chip: null,
          error: err instanceof Error ? err.message : "Failed to read URL."
        })
      }
    })
)

type PasteDropEvent =
  | { readonly _tag: "Files"; readonly files: ReadonlyArray<File> }
  | { readonly _tag: "Dragging"; readonly dragging: boolean }
  | { readonly _tag: "LargePaste"; readonly text: string; readonly bypassInline: boolean }
  | { readonly _tag: "HiddenCharsStripped"; readonly count: number }

export type ComposerContextChipInput = TerminalContextChip | DiffReviewCommentChip

const activeComposerPrefillListeners = new Set<(text: string, append: boolean) => void>()
const activeComposerContextChipListeners = new Set<(chip: ComposerContextChipInput) => void>()
const activeComposerPreviewChipListeners = new Set<(chip: PreviewContextChipSchema) => void>()
const activeComposerDraftListeners = new Set<
  (draftKey: string, prompt: string, attachments: ReadonlyArray<ImageAttachment>) => void
>()
let pendingComposerPrefill: { readonly text: string; readonly append: boolean } | null = null

export const dispatchComposerPrefill = (text: string, append = false): boolean => {
  if (activeComposerPrefillListeners.size === 0) {
    pendingComposerPrefill = { text, append }
    return false
  }
  pendingComposerPrefill = null
  for (const fn of activeComposerPrefillListeners) {
    try {
      fn(text, append)
    } catch {
      // isolate listener errors
    }
  }
  return true
}

export const dispatchComposerContextChip = (chip: ComposerContextChipInput): boolean => {
  if (activeComposerContextChipListeners.size === 0) return false
  for (const fn of activeComposerContextChipListeners) {
    try {
      fn(chip)
    } catch {
      // isolate listener errors
    }
  }
  return true
}

export const dispatchComposerPreviewChip = (chip: PreviewContextChipSchema): boolean => {
  if (activeComposerPreviewChipListeners.size === 0) return false
  for (const fn of activeComposerPreviewChipListeners) {
    try {
      fn(chip)
    } catch {
      // isolate listener errors
    }
  }
  return true
}

export const dispatchComposerDraft = (
  draftKey: string,
  prompt: string,
  attachments: ReadonlyArray<ImageAttachment>
): boolean => {
  if (activeComposerDraftListeners.size === 0) return false
  for (const fn of activeComposerDraftListeners) {
    try {
      fn(draftKey, prompt, attachments)
    } catch {
      // isolate listener errors
    }
  }
  return true
}

const composerExternalPrefillSubscription = Subscription.make(
  "oa-composer/ExternalPrefill",
  Stream.callback<typeof OAComposerMessage.Type>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listener = (text: string, append: boolean) => {
          Queue.offerUnsafe(queue, OAComposerMessage.AppliedExternalPrefill({ text, append }))
        }
        const chipListener = (chip: ComposerContextChipInput) => {
          if ("terminalId" in chip) {
            Queue.offerUnsafe(queue, OAComposerMessage.AddedContextChip({ chip }))
          } else {
            Queue.offerUnsafe(queue, OAComposerMessage.AddedDiffReviewChip({ chip }))
          }
        }
        const previewChipListener = (chip: PreviewContextChipSchema) => {
          Queue.offerUnsafe(queue, OAComposerMessage.ReceivedPreviewChip({ chip }))
        }
        const draftListener = (
          draftKey: string,
          prompt: string,
          attachments: ReadonlyArray<ImageAttachment>
        ) => {
          Queue.offerUnsafe(
            queue,
            OAComposerMessage.AppliedExternalDraft({
              draftKey,
              prompt,
              attachments: [...attachments]
            })
          )
        }
        activeComposerPrefillListeners.add(listener)
        activeComposerContextChipListeners.add(chipListener)
        activeComposerPreviewChipListeners.add(previewChipListener)
        activeComposerDraftListeners.add(draftListener)
        if (pendingComposerPrefill !== null) {
          const queued = pendingComposerPrefill
          pendingComposerPrefill = null
          listener(queued.text, queued.append)
        }
        return () => {
          activeComposerPrefillListeners.delete(listener)
          activeComposerContextChipListeners.delete(chipListener)
          activeComposerPreviewChipListeners.delete(previewChipListener)
          activeComposerDraftListeners.delete(draftListener)
        }
      }),
      (cleanup) => Effect.sync(cleanup)
    )
  )
)

const composerCitationSubscription = subscribeComposerCitations(
  "oa-composer/Citations",
  (citation: ComposerCitationPayload) =>
    OAComposerMessage.ReceivedCitation({
      messageId: citation.messageId,
      text: citation.text
    })
)

const AttachComposerPasteDrop = Mount.makeStream(
  "oa-composer/PasteDrop",
  {},
  (node: HTMLElement) =>
    Stream.callback<PasteDropEvent>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          let dragDepth = 0
          let bypassInlineUntil = 0

          const hasDraggedFiles = (ev: DragEvent): boolean => {
            const types = ev.dataTransfer?.types
            if (!types) return false
            for (let i = 0; i < types.length; i += 1) {
              if (types[i] === "Files") return true
            }
            return false
          }

          const onKeyDown = (ev: KeyboardEvent) => {
            if ((ev.metaKey || ev.ctrlKey) && ev.shiftKey && ev.key.toLowerCase() === "v") {
              bypassInlineUntil = Date.now() + 800
            }
          }

          const onPaste = (ev: ClipboardEvent) => {
            if (ev.defaultPrevented) return
            const files = extractSupportedFilesFromDataTransfer(ev.clipboardData)
            if (files.length > 0) {
              ev.preventDefault()
              Queue.offerUnsafe(queue, { _tag: "Files", files })
              return
            }
            const rawPlain = ev.clipboardData?.getData("text/plain") ?? ""
            const sanitized = stripHiddenCharacters(rawPlain)
            if (sanitized.removedCount > 0) {
              Queue.offerUnsafe(queue, {
                _tag: "HiddenCharsStripped",
                count: sanitized.removedCount
              })
            }
            const bypass = Date.now() <= bypassInlineUntil
            bypassInlineUntil = 0
            if (sanitized.text.length > 0 && shouldAutoAttachPastedText(sanitized.text, false)) {
              ev.preventDefault()
              Queue.offerUnsafe(queue, {
                _tag: "LargePaste",
                text: sanitized.text,
                bypassInline: bypass
              })
            }
          }

          const onDragEnter = (ev: DragEvent) => {
            if (!hasDraggedFiles(ev)) return
            ev.preventDefault()
            dragDepth += 1
            if (dragDepth === 1) {
              Queue.offerUnsafe(queue, { _tag: "Dragging", dragging: true })
            }
          }

          const onDragOver = (ev: DragEvent) => {
            if (!hasDraggedFiles(ev)) return
            ev.preventDefault()
            if (ev.dataTransfer) {
              ev.dataTransfer.dropEffect = "copy"
            }
          }

          const onDragLeave = (ev: DragEvent) => {
            if (!hasDraggedFiles(ev)) return
            dragDepth = Math.max(0, dragDepth - 1)
            if (dragDepth === 0) {
              Queue.offerUnsafe(queue, { _tag: "Dragging", dragging: false })
            }
          }

          const onDrop = (ev: DragEvent) => {
            dragDepth = 0
            Queue.offerUnsafe(queue, { _tag: "Dragging", dragging: false })
            if (ev.defaultPrevented) return
            const files = extractSupportedFilesFromDataTransfer(ev.dataTransfer)
            if (files.length > 0) {
              ev.preventDefault()
              Queue.offerUnsafe(queue, { _tag: "Files", files })
            }
          }

          node.addEventListener("keydown", onKeyDown, true)
          node.addEventListener("paste", onPaste)
          node.addEventListener("dragenter", onDragEnter)
          node.addEventListener("dragover", onDragOver)
          node.addEventListener("dragleave", onDragLeave)
          node.addEventListener("drop", onDrop)

          return () => {
            node.removeEventListener("keydown", onKeyDown, true)
            node.removeEventListener("paste", onPaste)
            node.removeEventListener("dragenter", onDragEnter)
            node.removeEventListener("dragover", onDragOver)
            node.removeEventListener("dragleave", onDragLeave)
            node.removeEventListener("drop", onDrop)
          }
        }),
        (cleanup) => Effect.sync(cleanup)
      )
    )
)

export const OAComposer = Html.component({
  name: "OAComposer",
  props: OAComposerProps,
  model: OAComposerModel,
  message: OAComposerMessage,
  events: OAComposerEvents,
  restore: false
}).make({
  init: ($) => {
    const models = resolveModelsCatalog($.props)
    const initialRuntimeId = $.props.selectedRuntimeId ?? null
    const initialModelId = $.props.model ?? models[0]!.id
    const initialOption = findActiveModelOption(
      models,
      initialModelId,
      $.props.providerAccountId,
      initialRuntimeId
    )
    const initialAccountId =
      $.props.providerAccountId ?? initialOption.providerAccountId ?? null
    return {
      prompt: "",
      promptSyncVersion: 0,
      chips: [],
      attachments: [],
      contextChips: [],
      fileAttachments: [],
      processingImages: false,
      processingDocuments: false,
      attachmentError: null,
      pasteNotice: null,
      draggingImages: false,
      selectedModelId: initialOption.runtimeId ? initialOption.id : initialModelId,
      selectedProviderAccountId: initialAccountId,
      selectedHarness: initialOption.harness ?? null,
      selectedRuntimeId: initialOption.runtimeId ?? initialRuntimeId,
      selectedRuntimeKind: initialOption.runtimeKind ?? null,
      selectedRuntimeLabel: initialOption.runtimeLabel ?? null,
      selectedModels: [],
      effort: normalizeEffort($.props.effort ?? "low"),
      runtimeMode: $.props.runtimeMode ?? ("full-access" as const),
      dispatchModeOverride: null,
      modelPickerOpen: false,
      permissionsOpen: false,
      handoffMenuOpen: false,
      stashOpen: false,
      stashEntries: $.props.initialStashEntries ? [...$.props.initialStashEntries] : [],
      modelSearch: "",
      highlightedModelIndex: 0,
      previewMode: null,
      mentionDismissedForPrompt: null,
      dismissedTriggerFrom: null,
      mentionIndex: 0,
      historyPosition: null,
      editingQueuedId: null,
      savedDraftBeforeEdit: null,
      inlinePasteBypassActive: false,
      suggestionIndex: 0,
      dismissedSuggestionsKey: null,
      ingestingUrl: null,
      dismissedUrlChip: null
    }
  },
  subscriptions: () => [composerExternalPrefillSubscription, composerCitationSubscription],
  update: {
    Noop: ($) => $.model,

    UpdatedPrompt: ($, { value }) => {
      const nextTrigger = detectComposerTrigger(value)
      const keepDismissedTriggerFrom =
        $.model.dismissedTriggerFrom !== null &&
        nextTrigger !== null &&
        nextTrigger.rangeStart === $.model.dismissedTriggerFrom
          ? $.model.dismissedTriggerFrom
          : null
      return $.evolve({
        prompt: value,
        mentionIndex: 0,
        mentionDismissedForPrompt:
          $.model.mentionDismissedForPrompt === value ? value : null,
        dismissedTriggerFrom: keepDismissedTriggerFrom,
        historyPosition: null,
        pasteNotice: null,
        inlinePasteBypassActive: false
      }).emit(
        OAComposerEvents.ChangedDraft({
          prompt: value,
          attachments: [...$.model.attachments]
        })
      )
    },

    AppliedExternalPrefill: ($, { text, append }) => {
      const next =
        append && $.model.prompt.trim().length > 0
          ? `${$.model.prompt.replace(/\s+$/, "")} ${text.trim()}`
          : text
      return $.evolve({
        prompt: next,
        promptSyncVersion: $.model.promptSyncVersion + 1,
        historyPosition: null,
        mentionDismissedForPrompt: null,
        dismissedTriggerFrom: null
      }).emit(
        OAComposerEvents.ChangedDraft({
          prompt: next,
          attachments: [...$.model.attachments]
        })
      )
    },

    AppliedExternalDraft: ($, { draftKey, prompt, attachments }) => {
      if (!$.props.draftKey || $.props.draftKey !== draftKey) return $.model
      if (
        $.model.prompt.length > 0 ||
        $.model.attachments.length > 0 ||
        $.model.chips.length > 0 ||
        $.model.fileAttachments.length > 0 ||
        $.model.contextChips.length > 0
      ) {
        return $.model
      }
      return $.evolve({
        prompt,
        promptSyncVersion: $.model.promptSyncVersion + 1,
        attachments: [...attachments].slice(0, MAX_IMAGE_ATTACHMENTS)
      })
    },

    AddedContextChip: ($, { chip }) => {
      const trimmed = chip.text.trim()
      if (trimmed.length === 0) return $.model
      const deduped = $.model.contextChips.filter((c) => c.id !== chip.id)
      return $.evolve({
        contextChips: [...deduped, { ...chip, text: trimmed }].slice(-8)
      })
    },

    AddedDiffReviewChip: ($, { chip }) => {
      const record = diffReviewCommentToContextChip(chip)
      const deduped = $.model.chips.filter((c) => c.id !== record.id)
      return $.evolve({
        chips: [...deduped, record].slice(-20)
      })
    },

    RemovedContextChip: ($, { id }) =>
      $.evolve({
        contextChips: $.model.contextChips.filter((c) => c.id !== id)
      }),

    ReceivedPreviewChip: ($, { chip }) => {
      const mappedKind =
        chip.kind === "element"
          ? ("preview-element" as const)
          : chip.kind === "region"
            ? ("preview-region" as const)
            : ("preview-annotation" as const)
      const meta: Record<string, string> = { url: chip.url }
      if (chip.selector) meta["selector"] = chip.selector
      if (chip.tagName) meta["tagName"] = chip.tagName
      if (chip.textPreview) meta["textPreview"] = chip.textPreview
      if (chip.note) meta["note"] = chip.note
      if (chip.rect) {
        meta["rect"] = `x=${Math.round(chip.rect.x)}, y=${Math.round(chip.rect.y)}, w=${Math.round(chip.rect.width)}, h=${Math.round(chip.rect.height)}`
      }
      if (chip.imageAttachment) {
        meta["attachmentId"] = chip.imageAttachment.id
        meta["thumbDataUrl"] = attachmentPreviewUrl(chip.imageAttachment)
      }
      const nextChip: ContextChipRecord = {
        id: chip.id,
        kind: mappedKind,
        label: chip.label,
        detail: chip.url,
        ...(chip.selector ? { refId: chip.selector } : {}),
        meta
      }
      const nextChips = [...$.model.chips.filter((c) => c.id !== chip.id), nextChip]
      const nextAttachments = chip.imageAttachment
        ? [
            ...$.model.attachments.filter((a) => a.id !== chip.imageAttachment!.id),
            chip.imageAttachment
          ].slice(0, MAX_IMAGE_ATTACHMENTS)
        : $.model.attachments
      return $.evolve({
        chips: nextChips,
        attachments: nextAttachments,
        attachmentError: null
      }).emit(
        OAComposerEvents.ChangedDraft({
          prompt: $.model.prompt,
          attachments: [...nextAttachments]
        })
      )
    },

    ReceivedCitation: ($, { messageId, text }) => {
      const clean = text.trim()
      if (clean.length === 0) return $.model
      const snippet = clean.replace(/\s+/g, " ")
      const chip: ContextChipRecord = {
        id: nextLocalId("cite"),
        kind: "citation",
        label: `“${snippet.slice(0, 64)}${snippet.length > 64 ? "…" : ""}”`,
        detail: snippet,
        refId: messageId,
        meta: { citationText: clean, messageId }
      }
      return $.evolve({
        chips: [...$.model.chips, chip]
      })
    },

    ChoseFiles: ($, { files }) => {
      if (files.length === 0) return $.model
      const imageFiles: Array<File> = []
      const docFiles: Array<File> = []
      for (const file of files) {
        const cls = classifyAttachmentFile(file.name, file.type)
        if (cls.category === "image") {
          imageFiles.push(file)
        } else {
          docFiles.push(file)
        }
      }
      const cmds = []
      if (imageFiles.length > 0) {
        cmds.push(
          ProcessComposerImages.make({
            files: imageFiles,
            existingCount: $.model.attachments.length
          })
        )
      }
      if (docFiles.length > 0) {
        cmds.push(
          ProcessComposerDocuments.make({
            files: docFiles,
            existingCount: $.model.fileAttachments.length,
            ...($.props.sessionId !== undefined ? { sessionId: $.props.sessionId } : {})
          })
        )
      }
      return $.evolve({
        processingImages: imageFiles.length > 0 ? true : $.model.processingImages,
        processingDocuments: docFiles.length > 0 ? true : $.model.processingDocuments,
        attachmentError: null,
        draggingImages: false
      }).run(...cmds)
    },

    CompletedProcessImages: ($, { attachments, error }) => {
      const nextAttachments = [...$.model.attachments, ...attachments].slice(
        0,
        MAX_IMAGE_ATTACHMENTS
      )
      return $.evolve({
        processingImages: false,
        attachmentError: error ?? $.model.attachmentError,
        attachments: nextAttachments
      }).emit(
        OAComposerEvents.ChangedDraft({
          prompt: $.model.prompt,
          attachments: nextAttachments
        })
      )
    },

    CompletedProcessDocuments: ($, { fileAttachments, error }) =>
      $.evolve({
        processingDocuments: false,
        attachmentError: error ?? $.model.attachmentError,
        fileAttachments: [...$.model.fileAttachments, ...fileAttachments].slice(
          0,
          MAX_COMPOSER_FILE_ATTACHMENTS
        )
      }),

    RemovedAttachment: ($, { id }) => {
      const nextAttachments = $.model.attachments.filter((a) => a.id !== id)
      return $.evolve({
        attachments: nextAttachments,
        attachmentError: null
      }).emit(
        OAComposerEvents.ChangedDraft({
          prompt: $.model.prompt,
          attachments: nextAttachments
        })
      )
    },

    RemovedFileAttachment: ($, { id }) =>
      $.evolve({
        fileAttachments: $.model.fileAttachments.filter((f) => f.id !== id),
        attachmentError: null
      }),

    RemovedChip: ($, { id }) => {
      const removed = $.model.chips.find((c) => c.id === id)
      const linkedAttachmentId = removed?.meta?.["attachmentId"]
      const nextChips = $.model.chips.filter((c) => c.id !== id)
      if (!linkedAttachmentId) {
        return $.evolve({ chips: nextChips })
      }
      const nextAttachments = $.model.attachments.filter((a) => a.id !== linkedAttachmentId)
      return $.evolve({
        chips: nextChips,
        attachments: nextAttachments
      }).emit(
        OAComposerEvents.ChangedDraft({
          prompt: $.model.prompt,
          attachments: nextAttachments
        })
      )
    },

    DismissedAttachmentError: ($) => $.evolve({ attachmentError: null }),
    DismissedPasteNotice: ($) => $.evolve({ pasteNotice: null }),
    ChangedDraggingImages: ($, { dragging }) => $.evolve({ draggingImages: dragging }),
    ArmedInlinePasteBypass: ($) => $.evolve({ inlinePasteBypassActive: true }),

    NoticedHiddenCharsStripped: ($, { count }) =>
      count > 0
        ? $.evolve({
            pasteNotice: `Stripped ${count} hidden/invisible character${count === 1 ? "" : "s"} from paste`
          })
        : $.model,

    HandledLargePaste: ($, { text, bypassInline }) => {
      const effectiveBypass = bypassInline || $.model.inlinePasteBypassActive
      if (!shouldAutoAttachPastedText(text, effectiveBypass)) {
        const nextPrompt = $.model.prompt.length > 0 ? `${$.model.prompt}${text}` : text
        return $.evolve({
          prompt: nextPrompt,
          promptSyncVersion: $.model.promptSyncVersion + 1,
          inlinePasteBypassActive: false,
          pasteNotice: null
        })
      }
      const sizeBytes = utf8ByteSize(text)
      if ($.model.fileAttachments.length >= MAX_COMPOSER_FILE_ATTACHMENTS) {
        return $.evolve({
          inlinePasteBypassActive: false,
          attachmentError: `Maximum ${MAX_COMPOSER_FILE_ATTACHMENTS} files attached.`
        })
      }
      const fileName = nextPastedTextFileName($.model.fileAttachments.map((f) => f.name))
      const attachment: FileAttachmentRef = {
        id: nextLocalId("paste"),
        name: fileName,
        mimeType: "text/plain",
        sizeBytes,
        category: "pasted-text",
        extractedText: text,
        extractedChars: text.length,
        source: "pasted-text",
        status: "ready"
      }
      return $.evolve({
        fileAttachments: [...$.model.fileAttachments, attachment],
        inlinePasteBypassActive: false,
        pasteNotice: `Pasted ${formatByteSize(sizeBytes)} converted to ${fileName} (⌘⇧V pastes inline)`
      })
    },

    ToggledModelPicker: ($) =>
      $.evolve({
        modelPickerOpen: !$.model.modelPickerOpen,
        permissionsOpen: false,
        handoffMenuOpen: false,
        stashOpen: false,
        modelSearch: "",
        highlightedModelIndex: 0
      }),

    ToggledPermissions: ($) =>
      $.evolve({
        permissionsOpen: !$.model.permissionsOpen,
        modelPickerOpen: false,
        handoffMenuOpen: false,
        stashOpen: false,
        previewMode: null
      }),

    ToggledHandoffMenu: ($) =>
      $.evolve({
        handoffMenuOpen: !$.model.handoffMenuOpen,
        modelPickerOpen: false,
        permissionsOpen: false,
        stashOpen: false,
        previewMode: null
      }),

    ToggledStashMenu: ($) =>
      $.evolve({
        stashOpen: !$.model.stashOpen,
        permissionsOpen: false,
        handoffMenuOpen: false,
        modelPickerOpen: false
      }),

    ClosedPopovers: ($) =>
      $.evolve({
        modelPickerOpen: false,
        permissionsOpen: false,
        handoffMenuOpen: false,
        stashOpen: false,
        previewMode: null
      }),

    UpdatedModelSearch: ($, { value }) =>
      $.evolve({ modelSearch: value, highlightedModelIndex: 0 }),

    MovedModelHighlight: ($, { delta, count }) => {
      if (count <= 0) return $.evolve({ highlightedModelIndex: 0 })
      const next = ($.model.highlightedModelIndex + delta + count) % count
      return $.evolve({ highlightedModelIndex: next })
    },

    SelectedModel: ($, { id, providerAccountId, harness, runtimeId, runtimeKind, runtimeLabel }) =>
      $.evolve({
        selectedModelId: id,
        selectedProviderAccountId: providerAccountId ?? null,
        selectedHarness: harness ?? null,
        selectedRuntimeId: runtimeId ?? null,
        selectedRuntimeKind: runtimeKind ?? null,
        selectedRuntimeLabel: runtimeLabel ?? null,
        selectedModels: [],
        modelPickerOpen: false,
        modelSearch: "",
        highlightedModelIndex: 0
      }).emit(
        OAComposerEvents.ChangedModel({
          model: id,
          ...(providerAccountId !== undefined ? { providerAccountId } : {}),
          ...(harness !== undefined ? { harness } : {}),
          ...(runtimeId !== undefined ? { runtimeId } : {}),
          ...(runtimeKind !== undefined ? { runtimeKind } : {}),
          ...(runtimeLabel !== undefined ? { runtimeLabel } : {})
        })
      ),

    ToggledMultiModel: ($, { target }) => {
      const catalog = resolveModelsCatalog($.props)
      const resolvedModelId = $.props.model ?? $.model.selectedModelId
      const resolvedAccountId = $.props.providerAccountId ?? $.model.selectedProviderAccountId
      const resolvedRuntimeId =
        $.props.selectedRuntimeId !== undefined
          ? $.props.selectedRuntimeId
          : $.model.selectedRuntimeId
      const activeOption = findActiveModelOption(
        catalog,
        resolvedModelId,
        resolvedAccountId,
        resolvedRuntimeId
      )
      const activeTarget = optionToModelTarget(activeOption)
      const clickedKey = modelTargetKey(target.model, target.providerAccountId, target.runtimeId)
      const current: ReadonlyArray<OASelectedModelTarget> =
        $.model.selectedModels.length > 0 ? $.model.selectedModels : [activeTarget]
      const exists = current.some(
        (m) => modelTargetKey(m.model, m.providerAccountId, m.runtimeId) === clickedKey
      )
      if (exists) {
        const remaining = current.filter(
          (m) => modelTargetKey(m.model, m.providerAccountId, m.runtimeId) !== clickedKey
        )
        if (remaining.length <= 1) {
          const single = remaining[0] ?? activeTarget
          return $.evolve({
            selectedModelId: single.model,
            selectedProviderAccountId: single.providerAccountId ?? null,
            selectedHarness: single.harness ?? null,
            selectedRuntimeId: single.runtimeId ?? null,
            selectedRuntimeKind: single.runtimeKind ?? null,
            selectedRuntimeLabel: single.runtimeLabel ?? null,
            selectedModels: []
          })
        }
        return $.evolve({ selectedModels: [...remaining] })
      }
      if (current.length >= MAX_MULTI_MODEL_SELECTION) return $.model
      const nextList = [...current, target]
      return $.evolve({ selectedModels: nextList.length > 1 ? nextList : [] })
    },

    RemovedMultiModel: ($, { key }) => {
      const remaining = $.model.selectedModels.filter(
        (m) => modelTargetKey(m.model, m.providerAccountId, m.runtimeId) !== key
      )
      if (remaining.length <= 1) {
        const single = remaining[0]
        return $.evolve({
          ...(single !== undefined
            ? {
                selectedModelId: single.model,
                selectedProviderAccountId: single.providerAccountId ?? null,
                selectedHarness: single.harness ?? null,
                selectedRuntimeId: single.runtimeId ?? null,
                selectedRuntimeKind: single.runtimeKind ?? null,
                selectedRuntimeLabel: single.runtimeLabel ?? null
              }
            : {}),
          selectedModels: []
        })
      }
      return $.evolve({ selectedModels: [...remaining] })
    },

    ClearedMultiModels: ($) => $.evolve({ selectedModels: [] }),

    PickedHandoffTarget: ($, { target, desktopHostId }) =>
      $.evolve({
        handoffMenuOpen: false,
        modelPickerOpen: false,
        permissionsOpen: false,
        stashOpen: false
      }).emit(
        OAComposerEvents.RequestedTargetHandoff({
          target,
          ...(desktopHostId !== undefined ? { desktopHostId } : {})
        })
      ),

    SelectedEffort: ($, { effort }) =>
      $.evolve({ effort }).emit(OAComposerEvents.ChangedEffort({ effort })),

    SelectedRuntimeMode: ($, { mode }) =>
      $.evolve({
        runtimeMode: mode,
        permissionsOpen: false,
        previewMode: null
      }).emit(OAComposerEvents.ChangedRuntimeMode({ mode })),

    SelectedDispatchMode: ($, { mode }) => {
      writeLocalDispatchMode(mode)
      return $.evolve({
        dispatchModeOverride: mode,
        permissionsOpen: false
      }).emit(OAComposerEvents.ChangedDispatchMode({ mode }))
    },

    HoveredRuntimeMode: ($, { mode }) => $.evolve({ previewMode: mode }),

    MovedMentionHighlight: ($, { delta, count }) => {
      if (count <= 0) return $.model
      const next = ($.model.mentionIndex + delta + count) % count
      return $.evolve({ mentionIndex: next })
    },

    DismissedMentionPopover: ($, { triggerFrom }) => {
      const detected = detectComposerTrigger($.model.prompt)
      return $.evolve({
        mentionDismissedForPrompt: $.model.prompt,
        dismissedTriggerFrom: triggerFrom ?? detected?.rangeStart ?? null,
        mentionIndex: 0
      })
    },

    PickedMentionIndex: ($, { index }) => {
      const trigger = detectComposerTrigger($.model.prompt)
      if (!trigger) return $.model
      const models =
        $.props.models && $.props.models.length > 0 ? $.props.models : OA_DEFAULT_MODELS
      const items = buildMentionPopoverItems({
        trigger,
        files: $.props.mentionFiles ?? [],
        prs: $.props.mentionPrs ?? [],
        threads: $.props.mentionThreads ?? [],
        models
      })
      const picked = items[Math.max(0, Math.min(items.length - 1, index))]
      if (!picked) return $.model

      const replaced = replaceTriggerRange(
        $.model.prompt,
        trigger.rangeStart,
        trigger.rangeEnd,
        picked.kind === "session" ? `@session:${picked.refId} ` : ""
      )
      const cleanedPrompt = replaced.nextText.replace(/^\s+/, "")

      if (picked.kind === "slash") {
        if (picked.command === "plan") {
          return $.evolve({
            prompt: cleanedPrompt,
            promptSyncVersion: $.model.promptSyncVersion + 1,
            runtimeMode: "plan",
            mentionIndex: 0,
            mentionDismissedForPrompt: null,
            dismissedTriggerFrom: null
          }).emit(
            OAComposerEvents.ChangedRuntimeMode({ mode: "plan" }),
            OAComposerEvents.ExecutedSlashCommand({ command: "plan", args: cleanedPrompt.trim() })
          )
        }
        if (picked.command === "clear") {
          return $.evolve({
            prompt: "",
            promptSyncVersion: $.model.promptSyncVersion + 1,
            chips: [],
            attachments: [],
            fileAttachments: [],
            mentionIndex: 0,
            mentionDismissedForPrompt: null,
            dismissedTriggerFrom: null,
            pasteNotice: null
          }).emit(OAComposerEvents.ExecutedSlashCommand({ command: "clear", args: "" }))
        }
        if (picked.command === "model") {
          return $.evolve({
            prompt: cleanedPrompt,
            promptSyncVersion: $.model.promptSyncVersion + 1,
            modelPickerOpen: true,
            permissionsOpen: false,
            stashOpen: false,
            mentionIndex: 0,
            mentionDismissedForPrompt: null,
            dismissedTriggerFrom: null
          }).emit(
            OAComposerEvents.ExecutedSlashCommand({ command: "model", args: cleanedPrompt.trim() })
          )
        }
        return $.evolve({
          prompt: "",
          promptSyncVersion: $.model.promptSyncVersion + 1,
          mentionIndex: 0,
          mentionDismissedForPrompt: null,
          dismissedTriggerFrom: null
        }).emit(
          OAComposerEvents.ExecutedSlashCommand({
            command: picked.command,
            args: cleanedPrompt.trim()
          })
        )
      }

      let newChip: ContextChipRecord
      if (picked.kind === "file") {
        newChip = {
          id: picked.id,
          kind: "file",
          label: picked.label,
          detail: picked.path,
          refId: picked.path
        }
      } else if (picked.kind === "pr") {
        newChip = {
          id: picked.id,
          kind: "pr",
          label: picked.label,
          detail: picked.detail,
          refId: String(picked.pr.prNumber),
          meta: {
            repoSlug: picked.pr.repoSlug,
            status: picked.pr.status,
            ...(picked.pr.url ? { url: picked.pr.url } : {})
          }
        }
      } else if (picked.kind === "thread" || picked.kind === "session") {
        newChip = {
          id: picked.id,
          kind: picked.kind,
          label: picked.label,
          detail: picked.detail,
          refId: picked.refId
        }
      } else if (picked.kind === "model") {
        newChip = {
          id: picked.id,
          kind: "model",
          label: picked.label,
          detail: picked.detail,
          refId: picked.modelId
        }
      } else {
        return $.model
      }

      const exists = $.model.chips.some((c) => c.id === newChip.id)
      const nextChips = exists ? $.model.chips : [...$.model.chips, newChip]
      const handleKey = $.props.textareaTestId ?? "oa-composer-textarea"
      const activeHandle = getComposerHandle(handleKey)
      const useInlinePmChip =
        ($.props.editorEngine ?? "prosemirror") === "prosemirror" &&
        activeHandle?.engine === "prosemirror"

      if (useInlinePmChip) {
        return $.evolve({
          chips: nextChips,
          mentionIndex: 0,
          mentionDismissedForPrompt: null,
          dismissedTriggerFrom: null
        }).run(
          InsertInlineChipCommand.make({
            handleKey,
            nodeKind: "mentionChip",
            id: newChip.id,
            label: newChip.label,
            chipKind: newChip.kind,
            ...(newChip.refId !== undefined ? { refId: newChip.refId } : {}),
            ...(newChip.detail !== undefined ? { detail: newChip.detail } : {}),
            ...(picked.kind === "session" ? { renderedText: `@session:${picked.refId}` } : {}),
            rangeFrom: trigger.rangeStart,
            rangeTo: trigger.rangeEnd
          })
        )
      }

      return $.evolve({
        prompt: replaced.nextText,
        promptSyncVersion: $.model.promptSyncVersion + 1,
        chips: nextChips,
        mentionIndex: 0,
        mentionDismissedForPrompt: null,
        dismissedTriggerFrom: null
      })
    },

    SteppedHistory: ($, { direction }) => {
      const entries = $.props.promptHistory ?? []
      const step = stepPromptHistory({
        direction,
        entries,
        position: $.model.historyPosition,
        currentPrompt: $.model.prompt
      })
      if (!step) return $.model
      return $.evolve({
        prompt: step.prompt,
        promptSyncVersion: $.model.promptSyncVersion + 1,
        chips: [...step.chips],
        historyPosition: step.position,
        mentionDismissedForPrompt: step.prompt
      })
    },

    TriggeredStashShortcut: ($) => {
      const hasDraft =
        $.model.prompt.trim().length > 0 ||
        $.model.chips.length > 0 ||
        $.model.attachments.length > 0 ||
        $.model.fileAttachments.length > 0

      if (hasDraft) {
        const entry: PromptStashEntry = {
          id: nextLocalId("stash"),
          createdAtMs: Date.now(),
          prompt: $.model.prompt,
          chips: [...$.model.chips],
          attachments: [...$.model.attachments],
          fileAttachments: [...$.model.fileAttachments]
        }
        const nextEntries = [entry, ...$.model.stashEntries].slice(0, MAX_STASH_ENTRIES)
        writeLocalPromptStash(nextEntries)
        return $.evolve({
          prompt: "",
          promptSyncVersion: $.model.promptSyncVersion + 1,
          chips: [],
          attachments: [],
          fileAttachments: [],
          stashEntries: nextEntries,
          stashOpen: false,
          pasteNotice: null,
          historyPosition: null
        }).emit(OAComposerEvents.UpdatedStashEntries({ entries: nextEntries }))
      }

      if ($.model.stashEntries.length === 0) return $.model
      const [latest, ...rest] = $.model.stashEntries
      if (!latest) return $.model
      writeLocalPromptStash(rest)
      return $.evolve({
        prompt: latest.prompt,
        promptSyncVersion: $.model.promptSyncVersion + 1,
        chips: [...latest.chips],
        attachments: [...latest.attachments],
        fileAttachments: [...latest.fileAttachments],
        stashEntries: rest,
        stashOpen: false,
        historyPosition: null
      }).emit(OAComposerEvents.UpdatedStashEntries({ entries: rest }))
    },

    RestoredStashEntry: ($, { id }) => {
      const target = $.model.stashEntries.find((e) => e.id === id)
      if (!target) return $.model
      const rest = $.model.stashEntries.filter((e) => e.id !== id)
      writeLocalPromptStash(rest)
      return $.evolve({
        prompt: target.prompt,
        promptSyncVersion: $.model.promptSyncVersion + 1,
        chips: [...target.chips],
        attachments: [...target.attachments],
        fileAttachments: [...target.fileAttachments],
        stashEntries: rest,
        stashOpen: false,
        historyPosition: null
      }).emit(OAComposerEvents.UpdatedStashEntries({ entries: rest }))
    },

    DeletedStashEntry: ($, { id }) => {
      const rest = $.model.stashEntries.filter((e) => e.id !== id)
      writeLocalPromptStash(rest)
      return $.evolve({
        stashEntries: rest,
        stashOpen: rest.length > 0 ? $.model.stashOpen : false
      }).emit(OAComposerEvents.UpdatedStashEntries({ entries: rest }))
    },

    StartedEditingQueued: ($, { id }) => {
      const queuedTurns = $.props.queuedTurns ?? []
      const target = queuedTurns.find((item) => item.id === id)
      if (!target) return $.model
      const savedDraft =
        $.model.editingQueuedId === null
          ? {
              prompt: $.model.prompt,
              chips: [...$.model.chips],
              attachments: [...$.model.attachments],
              fileAttachments: [...$.model.fileAttachments]
            }
          : $.model.savedDraftBeforeEdit
      return $.evolve({
        editingQueuedId: target.id,
        savedDraftBeforeEdit: savedDraft,
        prompt: target.text,
        promptSyncVersion: $.model.promptSyncVersion + 1,
        chips: target.contextChips ? [...target.contextChips] : [],
        attachments: target.attachments ? [...target.attachments] : [],
        fileAttachments: target.fileAttachments ? [...target.fileAttachments] : [],
        mentionDismissedForPrompt: target.text,
        historyPosition: null,
        stashOpen: false,
        permissionsOpen: false,
        modelPickerOpen: false
      })
    },

    CancelledEditingQueued: ($) => {
      if ($.model.editingQueuedId === null) return $.model
      const restore = $.model.savedDraftBeforeEdit
      return $.evolve({
        editingQueuedId: null,
        savedDraftBeforeEdit: null,
        prompt: restore?.prompt ?? "",
        promptSyncVersion: $.model.promptSyncVersion + 1,
        chips: restore ? [...restore.chips] : [],
        attachments: restore ? [...restore.attachments] : [],
        fileAttachments: restore ? [...restore.fileAttachments] : [],
        mentionDismissedForPrompt: null,
        dismissedTriggerFrom: null
      })
    },

    ClickedSendQueuedNow: ($, { id }) => {
      const cancelEdit = $.model.editingQueuedId === id
      const restore = cancelEdit ? $.model.savedDraftBeforeEdit : null
      return (
        cancelEdit
          ? $.evolve({
              editingQueuedId: null,
              savedDraftBeforeEdit: null,
              prompt: restore?.prompt ?? "",
              promptSyncVersion: $.model.promptSyncVersion + 1,
              chips: restore ? [...restore.chips] : [],
              attachments: restore ? [...restore.attachments] : [],
              fileAttachments: restore ? [...restore.fileAttachments] : []
            })
          : $
      ).emit(OAComposerEvents.RequestedSendQueuedNow({ id }))
    },

    ClickedRemoveQueued: ($, { id }) => {
      const cancelEdit = $.model.editingQueuedId === id
      const restore = cancelEdit ? $.model.savedDraftBeforeEdit : null
      return (
        cancelEdit
          ? $.evolve({
              editingQueuedId: null,
              savedDraftBeforeEdit: null,
              prompt: restore?.prompt ?? "",
              promptSyncVersion: $.model.promptSyncVersion + 1,
              chips: restore ? [...restore.chips] : [],
              attachments: restore ? [...restore.attachments] : [],
              fileAttachments: restore ? [...restore.fileAttachments] : []
            })
          : $
      ).emit(OAComposerEvents.RequestedRemoveQueued({ id }))
    },

    RequestedSubmit: ($, { overrideAction }) => {
      const trimmed = $.model.prompt.trim()
      const termChips = $.model.contextChips
      const termPrefix = termChips.map((c) => formatTerminalContextChipBlock(c)).join("\n\n")
      const chips = [...$.model.chips]
      const diffReviewPrefix = chips
        .map((c) => (c.meta?.["source"] === "diff-review" ? (c.meta["promptBlock"] ?? "") : ""))
        .filter((s) => s.length > 0)
        .join("\n\n")
      const chipPrefix = [termPrefix, diffReviewPrefix].filter((s) => s.length > 0).join("\n\n")
      const combinedPrompt =
        chipPrefix.length > 0
          ? trimmed.length > 0
            ? `${chipPrefix}\n\n${trimmed}`
            : chipPrefix
          : trimmed
      const fileAttachments = [...$.model.fileAttachments]
      const attachments = [...$.model.attachments]

      if ($.model.editingQueuedId !== null) {
        const hasEditedContent =
          trimmed.length > 0 ||
          attachments.length > 0 ||
          fileAttachments.length > 0 ||
          chips.length > 0
        if (!hasEditedContent) return $.model
        const editId = $.model.editingQueuedId
        const restore = $.model.savedDraftBeforeEdit
        const sendNow = overrideAction === "steer"
        return $.evolve({
          editingQueuedId: null,
          savedDraftBeforeEdit: null,
          prompt: restore?.prompt ?? "",
          promptSyncVersion: $.model.promptSyncVersion + 1,
          chips: restore ? [...restore.chips] : [],
          attachments: restore ? [...restore.attachments] : [],
          fileAttachments: restore ? [...restore.fileAttachments] : [],
          attachmentError: null,
          pasteNotice: null
        }).emit(
          OAComposerEvents.SavedQueuedEdit({
            id: editId,
            prompt: trimmed,
            attachments,
            fileAttachments,
            chips,
            sendNow
          })
        )
      }

      const slash = parseLeadingSlashCommand(trimmed)
      if (slash !== null) {
        if (slash.command === "clear") {
          return $.evolve({
            prompt: "",
            promptSyncVersion: $.model.promptSyncVersion + 1,
            chips: [],
            contextChips: [],
            attachments: [],
            fileAttachments: [],
            attachmentError: null,
            pasteNotice: null
          }).emit(OAComposerEvents.ExecutedSlashCommand(slash))
        }
        if (slash.command === "plan") {
          if (slash.args.length === 0) {
            return $.evolve({
              prompt: "",
              promptSyncVersion: $.model.promptSyncVersion + 1,
              runtimeMode: "plan"
            }).emit(
              OAComposerEvents.ChangedRuntimeMode({ mode: "plan" }),
              OAComposerEvents.ExecutedSlashCommand(slash)
            )
          }
          const resolvedModel = $.props.model ?? $.model.selectedModelId
          const resolvedEffort = normalizeEffort($.props.effort ?? $.model.effort)
          const planPrompt =
            chipPrefix.length > 0 ? `${chipPrefix}\n\n${slash.args}` : slash.args
          return $.evolve({
            prompt: "",
            promptSyncVersion: $.model.promptSyncVersion + 1,
            chips: [],
            contextChips: [],
            attachments: [],
            fileAttachments: [],
            runtimeMode: "plan",
            attachmentError: null,
            pasteNotice: null
          }).emit(
            OAComposerEvents.ChangedRuntimeMode({ mode: "plan" }),
            OAComposerEvents.ExecutedSlashCommand(slash),
            OAComposerEvents.Submitted({
              prompt: planPrompt,
              attachments,
              ...(fileAttachments.length > 0 ? { fileAttachments } : {}),
              ...(chips.length > 0 ? { chips } : {}),
              ...(overrideAction !== undefined ? { action: overrideAction } : {}),
              model: resolvedModel,
              effort: resolvedEffort,
              runtimeMode: "plan"
            })
          )
        }
        if (slash.command === "model") {
          const catalog = resolveModelsCatalog($.props)
          if (slash.args.length > 0) {
            const q = slash.args.toLowerCase()
            const matched = catalog.find(
              (m) =>
                !isModelOptionDisabled(m) &&
                (m.id.toLowerCase().includes(q) ||
                  m.label.toLowerCase().includes(q) ||
                  (m.runtimeId?.toLowerCase().includes(q) ?? false))
            )
            if (matched) {
              return $.evolve({
                prompt: "",
                promptSyncVersion: $.model.promptSyncVersion + 1,
                selectedModelId: matched.id,
                selectedProviderAccountId: matched.providerAccountId ?? null,
                selectedHarness: matched.harness ?? null,
                selectedRuntimeId: matched.runtimeId ?? null,
                selectedRuntimeKind: matched.runtimeKind ?? null,
                selectedRuntimeLabel: matched.runtimeLabel ?? null,
                modelPickerOpen: false,
                modelSearch: "",
                highlightedModelIndex: 0
              }).emit(
                OAComposerEvents.ChangedModel({
                  model: matched.id,
                  ...(matched.providerAccountId !== undefined
                    ? { providerAccountId: matched.providerAccountId }
                    : {}),
                  ...(matched.harness !== undefined ? { harness: matched.harness } : {}),
                  ...(matched.runtimeId !== undefined ? { runtimeId: matched.runtimeId } : {}),
                  ...(matched.runtimeKind !== undefined
                    ? { runtimeKind: matched.runtimeKind }
                    : {}),
                  ...(matched.runtimeLabel !== undefined
                    ? { runtimeLabel: matched.runtimeLabel }
                    : {})
                }),
                OAComposerEvents.ExecutedSlashCommand({ command: "model", args: matched.id })
              )
            }
          }
          return $.evolve({
            prompt: "",
            promptSyncVersion: $.model.promptSyncVersion + 1,
            modelPickerOpen: true,
            permissionsOpen: false,
            stashOpen: false,
            modelSearch: "",
            highlightedModelIndex: 0
          }).emit(OAComposerEvents.ExecutedSlashCommand(slash))
        }
        return $.evolve({
          prompt: "",
          promptSyncVersion: $.model.promptSyncVersion + 1,
          attachmentError: null,
          pasteNotice: null
        }).emit(OAComposerEvents.ExecutedSlashCommand(slash))
      }

      const running = Boolean($.props.running)
      const effectiveAction: ComposerDispatchMode | undefined = running
        ? (overrideAction ?? $.model.dispatchModeOverride ?? $.props.dispatchMode ?? "queue")
        : undefined
      const isSteer = running && effectiveAction === "steer"
      const canSubmit = isSteer
        ? combinedPrompt.length > 0 || chips.length > 0 || fileAttachments.length > 0
        : combinedPrompt.length > 0 ||
          attachments.length > 0 ||
          fileAttachments.length > 0 ||
          chips.length > 0
      if (
        !canSubmit ||
        $.props.submitting ||
        $.model.processingImages ||
        $.model.processingDocuments
      ) {
        return $
      }

      const catalog = resolveModelsCatalog($.props)
      const delegatedModelChip = chips.find((c) => c.kind === "model" && c.refId)
      const resolvedModel =
        delegatedModelChip?.refId ?? $.props.model ?? $.model.selectedModelId
      const resolvedAccountId =
        $.props.providerAccountId ?? $.model.selectedProviderAccountId ?? undefined
      const resolvedRuntimeId =
        $.props.selectedRuntimeId !== undefined
          ? $.props.selectedRuntimeId
          : $.model.selectedRuntimeId
      const activeOpt = findActiveModelOption(
        catalog,
        resolvedModel,
        resolvedAccountId,
        resolvedRuntimeId
      )
      const effectiveAccountId = resolvedAccountId ?? activeOpt.providerAccountId
      const effectiveHarness = $.model.selectedHarness ?? activeOpt.harness
      const effectiveRuntimeId = resolvedRuntimeId ?? activeOpt.runtimeId ?? undefined
      const effectiveRuntimeKind = $.model.selectedRuntimeKind ?? activeOpt.runtimeKind
      const effectiveRuntimeLabel = $.model.selectedRuntimeLabel ?? activeOpt.runtimeLabel
      const resolvedEffort = normalizeEffort($.props.effort ?? $.model.effort)
      const resolvedMode = $.props.runtimeMode ?? $.model.runtimeMode

      if (!running && $.props.allowMultiModel !== false && $.model.selectedModels.length > 1) {
        const targets = [...$.model.selectedModels]
        return $.evolve({
          prompt: "",
          promptSyncVersion: $.model.promptSyncVersion + 1,
          chips: [],
          contextChips: [],
          attachments: [],
          fileAttachments: [],
          selectedModels: [],
          attachmentError: null,
          pasteNotice: null,
          modelPickerOpen: false,
          permissionsOpen: false,
          handoffMenuOpen: false,
          stashOpen: false,
          historyPosition: null
        }).emit(
          OAComposerEvents.SubmittedMultiModel({
            prompt: combinedPrompt,
            attachments,
            ...(fileAttachments.length > 0 ? { fileAttachments } : {}),
            ...(chips.length > 0 ? { chips } : {}),
            effort: resolvedEffort,
            runtimeMode: resolvedMode,
            targets
          })
        )
      }

      return $.evolve({
        prompt: "",
        promptSyncVersion: $.model.promptSyncVersion + 1,
        chips: [],
        contextChips: [],
        attachments: isSteer ? $.model.attachments : [],
        fileAttachments: [],
        attachmentError: null,
        pasteNotice: null,
        modelPickerOpen: false,
        permissionsOpen: false,
        handoffMenuOpen: false,
        stashOpen: false,
        historyPosition: null
      }).emit(
        OAComposerEvents.Submitted({
          prompt: combinedPrompt,
          attachments: isSteer ? [] : attachments,
          ...(fileAttachments.length > 0 ? { fileAttachments } : {}),
          ...(chips.length > 0 ? { chips } : {}),
          ...(effectiveAction !== undefined ? { action: effectiveAction } : {}),
          model: resolvedModel,
          ...(effectiveAccountId !== undefined ? { providerAccountId: effectiveAccountId } : {}),
          ...(effectiveHarness !== undefined ? { harness: effectiveHarness } : {}),
          ...(effectiveRuntimeId !== undefined && effectiveRuntimeId.length > 0
            ? { runtimeId: effectiveRuntimeId }
            : {}),
          ...(effectiveRuntimeKind !== undefined ? { runtimeKind: effectiveRuntimeKind } : {}),
          ...(effectiveRuntimeLabel !== undefined ? { runtimeLabel: effectiveRuntimeLabel } : {}),
          effort: resolvedEffort,
          runtimeMode: resolvedMode
        })
      )
    },

    RequestedStop: ($) =>
      $.evolve({ modelPickerOpen: false, permissionsOpen: false, stashOpen: false }).emit(
        OAComposerEvents.Stopped()
      ),
    ClickedEnvironments: ($) =>
      $.evolve({ modelPickerOpen: false, permissionsOpen: false, stashOpen: false }).emit(
        OAComposerEvents.RequestedOpenEnvironments()
      ),
    AcceptedPromptSuggestion: ($, { text }) =>
      $.evolve({
        prompt: text,
        promptSyncVersion: $.model.promptSyncVersion + 1,
        suggestionIndex: 0,
        mentionIndex: 0,
        mentionDismissedForPrompt: null,
        dismissedTriggerFrom: null,
        historyPosition: null
      }).emit(
        OAComposerEvents.ChangedDraft({
          prompt: text,
          attachments: [...$.model.attachments]
        })
      ),
    DismissedPromptSuggestion: ($, { key }) =>
      $.evolve({
        dismissedSuggestionsKey: key,
        suggestionIndex: 0
      }),
    CycledPromptSuggestion: ($, { count }) => {
      if (count <= 1) return $.model
      return $.evolve({
        suggestionIndex: ($.model.suggestionIndex + 1) % count
      })
    },
    ClickedIngestUrl: ($, { url }) => {
      if ($.model.ingestingUrl === url) return $.model
      return $.evolve({
        ingestingUrl: url,
        attachmentError: null
      })
        .emit(OAComposerEvents.RequestedIngestUrl({ url }))
        .run(IngestComposerUrl.make({ url }))
    },
    CompletedIngestUrl: ($, { url, chip, error }) => {
      if (chip === null) {
        return $.evolve({
          ingestingUrl: null,
          attachmentError: error ?? $.model.attachmentError
        })
      }
      const deduped = $.model.chips.filter(
        (c) => c.meta?.["url"] !== url && c.refId !== url && c.id !== chip.id
      )
      return $.evolve({
        ingestingUrl: null,
        attachmentError: null,
        chips: [...deduped, chip]
      })
    },
    ClickedDictation: ($) =>
      $.evolve({ modelPickerOpen: false, permissionsOpen: false, stashOpen: false }).emit(
        OAComposerEvents.ToggledDictation()
      ),
    ClickedLiveVoice: ($) =>
      $.evolve({ modelPickerOpen: false, permissionsOpen: false, stashOpen: false }).emit(
        OAComposerEvents.ToggledLiveVoice()
      ),
    ClickedStopVoice: ($) =>
      $.evolve({ modelPickerOpen: false, permissionsOpen: false, stashOpen: false }).emit(
        OAComposerEvents.StoppedVoice()
      )
  },
  view: (h, model) => {
    const props = h.props
    const editorEngine = props.editorEngine ?? "prosemirror"
    const handleKey = props.textareaTestId ?? "oa-composer-textarea"
    const size = props.controlSize ?? "sm"
    const running = Boolean(props.running)
    const submitting = Boolean(props.submitting)
    const dispatchMode: ComposerDispatchMode =
      model.dispatchModeOverride ?? props.dispatchMode ?? "queue"
    const queuedTurns = props.queuedTurns ?? []
    const catalog = resolveModelsCatalog(props)
    const models = catalog
    const resolvedModelId = props.model ?? model.selectedModelId
    const resolvedAccountId = props.providerAccountId ?? model.selectedProviderAccountId
    const resolvedRuntimeId =
      props.selectedRuntimeId !== undefined ? props.selectedRuntimeId : model.selectedRuntimeId
    const activeModelOption = findActiveModelOption(
      catalog,
      resolvedModelId,
      resolvedAccountId,
      resolvedRuntimeId
    )
    const visibleModels = filterModelCatalog(catalog, model.modelSearch)
    const allowMultiModel = props.allowMultiModel !== false && !running && catalog.length > 1
    const multiModels =
      allowMultiModel && model.selectedModels.length > 1 ? model.selectedModels : []
    const isMultiModelMode = multiModels.length > 1
    const modelTriggerLabel = isMultiModelMode
      ? multiModels.length === 2
        ? `${multiModels[0]!.label}, ${multiModels[1]!.label}`
        : `${multiModels[0]!.label}, ${multiModels[1]!.label} +${multiModels.length - 2}`
      : activeModelOption.label
    const desktopHosts = props.desktopHosts ?? []
    const onlineDesktopHosts = desktopHosts.filter((host) => host.online)
    const activeTargetLabel =
      props.executionTarget === "desktop"
        ? (desktopHosts.find((host) => host.id === props.desktopHostId)?.label ?? "Desktop")
        : "Cloud"
    const activeEffort = normalizeEffort(props.effort ?? model.effort)
    const activeEffortMeta =
      EFFORT_LEVELS.find((l) => l.value === activeEffort) ?? EFFORT_LEVELS[0]!

    const hasPrompt = model.prompt.trim().length > 0
    const hasAttachments = model.attachments.length > 0
    const hasContextChips = model.contextChips.length > 0
    const hasFileAttachments = model.fileAttachments.length > 0
    const hasChips = model.chips.length > 0
    const hasDraft =
      hasPrompt || hasAttachments || hasFileAttachments || hasChips || hasContextChips
    const isProcessing = model.processingImages || model.processingDocuments
    const canSend = hasDraft && !submitting && !isProcessing
    const atAttachmentLimit =
      model.attachments.length >= MAX_IMAGE_ATTACHMENTS &&
      model.fileAttachments.length >= MAX_COMPOSER_FILE_ATTACHMENTS
    const resolvedMode = props.runtimeMode ?? model.runtimeMode
    const activeMode = RUNTIME_MODES.find((m) => m.mode === resolvedMode) ?? RUNTIME_MODES[0]!
    const computedRows = Math.min(8, Math.max(1, model.prompt.split("\n").length))
    const voiceState = props.voiceState ?? "off"
    const voiceDuplexActive = Boolean(props.voiceDuplexActive)
    const voiceLevel = Math.min(1, Math.max(0, props.voiceLevel ?? 0))
    const voicePartial = (props.voicePartial ?? "").trim()
    const voiceError = props.voiceError ?? null
    const showVoiceBar = voiceState !== "off" || voiceError !== null
    const isDictating = voiceState === "dictating"
    const voiceBarHeights = [0.45, 0.9, 0.65, 1.0].map((w) => {
      const activeAmp =
        voiceState === "dictating" || voiceState === "listening" || voiceState === "speaking"
          ? Math.max(0.25, voiceLevel)
          : 0.2
      return `${Math.round(3 + activeAmp * w * 10)}px`
    })

    const rawTrigger = detectComposerTrigger(model.prompt)
    const triggerDismissed =
      model.mentionDismissedForPrompt === model.prompt ||
      (rawTrigger !== null &&
        model.dismissedTriggerFrom !== null &&
        rawTrigger.rangeStart === model.dismissedTriggerFrom)
    const activeTrigger = triggerDismissed ? null : rawTrigger
    const popoverItems =
      activeTrigger !== null
        ? buildMentionPopoverItems({
            trigger: activeTrigger,
            files: props.mentionFiles ?? [],
            prs: props.mentionPrs ?? [],
            threads: props.mentionThreads ?? [],
            models
          })
        : []
    const showMentionPopover = activeTrigger !== null && popoverItems.length > 0
    const clampedMentionIdx = showMentionPopover
      ? Math.max(0, Math.min(popoverItems.length - 1, model.mentionIndex))
      : 0

    const isEditingQueued = model.editingQueuedId !== null
    const defaultRunningActionLabel = dispatchMode === "queue" ? "Queue" : "Steer"

    const rawSuggestions = (props.promptSuggestions ?? [])
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
    const suggestionsKey = rawSuggestions.join("\0")
    const showGhostSuggestion =
      model.prompt.length === 0 &&
      rawSuggestions.length > 0 &&
      model.dismissedSuggestionsKey !== suggestionsKey &&
      !isEditingQueued
    const activeSuggestionIndex =
      rawSuggestions.length > 0
        ? ((model.suggestionIndex % rawSuggestions.length) + rawSuggestions.length) %
          rawSuggestions.length
        : 0
    const activeSuggestion = showGhostSuggestion ? rawSuggestions[activeSuggestionIndex]! : null

    const detectedPasteableUrl = detectPasteableWebUrl(model.prompt)
    const isDetectedUrlAlreadyAttached =
      detectedPasteableUrl !== null &&
      model.chips.some(
        (c) =>
          c.meta?.["url"] === detectedPasteableUrl.url || c.refId === detectedPasteableUrl.url
      )
    const showUrlIngestChip =
      detectedPasteableUrl !== null &&
      !isDetectedUrlAlreadyAttached &&
      model.dismissedUrlChip !== detectedPasteableUrl.url
    const isIngestingDetectedUrl =
      detectedPasteableUrl !== null && model.ingestingUrl === detectedPasteableUrl.url

    const placeholder =
      activeSuggestion !== null
        ? ""
        : (props.placeholder ??
          (isEditingQueued
            ? "Edit queued follow-up…"
            : running
              ? dispatchMode === "queue"
                ? "Queue a follow-up (⌘Enter to steer)…"
                : "Steer the active turn (⌘Enter to queue)…"
              : "Message OpenAgents"))

    const handleSharedKeyDown = (ev: {
      readonly key: string
      readonly shift: boolean
      readonly ctrl: boolean
      readonly alt: boolean
      readonly meta: boolean
      readonly composing: boolean
    }) => {
      if (ev.composing) return undefined
      const mod = ev.meta || ev.ctrl

      if (activeSuggestion !== null && !showMentionPopover) {
        if (!mod && !ev.alt && !ev.shift && ev.key === "Tab") {
          return OAComposerMessage.AcceptedPromptSuggestion({ text: activeSuggestion })
        }
        if (
          ev.alt &&
          !mod &&
          rawSuggestions.length > 1 &&
          (ev.key === "]" || ev.key === "\u2018")
        ) {
          return OAComposerMessage.CycledPromptSuggestion({ count: rawSuggestions.length })
        }
      }

      if (mod && ev.shift && ev.key.toLowerCase() === "v") {
        return OAComposerMessage.ArmedInlinePasteBypass()
      }

      if (mod && !ev.alt && !ev.shift && ev.key.toLowerCase() === "s") {
        return OAComposerMessage.TriggeredStashShortcut()
      }

      if (ev.alt && !mod && ev.key === "ArrowUp" && queuedTurns.length > 0) {
        const latestQueued = queuedTurns[queuedTurns.length - 1]
        if (latestQueued) {
          return OAComposerMessage.StartedEditingQueued({ id: latestQueued.id })
        }
      }

      if (showMentionPopover) {
        if (ev.key === "ArrowDown") {
          return OAComposerMessage.MovedMentionHighlight({
            delta: 1,
            count: popoverItems.length
          })
        }
        if (ev.key === "ArrowUp") {
          return OAComposerMessage.MovedMentionHighlight({
            delta: -1,
            count: popoverItems.length
          })
        }
        if ((ev.key === "Enter" && !ev.shift) || ev.key === "Tab") {
          return OAComposerMessage.PickedMentionIndex({ index: clampedMentionIdx })
        }
        if (ev.key === "Escape") {
          return OAComposerMessage.DismissedMentionPopover({
            ...(activeTrigger !== null ? { triggerFrom: activeTrigger.rangeStart } : {})
          })
        }
      }

      if (
        !mod &&
        !ev.alt &&
        !ev.shift &&
        !model.stashOpen &&
        !model.permissionsOpen &&
        !model.modelPickerOpen
      ) {
        if (
          ev.key === "ArrowUp" &&
          (model.prompt.trim().length === 0 || model.historyPosition !== null) &&
          (props.promptHistory?.length ?? 0) > 0
        ) {
          return OAComposerMessage.SteppedHistory({ direction: "backward" })
        }
        if (ev.key === "ArrowDown" && model.historyPosition !== null) {
          return OAComposerMessage.SteppedHistory({ direction: "forward" })
        }
      }

      if (ev.key === "Enter" && !ev.shift) {
        if (isEditingQueued) {
          return OAComposerMessage.RequestedSubmit({
            ...(mod ? { overrideAction: "steer" as const } : {})
          })
        }
        if (running) {
          const opposite: ComposerDispatchMode = dispatchMode === "queue" ? "steer" : "queue"
          return OAComposerMessage.RequestedSubmit({
            overrideAction: mod ? opposite : dispatchMode
          })
        }
        return OAComposerMessage.RequestedSubmit({})
      }

      if (ev.key === "Escape") {
        if (isEditingQueued) return OAComposerMessage.CancelledEditingQueued()
        if (
          model.modelPickerOpen ||
          model.permissionsOpen ||
          model.handoffMenuOpen ||
          model.stashOpen
        ) {
          return OAComposerMessage.ClosedPopovers()
        }
        if (activeSuggestion !== null) {
          return OAComposerMessage.DismissedPromptSuggestion({ key: suggestionsKey })
        }
        if (running) return OAComposerMessage.RequestedStop()
      }
      return undefined
    }

    const handlePortEvent = (ev: ComposerEditorEvent): typeof OAComposerMessage.Type => {
      switch (ev._tag) {
        case "DocChanged":
          return OAComposerMessage.UpdatedPrompt({ value: ev.value })
        case "SubmitRequested":
          return OAComposerMessage.RequestedSubmit({
            ...(ev.overrideAction !== undefined ? { overrideAction: ev.overrideAction } : {})
          })
        case "PasteFiles":
          return OAComposerMessage.ChoseFiles({ files: [...ev.files] })
        case "LargePaste":
          return OAComposerMessage.HandledLargePaste({
            text: ev.text,
            bypassInline: ev.bypassInline
          })
        case "HiddenCharsStripped":
          return OAComposerMessage.NoticedHiddenCharsStripped({ count: ev.count })
        case "DraggingChanged":
          return OAComposerMessage.ChangedDraggingImages({ dragging: ev.dragging })
        case "ArmedInlinePasteBypass":
          return OAComposerMessage.ArmedInlinePasteBypass()
        case "TriggerNav":
          if (ev.direction === "down") {
            return OAComposerMessage.MovedMentionHighlight({
              delta: 1,
              count: popoverItems.length
            })
          }
          if (ev.direction === "up") {
            return OAComposerMessage.MovedMentionHighlight({
              delta: -1,
              count: popoverItems.length
            })
          }
          if (ev.direction === "pick") {
            return OAComposerMessage.PickedMentionIndex({ index: clampedMentionIdx })
          }
          return OAComposerMessage.DismissedMentionPopover({
            ...(activeTrigger !== null ? { triggerFrom: activeTrigger.rangeStart } : {})
          })
        case "TriggerDismissed":
          return OAComposerMessage.DismissedMentionPopover({ triggerFrom: ev.triggerFrom })
        case "GhostAccept":
          return OAComposerMessage.AcceptedPromptSuggestion({ text: ev.text })
        case "GhostCycle":
          return OAComposerMessage.CycledPromptSuggestion({ count: rawSuggestions.length })
        case "GhostDismiss":
          return OAComposerMessage.DismissedPromptSuggestion({ key: suggestionsKey })
        case "HistoryStep":
          return OAComposerMessage.SteppedHistory({ direction: ev.direction })
        case "StashShortcut":
          return OAComposerMessage.TriggeredStashShortcut()
        case "EditLatestQueued": {
          const latest = queuedTurns[queuedTurns.length - 1]
          return latest
            ? OAComposerMessage.StartedEditingQueued({ id: latest.id })
            : OAComposerMessage.Noop()
        }
        case "EscapePressed":
          if (isEditingQueued) return OAComposerMessage.CancelledEditingQueued()
          if (
            model.modelPickerOpen ||
            model.permissionsOpen ||
            model.handoffMenuOpen ||
            model.stashOpen
          ) {
            return OAComposerMessage.ClosedPopovers()
          }
          if (activeSuggestion !== null) {
            return OAComposerMessage.DismissedPromptSuggestion({ key: suggestionsKey })
          }
          if (running) return OAComposerMessage.RequestedStop()
          return OAComposerMessage.Noop()
        case "InlineChipRemoved":
          return OAComposerMessage.RemovedChip({ id: ev.chipId })
      }
    }

    return h.div
      .class("oa-composer-shell")
      .attrs({
        "data-slot": "composer-shell",
        "data-composer-engine": editorEngine,
        "data-text-notch": props.compactNotch ? "true" : undefined,
        "data-testid": props.testId ?? "oa-composer"
      })
      .children(
        queuedTurns.length > 0
          ? QueuedRunsBar(h, {
              key: "queued-runs-bar",
              props: {
                items: [...queuedTurns],
                editingId: model.editingQueuedId,
                running
              },
              onEmit: {
                RequestedSendNow: ({ id }) => OAComposerMessage.ClickedSendQueuedNow({ id }),
                RequestedEdit: ({ id }) => OAComposerMessage.StartedEditingQueued({ id }),
                RequestedCancelEdit: () => OAComposerMessage.CancelledEditingQueued(),
                RequestedRemove: ({ id }) => OAComposerMessage.ClickedRemoveQueued({ id })
              }
            })
          : null,

        h.div
          .key("composer-host")
          .class("oa-composer-host")
          .attrs({
            "data-slot": "composer-host",
            "data-dragging": model.draggingImages ? "true" : undefined
          })
          .onMount(
            AttachComposerPasteDrop().pipe(
              Mount.map((ev) =>
                ev._tag === "Files"
                  ? OAComposerMessage.ChoseFiles({ files: [...ev.files] })
                  : ev._tag === "LargePaste"
                    ? OAComposerMessage.HandledLargePaste({
                        text: ev.text,
                        bypassInline: ev.bypassInline
                      })
                    : ev._tag === "HiddenCharsStripped"
                      ? OAComposerMessage.NoticedHiddenCharsStripped({ count: ev.count })
                      : OAComposerMessage.ChangedDraggingImages({ dragging: ev.dragging })
              )
            )
          )
          .children(
            showMentionPopover && activeTrigger !== null
              ? renderMentionPopover(h, {
                  handleKey,
                  activeTrigger,
                  items: popoverItems,
                  highlightedIndex: clampedMentionIdx,
                  onPick: (index) => OAComposerMessage.PickedMentionIndex({ index })
                })
              : null,

            h.div
              .key("composer-main")
              .class("oa-composer-main")
              .attrs({ "data-chat-composer-main-surface": "true" })
              .children(
                h.div.key("composer-surface").class("oa-composer-surface").children(
                  ...renderAttachmentsTray(h, {
                    isEditingQueued,
                    showVoiceBar,
                    voiceState,
                    voiceDuplexActive,
                    voiceError,
                    voicePartial,
                    voiceBarHeights,
                    chips: model.chips,
                    fileAttachments: model.fileAttachments,
                    processingDocuments: model.processingDocuments,
                    pasteNotice: model.pasteNotice,
                    contextChips: model.contextChips,
                    attachments: model.attachments,
                    processingImages: model.processingImages,
                    attachmentError: model.attachmentError,
                    isMultiModelMode,
                    multiModels,
                    showUrlIngestChip,
                    detectedPasteableUrl,
                    isIngestingDetectedUrl,
                    onCancelEditQueued: () => OAComposerMessage.CancelledEditingQueued(),
                    onSaveEditQueued: () => OAComposerMessage.RequestedSubmit({}),
                    onStopVoice: () => OAComposerMessage.ClickedStopVoice(),
                    onRemoveChip: (id) => OAComposerMessage.RemovedChip({ id }),
                    onRemoveFileAttachment: (id) =>
                      OAComposerMessage.RemovedFileAttachment({ id }),
                    onDismissPasteNotice: () => OAComposerMessage.DismissedPasteNotice(),
                    onRemoveContextChip: (id) => OAComposerMessage.RemovedContextChip({ id }),
                    onRemoveAttachment: (id) => OAComposerMessage.RemovedAttachment({ id }),
                    onDismissAttachmentError: () =>
                      OAComposerMessage.DismissedAttachmentError(),
                    onRemoveMultiModel: (key) => OAComposerMessage.RemovedMultiModel({ key }),
                    onClearMultiModels: () => OAComposerMessage.ClearedMultiModels(),
                    onIngestUrl: (url) => OAComposerMessage.ClickedIngestUrl({ url })
                  }),

                  // Prompt editor (ProseMirror Mount on Desktop/Web; <textarea> adapter for Mobile/Bare)
                  h.div
                    .key("composer-editor-wrap")
                    .class("oa-composer-editor-wrap")
                    .attrs({
                      "data-text-notch": props.compactNotch ? "true" : undefined
                    })
                    .children(
                      activeSuggestion !== null
                        ? h.div
                            .key("composer-ghost-overlay")
                            .class("oa-composer-ghost-overlay text-tertiary")
                            .attrs({
                              "aria-hidden": "true",
                              "data-prompt-suggestion-ghost": "true",
                              "data-testid": "oa-prompt-suggestion-ghost",
                              "data-suggestion-index": String(activeSuggestionIndex),
                              "data-suggestion-count": String(rawSuggestions.length)
                            })
                            .children(activeSuggestion)
                        : null,
                      editorEngine === "textarea"
                        ? renderTextareaEditor(h, {
                            prompt: model.prompt,
                            computedRows,
                            placeholder,
                            ariaLabel: props.ariaLabel ?? "Prompt input",
                            testId: handleKey,
                            autoFocus: Boolean(props.autoFocus),
                            readOnly: submitting,
                            onInput: (value) => OAComposerMessage.UpdatedPrompt({ value }),
                            onKeyDown: handleSharedKeyDown,
                            onPortEvent: handlePortEvent
                          })
                        : renderProseMirrorEditor(h, {
                            prompt: model.prompt,
                            promptSyncVersion: model.promptSyncVersion,
                            placeholder,
                            ariaLabel: props.ariaLabel ?? "Prompt input",
                            testId: handleKey,
                            autoFocus: Boolean(props.autoFocus),
                            readOnly: submitting,
                            running,
                            dispatchMode,
                            isEditingQueued,
                            mentionPopoverOpen: showMentionPopover,
                            hasPromptHistory: (props.promptHistory?.length ?? 0) > 0,
                            historyActive: model.historyPosition !== null,
                            activeGhostSuggestion: activeSuggestion,
                            ghostSuggestionCount: rawSuggestions.length,
                            isDictating,
                            voicePartial,
                            onFallbackInput: (value) =>
                              OAComposerMessage.UpdatedPrompt({ value }),
                            onFallbackKeyDown: handleSharedKeyDown,
                            onPortEvent: handlePortEvent
                          })
                    ),

                  renderComposerFooter(h, {
                    size,
                    submitting,
                    isProcessing,
                    atAttachmentLimit,
                    running,
                    hasDraft,
                    canSend,
                    isEditingQueued,
                    dispatchMode,
                    defaultRunningActionLabel,
                    activeModelOption,
                    activeEffort,
                    activeEffortMeta,
                    resolvedMode,
                    modelTriggerLabel,
                    isMultiModelMode,
                    allowMultiModel,
                    selectedModels: model.selectedModels,
                    visibleModels,
                    modelPickerOpen: model.modelPickerOpen,
                    modelSearch: model.modelSearch,
                    highlightedModelIndex: model.highlightedModelIndex,
                    stashOpen: model.stashOpen,
                    stashEntries: model.stashEntries,
                    voiceState,
                    voiceDuplexActive,
                    sendAriaLabel: props.sendAriaLabel,
                    stopAriaLabel: props.stopAriaLabel,
                    sendTestId: props.sendTestId,
                    stopTestId: props.stopTestId,
                    onChoseFiles: (files) => OAComposerMessage.ChoseFiles({ files: [...files] }),
                    onToggleModelPicker: () => OAComposerMessage.ToggledModelPicker(),
                    onModelSearch: (value) => OAComposerMessage.UpdatedModelSearch({ value }),
                    onMoveModelHighlight: (delta, count) =>
                      OAComposerMessage.MovedModelHighlight({ delta, count }),
                    onSelectModel: (opt) =>
                      OAComposerMessage.SelectedModel({
                        id: opt.id,
                        ...(opt.providerAccountId !== undefined
                          ? { providerAccountId: opt.providerAccountId }
                          : {}),
                        ...(opt.harness !== undefined ? { harness: opt.harness } : {}),
                        ...(opt.runtimeId !== undefined ? { runtimeId: opt.runtimeId } : {}),
                        ...(opt.runtimeKind !== undefined ? { runtimeKind: opt.runtimeKind } : {}),
                        ...(opt.runtimeLabel !== undefined
                          ? { runtimeLabel: opt.runtimeLabel }
                          : {})
                      }),
                    onToggleMultiModel: (opt) =>
                      OAComposerMessage.ToggledMultiModel({ target: optionToModelTarget(opt) }),
                    onClearMultiModels: () => OAComposerMessage.ClearedMultiModels(),
                    onSelectEffort: (effort) => OAComposerMessage.SelectedEffort({ effort }),
                    onSelectRuntimeMode: (mode) =>
                      OAComposerMessage.SelectedRuntimeMode({ mode }),
                    onClosePopovers: () => OAComposerMessage.ClosedPopovers(),
                    onToggleStashMenu: () => OAComposerMessage.ToggledStashMenu(),
                    onRestoreStash: (id) => OAComposerMessage.RestoredStashEntry({ id }),
                    onDeleteStash: (id) => OAComposerMessage.DeletedStashEntry({ id }),
                    onClickDictation: () => OAComposerMessage.ClickedDictation(),
                    onClickLiveVoice: () => OAComposerMessage.ClickedLiveVoice(),
                    onSubmit: (overrideAction) =>
                      OAComposerMessage.RequestedSubmit({
                        ...(overrideAction !== undefined ? { overrideAction } : {})
                      }),
                    onStop: () => OAComposerMessage.RequestedStop()
                  })
                )
              )
          ),

        renderComposerSubbar(h, {
          environmentLabel: props.environmentLabel,
          branchLabel: props.branchLabel,
          envTestId: props.envTestId,
          allowTargetHandoff: Boolean(props.allowTargetHandoff),
          executionTarget: props.executionTarget,
          desktopHostId: props.desktopHostId,
          activeTargetLabel,
          onlineDesktopHosts,
          handoffMenuOpen: model.handoffMenuOpen,
          permissionsOpen: model.permissionsOpen,
          resolvedMode,
          activeMode,
          previewMode: model.previewMode,
          dispatchMode,
          onClickEnvironments: () => OAComposerMessage.ClickedEnvironments(),
          onToggleHandoffMenu: () => OAComposerMessage.ToggledHandoffMenu(),
          onPickHandoffTarget: (target, desktopHostId) =>
            OAComposerMessage.PickedHandoffTarget({
              target,
              ...(desktopHostId !== undefined ? { desktopHostId } : {})
            }),
          onTogglePermissions: () => OAComposerMessage.ToggledPermissions(),
          onSelectRuntimeMode: (mode) => OAComposerMessage.SelectedRuntimeMode({ mode }),
          onHoverRuntimeMode: (mode) => OAComposerMessage.HoveredRuntimeMode({ mode }),
          onSelectDispatchMode: (mode) => OAComposerMessage.SelectedDispatchMode({ mode })
        })
      )
  }
})
