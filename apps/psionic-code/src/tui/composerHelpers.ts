/**
 * Layer 7 — Composer ergonomics helpers facade.
 *
 * Decomposed into topical modules under `./composer/`:
 * - `pillsAndPasteRegistry.ts` — atomic pill spans (`[Pasted text #N]` / `[Image #N]`) & `PasteRegistry`
 * - `imageAndDragPaste.ts` — clipboard image detection/downsampling, `ImageAttachmentRegistry`, drag-and-drop, `handleComposerPaste`
 * - `editorStashUndoAndHistory.ts` — `$EDITOR` handoff, `ComposerKillRing`, `PromptStash`, `ComposerUndoStack`, `ReverseHistorySearch`
 */
export {
  PASTE_LARGE_PROMOTION_CHAR_THRESHOLD,
  runTwelveLayerPasteSanitizer,
  sanitizePasteAntiForgery,
  wrapNonceFencedPaste,
  findComposerPillSpans,
  computeNextAttachmentIdFromTexts,
  formatComposerAttachmentBadge,
  snapOffsetOutOfPill,
  findPillAtOffset,
  snapCursorOutsidePill,
  snapCursorOutOfPills,
  deletePillBackward,
  deletePillForward,
  PASTE_COLLAPSE_CHAR_THRESHOLD,
  PASTE_COLLAPSE_LINE_THRESHOLD,
  normalizePastedText,
  resolvePasteCacheDir,
  computePasteHash,
  writePasteCache,
  readPasteCache,
  TRUNCATED_INPUT_CHAR_THRESHOLD,
  TRUNCATED_INPUT_PREVIEW_CHARS,
  formatTruncatedTextToken,
  countPasteLines,
  shouldCollapsePaste,
  MAX_DISPLAY_PASTE_LINES,
  MAX_DISPLAY_PASTE_CHARS,
  PasteRegistry,
  type ComposerPillKind,
  type ComposerPillSpan,
  type StoredPasteEntry,
  type PasteExpandOptions,
  type PasteCacheRef,
  type RegisterPasteResult
} from "./composer/pillsAndPasteRegistry.ts"

export {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_DIMENSION,
  resolveImageCacheRootDir,
  resolveImageCacheDir,
  persistImageToSessionCache,
  cleanupOldImageCaches,
  detectImageMediaType,
  getImageDimensions,
  downsampleImageIfNeeded,
  readSystemClipboardImage,
  ImageAttachmentRegistry,
  isImageFilePath,
  unescapeDraggedPath,
  splitDraggedPathTokens,
  extractDraggedFilePaths,
  handleComposerPaste,
  type ImageDimensions,
  type RawClipboardImage,
  type ClipboardImageReader,
  type ImageResizer,
  type ComposerImageAttachment,
  type PasteImageResult,
  type DraggedFileEntry,
  type HandleComposerPasteResult
} from "./composer/imageAndDragPaste.ts"

export {
  normalizeExternalEditorCommand,
  resolveExternalEditorCommand,
  openInExternalEditor,
  MAX_KILL_RING_SLOTS,
  ComposerKillRing,
  PromptStash,
  DEFAULT_UNDO_DEBOUNCE_MS,
  ComposerUndoStack,
  ReverseHistorySearch,
  type ExternalEditorRunner,
  type ExternalEditorResult,
  type KillRingEditResult,
  type StashedDraftSnapshot,
  type PromptStashToggleResult,
  type ComposerSnapshot,
  type ComposerUndoStackOptions,
  type RecordUndoOptions,
  type ReverseHistorySearchState
} from "./composer/editorStashUndoAndHistory.ts"
