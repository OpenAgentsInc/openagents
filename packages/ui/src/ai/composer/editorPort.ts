import type { ComposerDispatchMode } from "@openagentsinc/shared/composer.ts"
import type { OAEditorEngine } from "./types.ts"

/**
 * Engine-agnostic ComposerEditorPort seam.
 *
 * Both the Direct Headless ProseMirror Mount (Desktop / Web) and the lightweight
 * <textarea> Mount (Mobile / Bare / Fallback) satisfy this contract so OAComposer
 * orchestrates submit, queue/steer, mentions, ghost suggestions, attachments,
 * stash, and history without coupling to any concrete editor implementation.
 */

export type InlineChipNodeKind = "mentionChip" | "skillChip" | "toolChip" | "contextChip"

export interface ComposerInlineChipSpec {
  readonly nodeKind: InlineChipNodeKind
  readonly id: string
  readonly label: string
  readonly refId?: string | undefined
  readonly detail?: string | undefined
  readonly chipKind?: string | undefined
  readonly argumentHint?: string | undefined
  readonly connectorName?: string | undefined
  readonly renderedText?: string | undefined
}

export interface ComposerDraftSnapshot {
  readonly prompt: string
  readonly inlineChips: ReadonlyArray<ComposerInlineChipSpec>
  readonly docJson?: unknown
}

export interface ComposerAnchorRect {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
  readonly width: number
  readonly height: number
}

export interface ComposerEditorHandle {
  readonly engine: OAEditorEngine
  readonly focus: () => void
  readonly blur: () => void
  readonly hasFocus: () => boolean
  readonly setEditable: (editable: boolean) => void
  readonly setPlaceholder: (text: string) => void
  readonly getSerializedPrompt: () => string
  readonly getDraftSnapshot: () => ComposerDraftSnapshot
  readonly restoreDraftSnapshot: (snapshot: ComposerDraftSnapshot) => void
  readonly setPromptText: (text: string) => void
  readonly clear: () => void
  readonly insertChip: (chip: ComposerInlineChipSpec, replaceRange?: { readonly from: number; readonly to: number }) => boolean
  readonly replaceRange: (from: number, to: number, textOrChip: string | ComposerInlineChipSpec) => boolean
  readonly setGhostSuggestion: (text: string | null) => void
  readonly setDictationPartial: (text: string | null) => void
  readonly getTriggerAnchorRect: () => ComposerAnchorRect | null
}

export type ComposerEditorEvent =
  | { readonly _tag: "DocChanged"; readonly value: string; readonly isEmpty: boolean }
  | { readonly _tag: "SubmitRequested"; readonly overrideAction?: ComposerDispatchMode | undefined }
  | { readonly _tag: "PasteFiles"; readonly files: ReadonlyArray<File> }
  | { readonly _tag: "LargePaste"; readonly text: string; readonly bypassInline: boolean }
  | { readonly _tag: "HiddenCharsStripped"; readonly count: number }
  | { readonly _tag: "DraggingChanged"; readonly dragging: boolean }
  | { readonly _tag: "ArmedInlinePasteBypass" }
  | { readonly _tag: "TriggerNav"; readonly direction: "up" | "down" | "pick" | "dismiss" }
  | { readonly _tag: "TriggerDismissed"; readonly triggerFrom: number }
  | { readonly _tag: "GhostAccept"; readonly text: string }
  | { readonly _tag: "GhostCycle" }
  | { readonly _tag: "GhostDismiss" }
  | { readonly _tag: "HistoryStep"; readonly direction: "backward" | "forward" }
  | { readonly _tag: "StashShortcut" }
  | { readonly _tag: "EditLatestQueued" }
  | { readonly _tag: "EscapePressed" }
  | { readonly _tag: "InlineChipRemoved"; readonly chipId: string }

/**
 * Lightweight handle registry keyed by editor instance key (`textareaTestId` or composer key),
 * allowing imperative operations (e.g., picking a mention/skill chip from the popover UI,
 * restoring snapshots, or inspecting editor state in BrowserHost tests) without globals
 * leaking across unmounted instances.
 */
const activeHandles = new Map<string, ComposerEditorHandle>()

export const registerComposerHandle = (
  key: string,
  handle: ComposerEditorHandle
): (() => void) => {
  activeHandles.set(key, handle)
  return () => {
    if (activeHandles.get(key) === handle) {
      activeHandles.delete(key)
    }
  }
}

export const getComposerHandle = (key: string): ComposerEditorHandle | null =>
  activeHandles.get(key) ?? null
