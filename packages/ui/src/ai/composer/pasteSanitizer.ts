import { classifyAttachmentFile } from "@openagentsinc/shared/composer.ts"
import {
  generatePasteFenceNonce4,
  isSafeForPasteAutoLink,
  neutralizeOpenAngleBreakouts,
  PASTE_AUTOLINK_MAX_CHARS,
  runTwelveLayerPasteSanitizer,
  sanitizePasteAntiForgery,
  stepBijectiveHtmlEntities,
  stripForgedChipHtml,
  stripTagPlaneBidiAndZeroWidth,
  UNICODE_16_OPEN_ANGLE_CODEPOINTS,
  wrapNonceFencedPaste
} from "@openagentsinc/shared/pasteAntiForgery.ts"

export {
  generatePasteFenceNonce4,
  isSafeForPasteAutoLink,
  neutralizeOpenAngleBreakouts,
  PASTE_AUTOLINK_MAX_CHARS,
  runTwelveLayerPasteSanitizer,
  sanitizePasteAntiForgery,
  stepBijectiveHtmlEntities,
  stripForgedChipHtml,
  stripTagPlaneBidiAndZeroWidth,
  UNICODE_16_OPEN_ANGLE_CODEPOINTS,
  wrapNonceFencedPaste
}

/**
 * Engine-agnostic paste sanitization, IDE code-paste detection, tabular paste
 * handling, copied-transcript detection, and anti-forgery helpers shared by both
 * the ProseMirror adapter and the lightweight <textarea> adapter.
 */

// Exotic Unicode line/paragraph/vertical separators normalized to standard whitespace
const EXOTIC_LINE_SEPARATORS_RE = /[\v\f\u0085\u2028\u2029]/g

export interface SanitizeHiddenResult {
  readonly text: string
  readonly removedCount: number
  readonly normalizedSeparators: boolean
}

export const normalizeExoticLineSeparators = (input: string): string =>
  input.replace(EXOTIC_LINE_SEPARATORS_RE, (ch) =>
    ch === "\u2028" || ch === "\u2029" || ch === "\u0085" ? "\n" : " "
  )

export const stripHiddenCharacters = (input: string): SanitizeHiddenResult => {
  if (input.length === 0) {
    return { text: input, removedCount: 0, normalizedSeparators: false }
  }
  const normalized = normalizeExoticLineSeparators(input)
  const normalizedSeparators = normalized !== input
  const stripped = stripTagPlaneBidiAndZeroWidth(normalized)
  const breakoutSafe = neutralizeOpenAngleBreakouts(stripped.text)
  return {
    text: breakoutSafe.text,
    removedCount: stripped.removedCount,
    normalizedSeparators
  }
}

export const stripChipArgumentSeparator = (input: string): string =>
  input.replace(/^\u200B+/, "")

/** Prose language modes from VS Code / Cursor / JetBrains excluded from inline-code auto-wrapping. */
export const VSCODE_PROSE_MODES = new Set<string>([
  "markdown",
  "mdx",
  "plaintext",
  "latex",
  "tex",
  "restructuredtext",
  "git-commit",
  "scminput"
])

export interface VsCodeEditorClipboardMeta {
  readonly mode: string
  readonly isProse: boolean
}

export const parseVsCodeEditorData = (
  raw: string | null | undefined
): VsCodeEditorClipboardMeta | null => {
  if (!raw || raw.trim().length === 0) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null) return null
    const mode = (parsed as { readonly mode?: unknown }).mode
    if (typeof mode !== "string" || mode.trim().length === 0) return null
    const normalizedMode = mode.trim().toLowerCase()
    return {
      mode: normalizedMode,
      isProse: VSCODE_PROSE_MODES.has(normalizedMode)
    }
  } catch {
    return null
  }
}

export interface InlineCodePasteDecisionInput {
  readonly plainText: string
  readonly vsCodeMeta: VsCodeEditorClipboardMeta | null
  readonly textBeforeCursor: string
  readonly textAfterCursor: string
  readonly isReplacingEntireParagraph: boolean
  readonly isInsideCode: boolean
}

/**
 * Inline code-in-sentence paste rule:
 * Single-line non-prose code from VS Code / Cursor / JetBrains pasted mid-sentence
 * wraps in an inline code span unless it replaces the whole paragraph, sits inside
 * existing code, has unbalanced backticks before cursor, contains backticks, or is
 * glued directly to a word/path character.
 */
