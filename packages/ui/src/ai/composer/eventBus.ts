import type { PreviewContextChipSchema } from "@openagentsinc/shared/preview-schema.ts"
import type { TerminalContextChip } from "@openagentsinc/shared/pty-protocol.ts"
import type { ImageAttachment } from "@openagentsinc/shared/wire.ts"
import type { DiffReviewCommentChip } from "@openagentsinc/shared/workspace.ts"

export type ComposerContextChipInput = TerminalContextChip | DiffReviewCommentChip

export interface ComposerEventBusHandlers {
  readonly onPrefill: (text: string, append: boolean) => void
  readonly onContextChip: (chip: ComposerContextChipInput) => void
  readonly onPreviewChip: (chip: PreviewContextChipSchema) => void
  readonly onDraft: (
    draftKey: string,
    prompt: string,
    attachments: ReadonlyArray<ImageAttachment>
  ) => void
}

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

export const subscribeComposerEventBus = (handlers: ComposerEventBusHandlers): (() => void) => {
  activeComposerPrefillListeners.add(handlers.onPrefill)
  activeComposerContextChipListeners.add(handlers.onContextChip)
  activeComposerPreviewChipListeners.add(handlers.onPreviewChip)
  activeComposerDraftListeners.add(handlers.onDraft)
  if (pendingComposerPrefill !== null) {
    const queued = pendingComposerPrefill
    pendingComposerPrefill = null
    handlers.onPrefill(queued.text, queued.append)
  }
  return () => {
    activeComposerPrefillListeners.delete(handlers.onPrefill)
    activeComposerContextChipListeners.delete(handlers.onContextChip)
    activeComposerPreviewChipListeners.delete(handlers.onPreviewChip)
    activeComposerDraftListeners.delete(handlers.onDraft)
  }
}
