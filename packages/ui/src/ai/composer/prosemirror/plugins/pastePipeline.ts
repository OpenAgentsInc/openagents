import { closeHistory } from "prosemirror-history"
import { DOMParser as PMDOMParser, Fragment, Node as PMNode, Slice } from "prosemirror-model"
import { Plugin, PluginKey } from "prosemirror-state"
import type { EditorView } from "prosemirror-view"
import { shouldAutoAttachPastedText } from "@openagentsinc/shared/composer.ts"
import {
  PASTE_LINK_MAX_BYTES,
  URL_MATCH_RE,
  cleanSlackDraftHtml,
  extractSupportedFilesFromDataTransfer,
  isBashModePrompt,
  isCopiedTranscriptHtml,
  isSlackDraftHtml,
  isTabularPaste,
  parseVsCodeEditorData,
  shouldWrapSingleLineCodeInSentence,
  stripHiddenCharacters
} from "../../pasteSanitizer.ts"
import { composerSchema, isInlineChipNode } from "../schema.ts"

/**
 * 12-Layer Smart Paste & Anti-Forgery Security Pipeline for OAComposer:
 *
 *  1. `forgedLeaf` (priority 1000): detects any atomic inline leaf carrying smuggled
 *     children in initial JSON or any transaction and degrades it to plain text.
 *  2. `hiddenCharactersPaste` (priority 1000): normalizes exotic line separators and
 *     recursively strips invisible/bidi/tag-block spoof characters (depth cap 200),
 *     reporting `removedCount` for a user-visible notice.
 *  3. File/Image drop & paste + `32 KiB` oversized paste hold (with `Mod+Shift+V` inline
 *     bypass and `!` bash-mode exemption).
 *  4. `copiedMessagePaste`: strips OpenAgents transcript HTML chrome to clean text.
 *  5. `pasteSlackDraft`: sanitizes Slack rich clipboard HTML with re-entrancy guard.
 *  6. `pasteCodeIntoSentence` + `pasteCodeAsPlainText` (`vscode-editor-data` MIME).
 *  7. `pasteTableAsPlainText`: clean `pre-wrap` text for HTML tables / tabular text.
 *  8. `pastedTextLinks`: auto-linkifies pasted URLs (`8192`-byte guard, `data-pasted`).
 *  9. `leaveCodeBlockAfterPaste` & `leaveCodeAfterPaste`: exits code mark after paste.
 * 10. `pastedContent` mark (`inclusive: false`) with anti-forgery `parseDOM: []`.
 */

const MAX_SLICE_WALK_DEPTH = 200

export const forgedLeafPluginKey = new PluginKey("oa/forgedLeaf")

const findForgedLeaves = (doc: PMNode): ReadonlyArray<{ readonly from: number; readonly to: number; readonly text: string }> => {
  const forged: Array<{ readonly from: number; readonly to: number; readonly text: string }> = []
  doc.descendants((node, pos) => {
    if (isInlineChipNode(node) && node.childCount > 0) {
      forged.push({
        from: pos,
        to: pos + node.nodeSize,
        text: node.textContent
      })
      return false
    }
    return true
  })
  return forged
}

/**
 * Priority-1000 security invariant: neutralizes any leaf node containing smuggled children
 * in initial state or any transaction (`addToHistory: false`).
 */
export const createForgedLeafPlugin = (): Plugin =>
  new Plugin({
    key: forgedLeafPluginKey,
    appendTransaction: (transactions, _oldState, newState) => {
      if (!transactions.some((tr) => tr.docChanged)) return null
      const forged = findForgedLeaves(newState.doc)
      if (forged.length === 0) return null
      let tr = newState.tr
      // Apply in reverse document order so offsets stay exact
      for (let i = forged.length - 1; i >= 0; i -= 1) {
        const item = forged[i]!
        if (item.text.length > 0) {
          tr = tr.replaceWith(item.from, item.to, composerSchema.text(item.text))
        } else {
          tr = tr.delete(item.from, item.to)
        }
      }
      return tr.setMeta("addToHistory", false)
    }
  })

/**
 * Sanitizes an untrusted ProseMirror JSON object before `Node.fromJSON` so smuggled
 * `content` inside atomic leaf nodes degrades cleanly to plain text nodes.
 */
