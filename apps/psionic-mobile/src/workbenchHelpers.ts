import { computeMyersWordDiff } from "@openagentsinc/ui"

export type ApprovalCardKind = "permission" | "question" | "plan"

export interface MobileFileDiff {
  readonly file: string
  readonly before: string
  readonly after: string
  readonly additions: number
  readonly deletions: number
  readonly status: "added" | "modified" | "deleted"
}

export interface ParsedQuestionOption {
  readonly label: string
  readonly description?: string | undefined
}

export interface ParsedQuestionItem {
  readonly index: number
  readonly header: string
  readonly question: string
  readonly multiSelect: boolean
  readonly options: ReadonlyArray<ParsedQuestionOption>
}

export const OTHER_OPTION_SENTINEL = "__other__" as const

const FENCE_OPEN_RE = /^ {0,3}(`{3,}(?![^`\n]*`)|~{3,})/
const INCOMPLETE_FENCE_TAIL_RE = /^[ \t]*(`{1,2}|~{1,2})[ \t]*$/
const INCOMPLETE_BLOCK_MARKER_TAIL_RE = /^[ \t]*(?:#{1,6}|[-*+]|={1,3}|-{2,})[ \t]*$/
const LIST_BULLET_LINE_RE = /^[ \t]*\*[ \t]/

function mendTrailingInlineMarkdown(paragraph: string): string {
  if (paragraph.length === 0) return paragraph

  let text = paragraph
  // Hold back a bare trailing emphasis character right after whitespace/start-of-line (e.g. `foo *` -> `foo `)
  // so `**bold**` does not flash a literal `*` on the intermediate token.
  if (/(?:^|[\s(])[*~]$/.test(text) && !LIST_BULLET_LINE_RE.test(text)) {
    text = text.slice(0, -1)
  }

  let i = 0
  let openCodeTicks = 0
  let codeContentStart = -1
  let openStrong = false
  let openStrike = false
  let openEmphasis = false

  while (i < text.length) {
    const ch = text[i]!

    // Escaped character outside inline code
    if (openCodeTicks === 0 && ch === "\\" && i + 1 < text.length) {
      i += 2
      continue
    }

    // Backtick runs (inline code spans)
    if (ch === "`") {
      let run = 0
      while (i + run < text.length && text[i + run] === "`") {
        run += 1
      }
      if (openCodeTicks === 0) {
        openCodeTicks = run
        codeContentStart = i + run
      } else if (run === openCodeTicks) {
        openCodeTicks = 0
        codeContentStart = -1
      }
      i += run
      continue
    }

    if (openCodeTicks > 0) {
      i += 1
      continue
    }

    // Skip inline link/image URL destinations `[...](url...)` so `*` or `~` in URLs aren't mended
    if (ch === "]" && text[i + 1] === "(") {
      const closeParen = text.indexOf(")", i + 2)
      if (closeParen === -1) {
        // Unclosed link destination at tail: leave untouched
        return text
      }
      i = closeParen + 1
      continue
    }

    // Strikethrough `~~`
    if (ch === "~" && text[i + 1] === "~") {
      if (openStrike) {
        openStrike = false
        i += 2
        continue
      }
      const nextCh = text[i + 2]
      if (nextCh !== undefined && !/\s/.test(nextCh)) {
        openStrike = true
        i += 2
        continue
      }
    }

    // Strong `**`
    if (ch === "*" && text[i + 1] === "*") {
      if (openStrong) {
        openStrong = false
        i += 2
        continue
      }
      const nextCh = text[i + 2]
      if (nextCh !== undefined && !/\s/.test(nextCh)) {
        openStrong = true
        i += 2
        continue
      }
    }

    // Single `*` emphasis (avoiding `* ` list bullets and `2 * 3` spaces)
    if (ch === "*" && text[i + 1] !== "*") {
      if (openEmphasis) {
        const prevCh = i > 0 ? text[i - 1] : undefined
        if (prevCh !== undefined && !/\s/.test(prevCh)) {
          openEmphasis = false
          i += 1
          continue
        }
      } else {
        const lineStartIdx = text.lastIndexOf("\n", i - 1) + 1
        const isBullet = i === lineStartIdx && text[i + 1] === " "
        const prevCh = i > 0 ? text[i - 1] : undefined
        const nextCh = text[i + 1]
        const validBefore = prevCh === undefined || /[\s([{'"-]/.test(prevCh)
        const validAfter = nextCh !== undefined && !/\s/.test(nextCh)
        if (!isBullet && validBefore && validAfter) {
          openEmphasis = true
          i += 1
          continue
        }
      }
    }

    i += 1
  }

  if (openCodeTicks > 0) {
    const inner = text.slice(codeContentStart)
    if (inner.trim().length === 0) {
      // Bare trailing backticks with zero code content yet — hold back cleanly
      return text.slice(0, codeContentStart - openCodeTicks)
    }
    const pad = text.endsWith("`") ? " " : ""
    return `${text}${pad}${"`".repeat(openCodeTicks)}`
  }

  let suffix = ""
  if (openEmphasis) {
    suffix += "*"
  }
  if (openStrong) {
    suffix += text.endsWith("*") && !text.endsWith("**") ? "*" : "**"
  }
  if (openStrike) {
    suffix += text.endsWith("~") && !text.endsWith("~~") ? "~" : "~~"
  }
  return suffix.length > 0 ? `${text}${suffix}` : text
}

/**
 * Lightweight syntactic-safe streaming Markdown mender:
 * - Closes in-flight fenced code blocks (` ``` ` / `~~~`) so incomplete code renders
 *   immediately in `Psionic Mono` with zero 60fps layout flicker.
 * - Closes active inline code spans, bold (`**`), emphasis (`*`), and strikethrough (`~~`)
 *   while holding back empty 1–2 char block/fence openers at the live tail.
 */
export function mendStreamingMarkdown(raw: string, streaming: boolean): string {
  if (!streaming || raw.length === 0) return raw

  const normalized = raw.replace(/\r\n?/g, "\n")
  const lines = normalized.split("\n")
  let openFence: { readonly char: "`" | "~"; readonly length: number } | null = null

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx]!
    const isLastLine = idx === lines.length - 1

    if (openFence === null) {
      if (isLastLine) {
        if (INCOMPLETE_FENCE_TAIL_RE.test(line) || INCOMPLETE_BLOCK_MARKER_TAIL_RE.test(line)) {
          return lines.slice(0, idx).join("\n")
        }
      }
      const match = FENCE_OPEN_RE.exec(line)
      if (match) {
        const marker = match[1]!
        openFence = {
          char: marker[0] as "`" | "~",
          length: marker.length
        }
      }
    } else {
      const trimmed = line.trim()
      const match = FENCE_OPEN_RE.exec(line)
      if (
        match &&
        match[1]![0] === openFence.char &&
        match[1]!.length >= openFence.length &&
        trimmed === match[1]!
      ) {
        openFence = null
      }
    }
  }

  if (openFence !== null) {
    const closer = openFence.char.repeat(openFence.length)
    return normalized.endsWith("\n") ? `${normalized}${closer}` : `${normalized}\n${closer}`
  }

  const lastBlankIdx = normalized.lastIndexOf("\n\n")
  if (lastBlankIdx === -1) {
    return mendTrailingInlineMarkdown(normalized)
  }
  const head = normalized.slice(0, lastBlankIdx + 2)
  const tail = normalized.slice(lastBlankIdx + 2)
  return `${head}${mendTrailingInlineMarkdown(tail)}`
}

export function extractMobileFileDiffFromEvent(
  ev: Record<string, unknown>
): MobileFileDiff | undefined {
  const fd = ev["fileDiff"]
  if (typeof fd === "object" && fd !== null) {
    const rec = fd as Record<string, unknown>
    if (
      typeof rec["file"] === "string" &&
      typeof rec["before"] === "string" &&
      typeof rec["after"] === "string" &&
      typeof rec["additions"] === "number" &&
      typeof rec["deletions"] === "number"
    ) {
      const st = rec["status"]
      return {
        file: rec["file"],
        before: rec["before"],
        after: rec["after"],
        additions: rec["additions"],
        deletions: rec["deletions"],
        status: st === "added" || st === "deleted" ? st : "modified"
      }
    }
  }

  const persisted = ev["diff"]
  if (typeof persisted === "object" && persisted !== null) {
    const rec = persisted as Record<string, unknown>
    if (typeof rec["filePath"] === "string" && Array.isArray(rec["hunks"])) {
      const beforeLines: Array<string> = []
      const afterLines: Array<string> = []
      for (const hunk of rec["hunks"]) {
        if (typeof hunk !== "object" || hunk === null) continue
        const lines = (hunk as Record<string, unknown>)["lines"]
        if (!Array.isArray(lines)) continue
        for (const ln of lines) {
          if (typeof ln !== "object" || ln === null) continue
          const lRec = ln as Record<string, unknown>
          const content = typeof lRec["content"] === "string" ? lRec["content"] : ""
          if (lRec["kind"] === "del") {
            beforeLines.push(content)
          } else if (lRec["kind"] === "add") {
            afterLines.push(content)
          } else if (lRec["kind"] === "context") {
            beforeLines.push(content)
            afterLines.push(content)
          }
        }
      }
      const additions = typeof rec["addedLines"] === "number" ? rec["addedLines"] : 0
      const deletions = typeof rec["removedLines"] === "number" ? rec["removedLines"] : 0
      return {
        file: rec["filePath"],
        before: beforeLines.join("\n"),
        after: afterLines.join("\n"),
        additions,
        deletions,
        status:
          rec["toolName"] === "write" && deletions === 0 && beforeLines.length === 0
            ? "added"
            : "modified"
      }
    }
  }

  return undefined
}

const PREVIEW_EDIT_TOOLS = new Set(["edit", "edit_file", "write", "write_file"])

export function previewApprovalFileDiff(
  toolName: string,
  rawArgs: string,
  kind?: string | undefined
): MobileFileDiff | undefined {
  if (kind === "question" || kind === "plan") return undefined
  const lower = toolName.trim().toLowerCase()
  if (!PREVIEW_EDIT_TOOLS.has(lower)) return undefined
  let parsed: Record<string, unknown>
  try {
    const val: unknown = JSON.parse(rawArgs)
    if (typeof val !== "object" || val === null || Array.isArray(val)) return undefined
    parsed = val as Record<string, unknown>
  } catch {
    return undefined
  }
  const file =
    (typeof parsed["filePath"] === "string" ? parsed["filePath"] : undefined) ??
    (typeof parsed["file_path"] === "string" ? parsed["file_path"] : undefined) ??
    (typeof parsed["path"] === "string" ? parsed["path"] : undefined)
  if (!file || !file.trim()) return undefined

  if (lower === "write" || lower === "write_file") {
    const content = typeof parsed["content"] === "string" ? parsed["content"] : undefined
    if (content === undefined) return undefined
    const aLines = content.length === 0 ? 0 : content.replace(/\r\n/g, "\n").split("\n").length
    return {
      file: file.trim(),
      before: "",
      after: content,
      additions: aLines,
      deletions: 0,
      status: "added"
    }
  }

  const oldStr =
    (typeof parsed["oldString"] === "string" ? parsed["oldString"] : undefined) ??
    (typeof parsed["old_string"] === "string" ? parsed["old_string"] : undefined)
  const newStr =
    (typeof parsed["newString"] === "string" ? parsed["newString"] : undefined) ??
    (typeof parsed["new_string"] === "string" ? parsed["new_string"] : undefined)
  if (oldStr === undefined || newStr === undefined || oldStr === newStr) return undefined

  const ops = computeMyersWordDiff(
    oldStr.length === 0 ? [] : oldStr.replace(/\r\n/g, "\n").split("\n"),
    newStr.length === 0 ? [] : newStr.replace(/\r\n/g, "\n").split("\n")
  )
  let additions = 0
  let deletions = 0
  for (const op of ops) {
    if (op.kind === "add") additions += 1
    else if (op.kind === "del") deletions += 1
  }
  return {
    file: file.trim(),
    before: oldStr,
    after: newStr,
    additions,
    deletions,
    status: "modified"
  }
}

export function engineFileDiffToUnifiedPatch(diff: MobileFileDiff, contextRadius = 3): string {
  const oldLines =
    diff.before.length === 0 ? [] : diff.before.replace(/\r\n/g, "\n").split("\n")
  const newLines =
    diff.after.length === 0 ? [] : diff.after.replace(/\r\n/g, "\n").split("\n")
  if (oldLines.length === 0 && newLines.length === 0) return ""

  const ops = computeMyersWordDiff(oldLines, newLines, 2_048)
  interface IndexedOp {
    readonly kind: "equal" | "del" | "add"
    readonly value: string
    readonly oldLine: number
    readonly newLine: number
  }

  const indexed: Array<IndexedOp> = []
  let oLine = 1
  let nLine = 1
  for (const op of ops) {
    indexed.push({
      kind: op.kind,
      value: op.value,
      oldLine: oLine,
      newLine: nLine
    })
    if (op.kind === "equal") {
      oLine += 1
      nLine += 1
    } else if (op.kind === "del") {
      oLine += 1
    } else {
      nLine += 1
    }
  }

  const changeIndices: Array<number> = []
  for (let i = 0; i < indexed.length; i += 1) {
    if (indexed[i]!.kind !== "equal") changeIndices.push(i)
  }
  if (changeIndices.length === 0) return ""

  const ranges: Array<{ start: number; end: number }> = []
  for (const cIdx of changeIndices) {
    const start = Math.max(0, cIdx - contextRadius)
    const end = Math.min(indexed.length - 1, cIdx + contextRadius)
    const prev = ranges[ranges.length - 1]
    if (prev && start <= prev.end + 1) {
      prev.end = Math.max(prev.end, end)
    } else {
      ranges.push({ start, end })
    }
  }

  const out: Array<string> = []
  for (const range of ranges) {
    const slice = indexed.slice(range.start, range.end + 1)
    let oldCount = 0
    let newCount = 0
    for (const item of slice) {
      if (item.kind === "equal") {
        oldCount += 1
        newCount += 1
      } else if (item.kind === "del") {
        oldCount += 1
      } else {
        newCount += 1
      }
    }
    const first = slice[0]!
    const oldStart = oldCount === 0 ? Math.max(0, first.oldLine - 1) : first.oldLine
    const newStart = newCount === 0 ? Math.max(0, first.newLine - 1) : first.newLine
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`)
    for (const item of slice) {
      const prefix = item.kind === "add" ? "+" : item.kind === "del" ? "-" : " "
      out.push(`${prefix}${item.value}`)
    }
  }

  return out.join("\n")
}

export function resolveApprovalCardKind(appr: {
  readonly toolName: string
  readonly rawArgs: string
  readonly kind?: string | undefined
}): ApprovalCardKind {
  if (appr.kind === "question" || appr.kind === "plan") {
    return appr.kind
  }
  const lower = appr.toolName.trim().toLowerCase()
  if (lower === "ask_user_question" || lower === "question" || lower === "ask_question") {
    return "question"
  }
  if (lower === "exit_plan_mode" || lower === "plan_approval" || lower === "approve_plan") {
    return "plan"
  }
  if (appr.kind === "permission") {
    return "permission"
  }
  return "permission"
}

function normalizeQuestionOptions(rawOptions: unknown): ReadonlyArray<ParsedQuestionOption> {
  if (!Array.isArray(rawOptions)) return []
  const out: Array<ParsedQuestionOption> = []
  for (const item of rawOptions) {
    if (typeof item === "string" && item.trim().length > 0) {
      out.push({ label: item.trim() })
    } else if (typeof item === "object" && item !== null) {
      const rec = item as Record<string, unknown>
      const label = typeof rec["label"] === "string" ? rec["label"].trim() : ""
      if (!label) continue
      const description =
        typeof rec["description"] === "string" && rec["description"].trim().length > 0
          ? rec["description"].trim()
          : undefined
      out.push({
        label,
        ...(description ? { description } : {})
      })
    }
  }
  return out
}

export function parseQuestionApprovalSpec(appr: {
  readonly summary: string
  readonly rawArgs: string
  readonly reason?: string | undefined
}): ReadonlyArray<ParsedQuestionItem> {
  try {
    const parsed: unknown = JSON.parse(appr.rawArgs)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      const rec = parsed as Record<string, unknown>
      if (Array.isArray(rec["questions"])) {
        const items: Array<ParsedQuestionItem> = []
        for (const [idx, rawQ] of rec["questions"].entries()) {
          if (typeof rawQ !== "object" || rawQ === null) continue
          const qRec = rawQ as Record<string, unknown>
          const question =
            typeof qRec["question"] === "string" && qRec["question"].trim().length > 0
              ? qRec["question"].trim()
              : appr.summary
          const header =
            typeof qRec["header"] === "string" && qRec["header"].trim().length > 0
              ? qRec["header"].trim()
              : `Question ${idx + 1}`
          const options = normalizeQuestionOptions(qRec["options"])
          items.push({
            index: idx,
            header,
            question,
            multiSelect: qRec["multiSelect"] === true,
            options
          })
        }
        if (items.length > 0) return items
      }

      const singleOptions = normalizeQuestionOptions(rec["options"])
      const singleQuestion =
        (typeof rec["question"] === "string" && rec["question"].trim()) ||
        (typeof appr.reason === "string" && appr.reason.trim()) ||
        appr.summary
      const singleHeader =
        (typeof rec["header"] === "string" && rec["header"].trim()) ||
        (typeof rec["title"] === "string" && rec["title"].trim()) ||
        "Question"
      return [
        {
          index: 0,
          header: singleHeader,
          question: singleQuestion,
          multiSelect: rec["multiSelect"] === true,
          options: singleOptions
        }
      ]
    }
  } catch {
    // Fall back to summary
  }

  return [
    {
      index: 0,
      header: "Question",
      question: appr.reason?.trim() || appr.summary,
      multiSelect: false,
      options: []
    }
  ]
}

export function toggleQuestionSelection(
  current: ReadonlyArray<string>,
  optionValue: string,
  multiSelect: boolean
): ReadonlyArray<string> {
  if (!multiSelect) {
    return current.length === 1 && current[0] === optionValue ? [] : [optionValue]
  }
  return current.includes(optionValue)
    ? current.filter((v) => v !== optionValue)
    : [...current, optionValue]
}

export function buildQuestionAnswersPayload(
  approvalID: string,
  questions: ReadonlyArray<ParsedQuestionItem>,
  selectionsByKey: Readonly<Record<string, ReadonlyArray<string>>>,
  readOtherInput: (questionIndex: number) => string
): Readonly<Record<string, unknown>> {
  const answers: Record<string, unknown> = {}

  for (const q of questions) {
    const key = `${approvalID}:${q.index}`
    const rawSelected = selectionsByKey[key] ?? []
    const selectedLabels = rawSelected.filter((label) => label !== OTHER_OPTION_SENTINEL)
    const otherText = readOtherInput(q.index).trim()
    const includeOther =
      otherText.length > 0 &&
      (rawSelected.includes(OTHER_OPTION_SENTINEL) || selectedLabels.length === 0 || q.multiSelect)

    const values = [
      ...selectedLabels,
      ...(includeOther ? [otherText] : [])
    ]
    const fallback = values.length > 0 ? values : q.options[0] ? [q.options[0].label] : []
    const combined = fallback.join(", ")

    answers[q.question] = combined
    if (q.header && q.header !== q.question && !(q.header in answers)) {
      answers[q.header] = combined
    }
    if (questions.length === 1 && !("option" in answers)) {
      answers["option"] = combined
    }
  }

  return answers
}

export function parsePlanApprovalMarkdown(appr: {
  readonly summary: string
  readonly rawArgs: string
  readonly reason?: string | undefined
}): string {
  const trimmed = appr.rawArgs.trim()
  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>
        for (const key of ["plan", "markdown", "content", "proposal", "text", "summary"]) {
          const val = rec[key]
          if (typeof val === "string" && val.trim().length > 0) {
            return val.trim()
          }
        }
      }
    } catch {
      // Fall through
    }
  }
  if (trimmed.length > 0 && trimmed !== "{}") {
    return trimmed
  }
  return appr.reason?.trim() || appr.summary
}

const SHELL_TOOL_NAMES = new Set([
  "bash",
  "sh",
  "shell",
  "zsh",
  "terminal",
  "exec",
  "run_command"
])

export function resolveToolOutputLanguage(
  toolName?: string | undefined,
  output?: string | undefined
): string | undefined {
  const normalized = (toolName ?? "").trim().toLowerCase()
  if (SHELL_TOOL_NAMES.has(normalized)) {
    return "sh"
  }
  if (output && (output.includes("\n@@ ") || output.startsWith("@@ ") || output.startsWith("--- "))) {
    return "diff"
  }
  if (normalized.length > 0) {
    return normalized
  }
  return undefined
}

export function formatToolHeaderMuted(
  toolName?: string | undefined,
  text?: string | undefined
): string | undefined {
  const primary = (toolName ?? "Tool").trim().toLowerCase()
  const muted = (text ?? "").trim()
  if (muted.length === 0 || muted.toLowerCase() === primary) {
    return undefined
  }
  return muted
}

export function formatApprovalRawArgs(rawArgs: string): string {
  const trimmed = rawArgs.trim()
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    return rawArgs
  }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed === "object" && parsed !== null) {
      return JSON.stringify(parsed, null, 2)
    }
  } catch {
    // Keep original raw args if not valid JSON
  }
  return rawArgs
}

/**
 * Synchronous WebKit/Android WebView user-activation clipboard fallback for fenced code blocks.
 */
export function copyCodeBlockFromClickTargetSync(target: EventTarget | null): boolean {
  if (typeof document === "undefined" || !(target instanceof Element)) return false
  const copyBtn = target.closest('[data-testid="oa-codeblock-copy"]')
  if (!copyBtn) return false
  const block = copyBtn.closest(".oa-codeblock")
  const codeEl = block?.querySelector("pre code")
  const codeText = codeEl?.textContent ?? ""
  if (!codeText) return false

  if (typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function") {
    void navigator.clipboard.writeText(codeText).catch(() => undefined)
  }

  if (!document.body) return false
  const ta = document.createElement("textarea")
  ta.value = codeText
  ta.setAttribute("readonly", "")
  ta.style.position = "fixed"
  ta.style.top = "-9999px"
  ta.style.left = "-9999px"
  ta.style.opacity = "0"
  ta.style.pointerEvents = "none"
  const prevActive = document.activeElement instanceof HTMLElement ? document.activeElement : null
  document.body.appendChild(ta)
  try {
    ta.focus({ preventScroll: true })
    ta.select()
    ta.setSelectionRange(0, codeText.length)
    return typeof document.execCommand === "function" && document.execCommand("copy")
  } catch {
    return false
  } finally {
    ta.remove()
    prevActive?.focus({ preventScroll: true })
  }
}