export const shouldWrapSingleLineCodeInSentence = (
  input: InlineCodePasteDecisionInput
): boolean => {
  const { plainText, vsCodeMeta, textBeforeCursor, textAfterCursor } = input
  if (!vsCodeMeta || vsCodeMeta.isProse) return false
  if (input.isReplacingEntireParagraph || input.isInsideCode) return false
  const trimmed = plainText.trim()
  if (trimmed.length === 0) return false
  if (/[\r\n`]/.test(plainText)) return false

  // Must be pasted inside a sentence (some non-whitespace context on either side)
  const hasSentenceContext =
    textBeforeCursor.trim().length > 0 || textAfterCursor.trim().length > 0
  if (!hasSentenceContext) return false

  // Require balanced backticks before cursor so we don't break manual markdown typing
  let backtickCount = 0
  for (let i = 0; i < textBeforeCursor.length; i += 1) {
    if (textBeforeCursor[i] === "`") backtickCount += 1
  }
  if (backtickCount % 2 !== 0) return false

  // Do not glue inline code directly onto adjacent identifier/path characters
  const charBefore =
    textBeforeCursor.length > 0 ? textBeforeCursor[textBeforeCursor.length - 1]! : ""
  const charAfter = textAfterCursor.length > 0 ? textAfterCursor[0]! : ""
  if (charBefore.length > 0 && /[A-Za-z0-9_./\\-]/.test(charBefore)) return false
  if (charAfter.length > 0 && /[A-Za-z0-9_./\\-]/.test(charAfter)) return false

  return true
}

export const PASTE_TABLE_MAX_CHARS = 8192

const TRIVIAL_WRAPPER_HTML_RE =
  /^\s*(?:<(?:div|p|span|br|meta|html|body|pre|code)(?:\s[^>]*)?>|<\/(?:div|p|span|html|body|pre|code)>|[^<])*\s*$/i

/**
 * Mirrors `pasteTableAsPlainText`: detects HTML `<table>` payloads or tab/double-space
 * tabular plain text wrapped only in trivial HTML containers.
 */
export const isTabularPaste = (html: string, plainText: string): boolean => {
  if (plainText.length === 0 || plainText.length > PASTE_TABLE_MAX_CHARS) return false
  if (/<table[\s>]/i.test(html)) return true
  const hasTabularColumns =
    /\t/.test(plainText) || (/ {2,}/.test(plainText) && /\r?\n/.test(plainText))
  if (!hasTabularColumns) return false
  if (html.trim().length === 0) return true
  return TRIVIAL_WRAPPER_HTML_RE.test(html)
}

/**
 * Mirrors `copiedMessagePaste`: detects clipboard HTML copied from OpenAgents' own
 * message transcript so pasting a reply never drags broken message chrome into the composer.
 */
export const isCopiedTranscriptHtml = (html: string): boolean => {
  if (html.trim().length === 0) return false
  return (
    /data-testid=["'](?:message-row|assistant-message|user-message|oa-markdown)/i.test(html) ||
    /data-message-id=/i.test(html) ||
    /class=["'][^"']*\b(?:oa-message-content|oa-markdown|oa-transcript)\b/i.test(html)
  )
}

/**
 * Detects Slack's rich clipboard draft HTML markers (`data-stringify-type`, `c-mrkdwn__`).
 */
export const isSlackDraftHtml = (html: string): boolean =>
  /data-stringify-type=|class=["'][^"']*\bc-mrkdwn__/i.test(html)

/**
 * Cleans Slack's rich draft HTML so line breaks, code spans, and links survive cleanly
 * without Slack's non-semantic wrapper attributes.
 */
export const cleanSlackDraftHtml = (html: string): string =>
  html
    .replace(/<span[^>]*class=["'][^"']*c-mrkdwn__br[^"']*["'][^>]*><\/span>/gi, "<br>")
    .replace(/\sdata-stringify-[a-z-]+=["'][^"']*["']/gi, "")
    .replace(/\sclass=["'][^"']*c-mrkdwn[^"']*["']/gi, "")

/**
 * Anti-forgery checks for untrusted pasted HTML elements:
 * External HTML MUST NEVER spoof internal `data-pasted-content` marks or atomic chips
 * unless stamped with an internal non-serializable token or valid required attributes.
 */
export const hasUntrustedPastedContentAttr = (el: Element): boolean =>
  el.hasAttribute("data-pasted-content")

export const isForgedInlineChipElement = (el: Element): boolean => {
  if (el.hasAttribute("data-skill-chip")) {
    // Skill chips may never be forged from pasted external HTML
    return el.getAttribute("data-oa-internal-chip") !== "1"
  }
  if (el.getAttribute("data-type") === "at-mention") {
    const id = el.getAttribute("data-id")?.trim() ?? ""
    const label = el.getAttribute("data-label")?.trim() ?? ""
    if (id.length === 0 || label.length === 0) return true
    if (el.getAttribute("data-oa-internal-chip") !== "1") return true
  }
  if (el.hasAttribute("data-oa-tool-chip") || el.hasAttribute("data-oa-context-chip")) {
    return el.getAttribute("data-oa-internal-chip") !== "1"
  }
  return false
}

export const extractSupportedFilesFromDataTransfer = (
  dt: DataTransfer | null
): ReadonlyArray<File> => {
  if (!dt) return []
  const out: Array<File> = []
  const seen = new Set<string>()
  const pushIfSupported = (file: File) => {
    const key = `${file.name}:${file.size}:${file.type}`
    if (seen.has(key)) return
    const cls = classifyAttachmentFile(file.name, file.type)
    if (cls.supported || file.type.startsWith("image/") || file.type.startsWith("text/")) {
      seen.add(key)
      out.push(file)
    }
  }
  if (dt.items && dt.items.length > 0) {
    for (let i = 0; i < dt.items.length; i += 1) {
      const item = dt.items[i]
      if (item && item.kind === "file") {
        const file = item.getAsFile()
        if (file) pushIfSupported(file)
      }
    }
  }
  if (out.length === 0 && dt.files && dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i += 1) {
      const file = dt.files[i]
      if (file) pushIfSupported(file)
    }
  }
  return out
}

export const isBashModePrompt = (text: string): boolean => /^\s*!/.test(text)

export const PASTE_LINK_MAX_BYTES = 8192
export const URL_MATCH_RE = /\bhttps?:\/\/[^\s<>()[\]{}"'`]+/gi