export const sanitizeDocJsonForgedLeaves = (raw: unknown, depth = 0): unknown => {
  if (depth > MAX_SLICE_WALK_DEPTH || typeof raw !== "object" || raw === null) return raw
  if (Array.isArray(raw)) {
    return raw.map((item) => sanitizeDocJsonForgedLeaves(item, depth + 1))
  }
  const rec = raw as Record<string, unknown>
  const type = typeof rec["type"] === "string" ? rec["type"] : ""
  const content = rec["content"]
  if (
    (type === "mentionChip" ||
      type === "skillChip" ||
      type === "toolChip" ||
      type === "contextChip") &&
    Array.isArray(content) &&
    content.length > 0
  ) {
    const collectText = (items: ReadonlyArray<unknown>): string =>
      items
        .map((child) => {
          if (typeof child !== "object" || child === null) return ""
          const c = child as Record<string, unknown>
          if (typeof c["text"] === "string") return c["text"]
          if (Array.isArray(c["content"])) return collectText(c["content"])
          return ""
        })
        .join("")
    const fallbackText =
      collectText(content) ||
      (typeof (rec["attrs"] as Record<string, unknown> | undefined)?.["label"] === "string"
        ? String((rec["attrs"] as Record<string, unknown>)["label"])
        : "")
    return fallbackText.length > 0 ? { type: "text", text: fallbackText } : { type: "text", text: " " }
  }
  if (Array.isArray(content)) {
    return {
      ...rec,
      content: content.map((item) => sanitizeDocJsonForgedLeaves(item, depth + 1))
    }
  }
  return rec
}

const sanitizeFragmentHiddenChars = (
  fragment: Fragment,
  depth: number,
  counter: { removed: number }
): Fragment => {
  if (depth > MAX_SLICE_WALK_DEPTH) return fragment
  const out: Array<PMNode> = []
  let changed = false
  fragment.forEach((child) => {
    if (child.isText && child.text) {
      const res = stripHiddenCharacters(child.text)
      if (res.removedCount > 0 || res.normalizedSeparators) {
        changed = true
        counter.removed += res.removedCount
        if (res.text.length > 0) {
          // Also strip any forged pastedContent marks from external slices
          const cleanMarks = child.marks.filter((m) => m.type.name !== "pastedContent")
          out.push(composerSchema.text(res.text, cleanMarks))
        }
        return
      }
      if (child.marks.some((m) => m.type.name === "pastedContent")) {
        changed = true
        out.push(
          composerSchema.text(
            child.text,
            child.marks.filter((m) => m.type.name !== "pastedContent")
          )
        )
        return
      }
      out.push(child)
      return
    }
    if (child.content.size > 0) {
      const nextContent = sanitizeFragmentHiddenChars(child.content, depth + 1, counter)
      if (nextContent !== child.content) {
        changed = true
        out.push(child.copy(nextContent))
        return
      }
    }
    out.push(child)
  })
  return changed ? Fragment.fromArray(out) : fragment
}

const linkifyPastedTextNode = (text: string): ReadonlyArray<PMNode> => {
  if (text.length === 0 || text.length > PASTE_LINK_MAX_BYTES) {
    return text.length > 0 ? [composerSchema.text(text)] : []
  }
  URL_MATCH_RE.lastIndex = 0
  const nodes: Array<PMNode> = []
  let lastIdx = 0
  let match: RegExpExecArray | null
  const linkMark = composerSchema.marks["link"]!
  const pastedMark = composerSchema.marks["pastedContent"]!

  while ((match = URL_MATCH_RE.exec(text)) !== null) {
    const start = match.index
    let rawUrl = match[0]!
    // Trim trailing sentence punctuation
    while (/[.,;:!?]$/.test(rawUrl)) {
      rawUrl = rawUrl.slice(0, -1)
    }
    if (start > lastIdx) {
      nodes.push(composerSchema.text(text.slice(lastIdx, start), [pastedMark.create()]))
    }
    nodes.push(
      composerSchema.text(rawUrl, [
        linkMark.create({ href: rawUrl, pasted: true }),
        pastedMark.create()
      ])
    )
    lastIdx = start + rawUrl.length
  }
  if (lastIdx === 0) {
    return [composerSchema.text(text, [pastedMark.create()])]
  }
  if (lastIdx < text.length) {
    nodes.push(composerSchema.text(text.slice(lastIdx), [pastedMark.create()]))
  }
  return nodes
}

export interface SmartPastePluginCallbacks {
  readonly isReadOnly: () => boolean
  readonly isInlinePasteBypassArmed: () => boolean
  readonly consumeInlinePasteBypass: () => boolean
  readonly onPasteFiles: (files: ReadonlyArray<File>) => void
  readonly onLargePaste: (text: string, bypassInline: boolean) => void
  readonly onHiddenCharsStripped: (count: number) => void
}

export const smartPastePluginKey = new PluginKey("oa/smartPastePipeline")

