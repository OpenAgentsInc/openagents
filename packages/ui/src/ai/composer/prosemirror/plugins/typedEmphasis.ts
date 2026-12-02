import { Plugin, PluginKey, type EditorState } from "prosemirror-state"
import { Decoration, DecorationSet } from "prosemirror-view"

/**
 * Non-destructive live Markdown emphasis (`typedEmphasis` + `literalMarkPairs`):
 *
 * Keeps literal `*italic*`, `**bold**`, and `` `code` `` delimiter characters intact
 * in the underlying ProseMirror document so users never lose raw Markdown syntax,
 * while styling the inner text live and hiding delimiters via `-1ch` monospace
 * transparent CSS (`oa-typed-emphasis-delim`) when the caret is outside the span.
 * When the caret enters the span, delimiters become subtly visible (`--active`).
 *
 * `literalMarkPairs.staysText` bypasses emphasis decorations automatically when the
 * prompt starts with `!` (bash mode), `/cmd`, `@["..."]`, double backticks, `~~`,
 * or `ultra(code|plan|review|think)`.
 */

export const LITERAL_MARK_BYPASS_RE =
  /^\s*(?:!|\/[^\s/]+(?:[\s:,.]|$))|@\["|@\[|``|~~|ultra(?:code|plan|review|think)/i

export const shouldSkipTypedEmphasis = (docText: string): boolean =>
  LITERAL_MARK_BYPASS_RE.test(docText)

interface EmphasisSpan {
  readonly from: number
  readonly to: number
  readonly delimLen: number
  readonly kind: "bold" | "italic" | "code"
}

const findEmphasisSpansInText = (text: string, baseOffset: number): ReadonlyArray<EmphasisSpan> => {
  const spans: Array<EmphasisSpan> = []
  const occupied = new Uint8Array(text.length)

  const markOccupied = (start: number, end: number) => {
    for (let i = start; i < end; i += 1) occupied[i] = 1
  }
  const isFree = (start: number, end: number): boolean => {
    for (let i = start; i < end; i += 1) {
      if (occupied[i] === 1) return false
    }
    return true
  }

  // 1. Inline code: `code` (not ``)
  const codeRe = /(?<!`)`([^`\n]+)`(?!`)/g
  let m: RegExpExecArray | null
  while ((m = codeRe.exec(text)) !== null) {
    const start = m.index
    const end = start + m[0].length
    if (isFree(start, end)) {
      markOccupied(start, end)
      spans.push({ from: baseOffset + start, to: baseOffset + end, delimLen: 1, kind: "code" })
    }
  }

  // 2. Bold: **text**
  const boldRe = /(?<!\*)\*\*([^*\n][^*\n]*?)\*\*(?!\*)/g
  while ((m = boldRe.exec(text)) !== null) {
    const start = m.index
    const end = start + m[0].length
    if (isFree(start, end)) {
      markOccupied(start, end)
      spans.push({ from: baseOffset + start, to: baseOffset + end, delimLen: 2, kind: "bold" })
    }
  }

  // 3. Italic: *text* (require non-space inner edges to avoid bullet/math confusion)
  const italicRe = /(?<!\*)\*([^\s*\n](?:[^*\n]*[^\s*\n])?)\*(?!\*)/g
  while ((m = italicRe.exec(text)) !== null) {
    const start = m.index
    const end = start + m[0].length
    if (isFree(start, end)) {
      markOccupied(start, end)
      spans.push({ from: baseOffset + start, to: baseOffset + end, delimLen: 1, kind: "italic" })
    }
  }

  return spans
}

const buildTypedEmphasisDecorations = (state: EditorState): DecorationSet => {
  const fullText = state.doc.textContent
  if (fullText.length === 0 || shouldSkipTypedEmphasis(fullText)) {
    return DecorationSet.empty
  }

  const selFrom = state.selection.from
  const selTo = state.selection.to
  const decos: Array<Decoration> = []

  state.doc.descendants((node, pos) => {
    if (node.type.name === "codeBlock") return false
    if (!node.isTextblock) return true
    if (node.textContent.length < 3) return false

    // Walk direct text children so positions stay exact even around inline atomic chips
    let offset = pos + 1
    node.forEach((child) => {
      if (child.isText && child.text && !child.marks.some((mk) => mk.type.name === "code")) {
        const spans = findEmphasisSpansInText(child.text, offset)
        for (const span of spans) {
          const caretInside = selTo >= span.from && selFrom <= span.to
          const delimClass = caretInside
            ? "oa-typed-emphasis-delim oa-typed-emphasis-delim--active"
            : "oa-typed-emphasis-delim"
          const innerClass =
            span.kind === "bold"
              ? "oa-typed-emphasis-bold"
              : span.kind === "italic"
                ? "oa-typed-emphasis-italic"
                : "oa-typed-emphasis-code"
          decos.push(
            Decoration.inline(span.from, span.from + span.delimLen, { class: delimClass }),
            Decoration.inline(span.from + span.delimLen, span.to - span.delimLen, {
              class: innerClass
            }),
            Decoration.inline(span.to - span.delimLen, span.to, { class: delimClass })
          )
        }
      }
      offset += child.nodeSize
    })
    return false
  })

  return decos.length > 0 ? DecorationSet.create(state.doc, decos) : DecorationSet.empty
}

export const typedEmphasisPluginKey = new PluginKey("oa/typedEmphasis")

export const createTypedEmphasisPlugin = (): Plugin =>
  new Plugin({
    key: typedEmphasisPluginKey,
    props: {
      decorations: (state) => buildTypedEmphasisDecorations(state)
    }
  })