export const createSmartPastePlugin = (callbacks: SmartPastePluginCallbacks): Plugin => {
  let handlingSlackReentry = false
  let lastClipboardEvent: ClipboardEvent | null = null
  let lastClipboardSnapshot: {
    readonly files: ReadonlyArray<File>
    readonly plain: string
    readonly html: string
    readonly vsCodeRaw: string
  } | null = null

  const readClipboardOnce = (ev: ClipboardEvent) => {
    if (lastClipboardEvent === ev && lastClipboardSnapshot) {
      return lastClipboardSnapshot
    }
    const dt = ev.clipboardData
    lastClipboardEvent = ev
    lastClipboardSnapshot = {
      files: extractSupportedFilesFromDataTransfer(dt),
      plain: dt?.getData("text/plain") ?? "",
      html: dt?.getData("text/html") ?? "",
      vsCodeRaw: dt?.getData("vscode-editor-data") ?? ""
    }
    return lastClipboardSnapshot
  }

  const dispatchPlainPaste = (view: EditorView, text: string, wrapInlineCode: boolean) => {
    const { state } = view
    const { from, to, $from } = state.selection
    const codeMark = composerSchema.marks["code"]!
    const pastedMark = composerSchema.marks["pastedContent"]!

    if (wrapInlineCode) {
      const node = composerSchema.text(text, [codeMark.create({ pastedContent: true })])
      // Layer 9: `leaveCodeAfterPaste` — remove code from storedMarks after inserting inline code
      let tr = state.tr.replaceRangeWith(from, to, node)
      tr = tr.removeStoredMark(codeMark).removeStoredMark(pastedMark)
      view.dispatch(closeHistory(tr).scrollIntoView())
      return
    }

    const insideCode =
      $from.parent.type.name === "codeBlock" || codeMark.isInSet(state.storedMarks ?? $from.marks())
    if (insideCode) {
      const tr = state.tr.insertText(text, from, to)
      view.dispatch(closeHistory(tr).scrollIntoView())
      return
    }

    const lines = text.replace(/\r\n?/g, "\n").split("\n")
    if (lines.length === 1) {
      const nodes = linkifyPastedTextNode(lines[0]!)
      let tr = state.tr.replaceWith(from, to, nodes)
      tr = tr.removeStoredMark(pastedMark).removeStoredMark(composerSchema.marks["link"]!)
      view.dispatch(closeHistory(tr).scrollIntoView())
      return
    }

    const paragraphType = composerSchema.nodes["paragraph"]!
    const blocks = lines.map((line) =>
      line.length > 0
        ? paragraphType.create(null, linkifyPastedTextNode(line))
        : paragraphType.create()
    )
    const slice = new Slice(Fragment.fromArray(blocks), 1, 1)
    let tr = state.tr.replaceRange(from, to, slice)
    tr = tr.removeStoredMark(pastedMark).removeStoredMark(composerSchema.marks["link"]!)
    view.dispatch(closeHistory(tr).scrollIntoView())
  }

  return new Plugin({
    key: smartPastePluginKey,
    props: {
      transformPastedText: (text) => {
        const res = stripHiddenCharacters(text)
        if (res.removedCount > 0) {
          callbacks.onHiddenCharsStripped(res.removedCount)
        }
        return res.text
      },
      transformPasted: (slice) => {
        const counter = { removed: 0 }
        const sanitized = sanitizeFragmentHiddenChars(slice.content, 0, counter)
        if (counter.removed > 0) {
          callbacks.onHiddenCharsStripped(counter.removed)
        }
        return new Slice(sanitized, slice.openStart, slice.openEnd)
      },
      handleDOMEvents: {
        paste: (view, event) => {
          const ev = event as ClipboardEvent
          if (callbacks.isReadOnly()) {
            ev.preventDefault()
            return true
          }
          if (handlingSlackReentry) return false

          const snap = readClipboardOnce(ev)

          // Layer 3a: File/image attachments take highest precedence
          if (snap.files.length > 0) {
            ev.preventDefault()
            ev.stopPropagation()
            callbacks.onPasteFiles(snap.files)
            return true
          }

          const rawPlain = snap.plain
          const html = snap.html
          if (rawPlain.length === 0 && html.length === 0) return false

          // Layer 2: Strip invisible/bidi spoof characters & normalize exotic line breaks
          const sanitized = stripHiddenCharacters(rawPlain)
          if (sanitized.removedCount > 0) {
            callbacks.onHiddenCharsStripped(sanitized.removedCount)
          }
          const cleanPlain = sanitized.text

          // Layer 3b: Oversized paste hold (>= 32 KiB) outside `!` bash mode
          const docText = view.state.doc.textContent
          const bypassInline = callbacks.consumeInlinePasteBypass()
          if (
            cleanPlain.length > 0 &&
            !isBashModePrompt(docText) &&
            shouldAutoAttachPastedText(cleanPlain, false)
          ) {
            ev.preventDefault()
            ev.stopPropagation()
            callbacks.onLargePaste(cleanPlain, bypassInline)
            return true
          }

          // Layer 4: Copied OpenAgents transcript HTML -> clean plain text
          if (html.length > 0 && isCopiedTranscriptHtml(html) && cleanPlain.length > 0) {
            ev.preventDefault()
            ev.stopPropagation()
            dispatchPlainPaste(view, cleanPlain, false)
            return true
          }

          // Layer 5: Slack draft HTML sanitization with re-entrancy guard
          if (html.length > 0 && isSlackDraftHtml(html) && typeof document !== "undefined") {
            ev.preventDefault()
            ev.stopPropagation()
            handlingSlackReentry = true
            try {
              const container = document.createElement("div")
              container.innerHTML = cleanSlackDraftHtml(html)
              const parsed = PMDOMParser.fromSchema(composerSchema).parseSlice(container, {
                preserveWhitespace: true
              })
              const counter = { removed: 0 }
              const cleanFrag = sanitizeFragmentHiddenChars(parsed.content, 0, counter)
              if (counter.removed > 0) callbacks.onHiddenCharsStripped(counter.removed)
              const tr = view.state.tr.replaceSelection(
                new Slice(cleanFrag, parsed.openStart, parsed.openEnd)
              )
              view.dispatch(closeHistory(tr).scrollIntoView())
            } finally {
              handlingSlackReentry = false
            }
            return true
          }

          // Layer 6: VS Code / Cursor / JetBrains `vscode-editor-data` smart paste
          const vsCodeMeta = parseVsCodeEditorData(snap.vsCodeRaw)
          if (vsCodeMeta !== null && cleanPlain.length > 0) {
            ev.preventDefault()
            ev.stopPropagation()
            const { $from, $to } = view.state.selection
            const parent = $from.parent
            const textBeforeCursor = parent.textBetween(0, $from.parentOffset, "\0", "\0")
            const textAfterCursor = parent.textBetween($to.parentOffset, parent.content.size, "\0", "\0")
            const isReplacingEntireParagraph =
              textBeforeCursor.trim().length === 0 && textAfterCursor.trim().length === 0
            const codeMark = composerSchema.marks["code"]!
            const isInsideCode =
              parent.type.name === "codeBlock" ||
              Boolean(codeMark.isInSet(view.state.storedMarks ?? $from.marks()))

            const wrapInline = shouldWrapSingleLineCodeInSentence({
              plainText: cleanPlain,
              vsCodeMeta,
              textBeforeCursor,
              textAfterCursor,
              isReplacingEntireParagraph,
              isInsideCode
            })
            dispatchPlainPaste(view, cleanPlain, wrapInline)
            return true
          }

          // Layer 7: `pasteTableAsPlainText`
          if (cleanPlain.length > 0 && isTabularPaste(html, cleanPlain)) {
            ev.preventDefault()
            ev.stopPropagation()
            dispatchPlainPaste(view, cleanPlain, false)
            return true
          }

          // Rich HTML containing <pre> or <ul>/<ol> (without <table>) falls through to ProseMirror
          if (html.length > 0 && /<(?:pre|ul|ol)[\s>]/i.test(html) && !/<table[\s>]/i.test(html)) {
            return false
          }

          // Default clean plain-text paste with URL linkification & pastedContent mark
          if (cleanPlain.length > 0) {
            ev.preventDefault()
            ev.stopPropagation()
            dispatchPlainPaste(view, cleanPlain, false)
            return true
          }
          return false
        },
        drop: (_view, event) => {
          const ev = event as DragEvent
          const files = extractSupportedFilesFromDataTransfer(ev.dataTransfer)
          if (files.length > 0) {
            ev.preventDefault()
            ev.stopPropagation()
            callbacks.onPasteFiles(files)
            return true
          }
          return false
        }
      }
    },
    appendTransaction: (transactions, _oldState, newState) => {
      // Layer 9: `leaveCodeBlockAfterPaste` & `leaveCodeAfterPaste` on native rich-HTML pastes
      const wasPaste = transactions.some((tr) => tr.getMeta("uiEvent") === "paste" && tr.docChanged)
      if (!wasPaste) return null
      const codeMark = composerSchema.marks["code"]!
      const pastedMark = composerSchema.marks["pastedContent"]!
      const { $from, empty } = newState.selection
      if (!empty) return null

      let tr = newState.tr
      let modified = false

      if ($from.parent.type.name === "codeBlock" && $from.parentOffset === $from.parent.content.size) {
        // Leave code block after pasting a full block if there is a trailing paragraph or append one
        const afterPos = $from.after()
        if (afterPos === newState.doc.content.size) {
          tr = tr.insert(afterPos, composerSchema.nodes["paragraph"]!.create())
          modified = true
        }
      }

      if (codeMark.isInSet(newState.storedMarks ?? $from.marks())) {
        tr = tr.removeStoredMark(codeMark)
        modified = true
      }
      if (pastedMark.isInSet(newState.storedMarks ?? $from.marks())) {
        tr = tr.removeStoredMark(pastedMark)
        modified = true
      }

      return modified ? tr.setMeta("addToHistory", false) : null
    }
  })
}
