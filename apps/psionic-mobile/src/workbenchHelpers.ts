import type { Html } from "effect/ui/html"
import {
  classifyDeterministicLayer1,
  combineLayer1AndZealotVerdict,
  computeGateStrideChunkRanges
} from "@openagentsinc/coalesce"
import { ArcadeButton, ArcadeCopyButton, computeMyersWordDiff } from "@openagentsinc/ui"

export type ApprovalCardKind = "permission" | "question" | "plan"

export interface MobileFileDiff {
  readonly file: string
  readonly before: string
  readonly after: string
  readonly additions: number
  readonly deletions: number
  readonly status: "added" | "modified" | "deleted"
  readonly patch?: string | undefined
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
const FENCE_CLOSE_BACKTICK_RE = /^ {0,3}(`{3,})[ \t]*$/
const FENCE_CLOSE_TILDE_RE = /^ {0,3}(~{3,})[ \t]*$/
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
  let lastClosedFenceEndOffset = 0
  let lineStartOffset = 0
  let effectiveLength = normalized.length

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx]!
    const isLastLine = idx === lines.length - 1

    if (openFence === null) {
      if (isLastLine) {
        if (INCOMPLETE_FENCE_TAIL_RE.test(line) || INCOMPLETE_BLOCK_MARKER_TAIL_RE.test(line)) {
          effectiveLength = lineStartOffset > 0 ? lineStartOffset - 1 : 0
          break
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
      const closeRe = openFence.char === "`" ? FENCE_CLOSE_BACKTICK_RE : FENCE_CLOSE_TILDE_RE
      const closeMatch = closeRe.exec(line)
      if (closeMatch && closeMatch[1]!.length >= openFence.length) {
        openFence = null
        lastClosedFenceEndOffset = isLastLine
          ? lineStartOffset + line.length
          : lineStartOffset + line.length + 1
      }
    }

    lineStartOffset += line.length + 1
  }

  const effective =
    effectiveLength < normalized.length ? normalized.slice(0, effectiveLength) : normalized

  if (openFence !== null) {
    const closer = openFence.char.repeat(openFence.length)
    return effective.endsWith("\n") ? `${effective}${closer}` : `${effective}\n${closer}`
  }

  const clampedFenceEnd = Math.min(lastClosedFenceEndOffset, effective.length)
  const lastBlankIdx = effective.lastIndexOf("\n\n")
  const tailStart = Math.max(clampedFenceEnd, lastBlankIdx !== -1 ? lastBlankIdx + 2 : 0)
  if (tailStart === 0) {
    return mendTrailingInlineMarkdown(effective)
  }
  const head = effective.slice(0, tailStart)
  const tail = effective.slice(tailStart)
  return tail.length > 0 ? `${head}${mendTrailingInlineMarkdown(tail)}` : head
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

  if (typeof persisted === "string" && persisted.trim().length > 0) {
    const patch = persisted.trim()
    const rawArgs = typeof ev["toolArgs"] === "string" ? ev["toolArgs"].trim() : ""
    const toolName =
      typeof ev["toolName"] === "string" ? ev["toolName"].trim().toLowerCase() : ""
    let file: string | undefined
    const argPathMatch = /^(?:Edit|Write|Read)\s+(.+)$/i.exec(rawArgs)
    if (argPathMatch && argPathMatch[1]?.trim()) {
      file = argPathMatch[1].trim()
    } else if (rawArgs.includes("/") && !rawArgs.includes("\n")) {
      file = rawArgs
    }
    if (!file) {
      const hdrMatch = /^\+\+\+\s+(?:b\/)?([^\n\t]+)/m.exec(patch)
      if (hdrMatch && hdrMatch[1]?.trim()) {
        file = hdrMatch[1].trim()
      }
    }
    let additions = 0
    let deletions = 0
    for (const line of patch.split(/\r?\n/)) {
      if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("@@")) continue
      if (line.startsWith("+")) additions += 1
      else if (line.startsWith("-")) deletions += 1
    }
    if (additions > 0 || deletions > 0) {
      return {
        file: file ?? "file",
        before: "",
        after: "",
        additions,
        deletions,
        status:
          (toolName === "write" || toolName === "write_file" || toolName === "write_to_file") &&
          deletions === 0
            ? "added"
            : "modified",
        patch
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

const unifiedPatchCache = new WeakMap<MobileFileDiff, string>()

export function engineFileDiffToUnifiedPatch(diff: MobileFileDiff, contextRadius = 3): string {
  if (typeof diff.patch === "string" && diff.patch.trim().length > 0) {
    return diff.patch
  }
  if (contextRadius === 3) {
    const cached = unifiedPatchCache.get(diff)
    if (cached !== undefined) return cached
  }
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

  const patch = out.join("\n")
  if (contextRadius === 3) {
    unifiedPatchCache.set(diff, patch)
  }
  return patch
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
  if (normalized.length > 0 && normalized !== "tool" && normalized !== "result") {
    return normalized
  }

  return undefined
}

const TOOL_VERB_MAP: Readonly<Record<string, string>> = {
  read: "Read",
  read_file: "Read",
  view_file: "Read",
  view_file_outline: "Read",
  view_code_item: "Read",
  edit: "Edit",
  edit_file: "Edit",
  replace_file_content: "Edit",
  multi_replace_file_content: "Edit",
  write: "Write",
  write_file: "Write",
  write_to_file: "Write",
  bash: "Run",
  shell: "Run",
  exec: "Run",
  run_command: "Run",
  command_status: "Run",
  grep: "Search",
  grep_search: "Search",
  glob: "Find",
  find_by_name: "Find",
  ls: "List",
  list_dir: "List",
  websearch: "Web",
  search_web: "Web",
  readurl: "Fetch",
  read_url_content: "Fetch",
  manage_task: "Task",
  invoke_subagent: "Agent",
  send_message: "Message",
  update_steps: "Plan",
  update_focus: "Focus"
}

function extractAntigravityToolTimestamps(raw: string): {
  readonly durationMs?: number | undefined
  readonly startedAtMs?: number | undefined
  readonly completedAtMs?: number | undefined
} {
  const head = raw.slice(0, 320)
  const createdMatch = /^Created At:\s*([^\r\n]+)/im.exec(head)
  const completedMatch = /^Completed At:\s*([^\r\n]+)/im.exec(head)
  if (createdMatch && completedMatch) {
    const startMs = Date.parse(createdMatch[1]!.trim())
    const endMs = Date.parse(completedMatch[1]!.trim())
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
      const diff = endMs - startMs
      if (diff <= 6 * 3_600_000) {
        return { durationMs: diff, startedAtMs: startMs, completedAtMs: endMs }
      }
    }
  }
  const durMatch = /^Duration:\s*(?:(\d+)m\s*)?(\d+(?:\.\d+)?)s\b/im.exec(head)
  if (durMatch) {
    const mins = durMatch[1] ? Number.parseInt(durMatch[1], 10) : 0
    const secs = Number.parseFloat(durMatch[2]!)
    if (Number.isFinite(secs) && secs >= 0) {
      return { durationMs: Math.round((mins * 60 + secs) * 1_000) }
    }
  }
  return {}
}

export function extractAntigravityToolDurationMs(raw?: string | undefined): number | undefined {
  if (!raw) return undefined
  return extractAntigravityToolTimestamps(raw).durationMs
}

export type PlanChecklistStepStatus = "done" | "in_progress" | "pending" | "failed" | "skipped"

export interface ParsedPlanChecklistStep {
  readonly title: string
  readonly status: PlanChecklistStepStatus
}

export interface ParsedPlanChecklist {
  readonly doneCount: number
  readonly totalCount: number
  readonly steps: ReadonlyArray<ParsedPlanChecklistStep>
}

function normalizePlanStepStatus(raw: unknown): PlanChecklistStepStatus {
  const s = String(raw ?? "pending").trim().toLowerCase()
  if (s === "done" || s === "completed" || s === "complete") return "done"
  if (s === "in_progress" || s === "in-progress" || s === "running" || s === "active") {
    return "in_progress"
  }
  if (s === "failed" || s === "error") return "failed"
  if (s === "skipped" || s === "cancelled" || s === "canceled") return "skipped"
  return "pending"
}

export function parsePlanChecklistFromTool(input: {
  readonly toolName?: string | undefined
  readonly toolArgs?: string | undefined
  readonly toolOutput?: string | undefined
}): ParsedPlanChecklist | undefined {
  const lower = (input.toolName ?? "").trim().toLowerCase()
  if (lower !== "update_steps" && lower !== "todowrite" && lower !== "todo_write") {
    return undefined
  }
  const raw = (input.toolArgs ?? "").trim()
  if (!raw.startsWith("{") && !raw.startsWith("[")) return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    const list: unknown = Array.isArray(parsed)
      ? parsed
      : typeof parsed === "object" && parsed !== null
        ? ((parsed as Record<string, unknown>)["steps"] ??
          (parsed as Record<string, unknown>)["todos"])
        : undefined
    if (!Array.isArray(list) || list.length === 0) return undefined
    const steps: Array<ParsedPlanChecklistStep> = []
    for (const entry of list) {
      if (typeof entry !== "object" || entry === null) continue
      const rec = entry as Record<string, unknown>
      const titleRaw = rec["title"] ?? rec["content"] ?? rec["text"] ?? rec["label"]
      const title = typeof titleRaw === "string" ? titleRaw.trim() : ""
      if (!title) continue
      steps.push({
        title,
        status: normalizePlanStepStatus(rec["status"])
      })
    }
    if (steps.length === 0) return undefined
    const doneCount = steps.filter((s) => s.status === "done").length
    return { doneCount, totalCount: steps.length, steps }
  } catch {
    return undefined
  }
}

export function formatMessageClockTime(ms?: number | undefined): string | undefined {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return undefined
  try {
    const d = new Date(ms)
    if (Number.isNaN(d.getTime())) return undefined
    let hours = d.getHours()
    const mins = d.getMinutes()
    const ampm = hours >= 12 ? "PM" : "AM"
    hours = hours % 12 || 12
    const mm = mins < 10 ? `0${mins}` : `${mins}`
    return `${hours}:${mm} ${ampm}`
  } catch {
    return undefined
  }
}

function stripAntigravityToolTimestamps(raw: string): string {
  const lines = raw.split(/\r?\n/)
  let idx = 0
  while (
    idx < lines.length &&
    (/^(Created At|Completed At):\s+/i.test(lines[idx]!.trim()) || lines[idx]!.trim().length === 0)
  ) {
    idx += 1
  }
  const cleaned = lines.slice(idx).join("\n").trim()
  return cleaned.length > 0 ? cleaned : raw.trim()
}

function extractBasenameFromPath(raw: string): string | undefined {
  const match = /(?:^|[\s"'`])((?:\/|~\/)[^\s"'`,):]+)/.exec(raw)
  if (!match) return undefined
  const cleaned = match[1]!.replace(/[.,;:]+$/, "")
  const parts = cleaned.split("/").filter((p) => p.length > 0)
  return parts[parts.length - 1]
}

function compactOneLine(raw: string, maxLen = 72): string {
  const single = raw.replace(/\s+/g, " ").trim()
  if (single.length <= maxLen) return single
  return `${single.slice(0, maxLen - 1).trimEnd()}…`
}

export function isSyntheticImportedContextMessage(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.length === 0) return true
  if (trimmed.toLowerCase() === "imported conversation context") return true
  if (
    trimmed.startsWith("The following is a <SYSTEM_MESSAGE>") ||
    trimmed.startsWith("<SYSTEM_MESSAGE>")
  ) {
    return true
  }
  return false
}

export function truncateToolOutputMiddle(raw: string, maxChars = 2_000): string {
  if (raw.length <= maxChars) return raw
  const headChars = Math.min(600, Math.floor(maxChars * 0.3))
  const tailChars = Math.max(200, maxChars - headChars - 40)
  const omitted = raw.length - headChars - tailChars
  return `${raw.slice(0, headChars).trimEnd()}\n… (${omitted} chars omitted) …\n${raw.slice(raw.length - tailChars).trimStart()}`
}

export function summarizeThinkingItem(raw: string): {
  readonly headline: string
  readonly body?: string | undefined
} {
  const cleaned = raw.trim()
  if (!cleaned) return { headline: "Thinking" }
  const boldHeading = /^\*\*([^*\n]{2,100})\*\*/.exec(cleaned)
  if (boldHeading) {
    const headline = boldHeading[1]!.trim()
    const rest = cleaned.slice(boldHeading[0].length).trim()
    return {
      headline,
      ...(rest.length > 0 ? { body: rest } : {})
    }
  }
  const firstLine =
    cleaned
      .split(/\r?\n/)
      .map((l) => l.replace(/^#+\s*/, "").replace(/\*\*/g, "").trim())
      .find((l) => l.length > 0) ?? cleaned
  const headline =
    firstLine.length > 84 ? `${firstLine.slice(0, 83).trimEnd()}…` : firstLine
  return {
    headline,
    ...(cleaned.length > headline.length ? { body: cleaned } : {})
  }
}

export interface CompactToolSummary {
  readonly primary: string
  readonly description?: string | undefined
  readonly cleanOutput?: string | undefined
  readonly language?: string | undefined
  readonly diffAdds?: number | undefined
  readonly diffDels?: number | undefined
  readonly durationMs?: number | undefined
  readonly planChecklist?: ParsedPlanChecklist | undefined
}

export function summarizeToolItem(input: {
  readonly toolName?: string | undefined
  readonly text?: string | undefined
  readonly toolArgs?: string | undefined
  readonly toolOutput?: string | undefined
}): CompactToolSummary {
  const rawName = (input.toolName ?? "").trim()
  const lower = rawName.toLowerCase()
  const rawOutput = (input.toolOutput ?? "").trim()
  const cleanOutput = rawOutput.length > 0 ? stripAntigravityToolTimestamps(rawOutput) : undefined
  const rawArgs = (input.toolArgs ?? "").trim()
  const rawText = (input.text ?? "").trim()

  const isGeneric = lower.length === 0 || lower === "tool" || lower === "result"
  let primary = !isGeneric ? (TOOL_VERB_MAP[lower] ?? rawName) : "Tool"
  let description: string | undefined

  const showingLines = cleanOutput
    ? /^Showing lines\s+(\d+-\d+)(?:\s+of\s+\d+)?/i.exec(cleanOutput)
    : null
  const editMatch = cleanOutput
    ? /^(?:Made\s+(\d+)\s+replacement(?:s)?|Applied\s+(\d+)\s+edit(?:s)?)\b[^\n]*?\bin\s+([^\s\n]+)/i.exec(
        cleanOutput
      )
    : null
  const exitMatch = cleanOutput ? /^Command exited with code\s+(\d+)\./im.exec(cleanOutput) : null
  const bgTaskMatch = cleanOutput
    ? /^Tool is running as a background task/i.test(cleanOutput)
    : false
  const taskStatusMatch = cleanOutput ? /^Status:\s*(\S+)/im.exec(cleanOutput) : null

  if (isGeneric && cleanOutput) {
    if (showingLines) {
      primary = "Read"
      description = `lines ${showingLines[1]}`
    } else if (editMatch) {
      primary = "Edit"
      const count = editMatch[1] ?? editMatch[2] ?? "1"
      const base = editMatch[3]!.split("/").filter(Boolean).pop() ?? editMatch[3]!
      description = `${base} · ${count} edit${count === "1" ? "" : "s"}`
    } else if (/^Created file\b/i.test(cleanOutput)) {
      primary = "Write"
      description = "created file"
    } else if (bgTaskMatch) {
      primary = "Run"
      const descLine = /^Task Description:\s*(.+)$/im.exec(cleanOutput)?.[1]
      description = descLine ? compactOneLine(descLine) : "background task"
    } else if (exitMatch) {
      primary = "Run"
      const code = exitMatch[1]!
      description = code === "0" ? "exit 0" : `exit ${code}`
    } else if (taskStatusMatch) {
      primary = "Task"
      description = taskStatusMatch[1]!.toLowerCase()
    }
  }

  if (!description) {
    if (primary === "Read") {
      const base = extractBasenameFromPath(rawArgs) ?? extractBasenameFromPath(rawText)
      const linesSuffix = showingLines ? `lines ${showingLines[1]}` : undefined
      if (base && linesSuffix) description = `${base} · ${linesSuffix}`
      else if (base) description = base
      else if (linesSuffix) description = linesSuffix
    } else if (primary === "Edit" || primary === "Write") {
      const base =
        (editMatch ? editMatch[3]!.split("/").filter(Boolean).pop() : undefined) ??
        extractBasenameFromPath(rawArgs) ??
        extractBasenameFromPath(rawText)
      if (base && editMatch) {
        const count = editMatch[1] ?? editMatch[2] ?? "1"
        description = `${base} · ${count} edit${count === "1" ? "" : "s"}`
      } else if (base) {
        description = base
      }
    } else if (primary === "Run") {
      if (rawArgs.length > 0) {
        // Strip leading `cd <dir> && ` so the actual command is visible in 1 line
        const strippedCmd = rawArgs.replace(/^cd\s+[^\s;&|]+\s*&&\s*/i, "")
        description = compactOneLine(strippedCmd)
      } else if (exitMatch) {
        description = `exit ${exitMatch[1]}`
      }
    }
  }

  if (!description && rawArgs.length > 0 && rawArgs.toLowerCase() !== lower) {
    description = compactOneLine(rawArgs)
  }
  if (!description && rawText.length > 0 && rawText.toLowerCase() !== lower && rawText.toLowerCase() !== primary.toLowerCase()) {
    description = compactOneLine(rawText)
  }
  if (!description && cleanOutput) {
    const firstLine = cleanOutput
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0)
    if (firstLine) description = compactOneLine(firstLine)
  }

  const diffStatsMatch = cleanOutput
    ? /\(\+(\d+)\/-(\d+)\s+lines?\)/i.exec(cleanOutput)
    : null
  const diffAdds = diffStatsMatch ? Number.parseInt(diffStatsMatch[1]!, 10) : undefined
  const diffDels = diffStatsMatch ? Number.parseInt(diffStatsMatch[2]!, 10) : undefined
  const durationMs = extractAntigravityToolDurationMs(rawOutput)
  const planChecklist = parsePlanChecklistFromTool({
    toolName: rawName,
    toolArgs: rawArgs,
    toolOutput: rawOutput
  })
  if (planChecklist) {
    primary = "Plan"
    description = `${planChecklist.doneCount}/${planChecklist.totalCount} done`
  }

  const language =
    primary === "Run"
      ? "sh"
      : resolveToolOutputLanguage(isGeneric ? undefined : rawName, cleanOutput)

  return {
    primary,
    ...(description ? { description } : {}),
    ...(cleanOutput ? { cleanOutput } : {}),
    ...(language ? { language } : {}),
    ...(diffAdds !== undefined && diffDels !== undefined ? { diffAdds, diffDels } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(planChecklist ? { planChecklist } : {})
  }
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

// ---- GH-15069 Approval / Question / Plan Card Ergonomics ----

export const DEFAULT_APPROVAL_ARGS_MAX_HEIGHT_PX = 180
export const DEFAULT_APPROVAL_ARGS_MAX_CHARS = 1_200

export interface TailAnchoredTruncationResult {
  readonly text: string
  readonly truncated: boolean
  readonly omittedChars: number
  readonly maxHeightPx: number
}

/**
 * Middle-truncates long command/args text anchored to the tail (`fromEnd`)
 * so trailing flags, file paths, and destructive targets remain visible
 * inside a `max-height: 180px` scrollbox.
 */
export function middleTruncateTailAnchored(
  text: string,
  maxChars = DEFAULT_APPROVAL_ARGS_MAX_CHARS,
  tailRatio = 0.65
): TailAnchoredTruncationResult {
  const safeMax = Math.max(64, Math.floor(maxChars))
  if (text.length <= safeMax) {
    return {
      text,
      truncated: false,
      omittedChars: 0,
      maxHeightPx: DEFAULT_APPROVAL_ARGS_MAX_HEIGHT_PX
    }
  }
  const clampedRatio = Math.min(0.85, Math.max(0.5, tailRatio))
  const placeholderReserve = 28
  const budget = Math.max(24, safeMax - placeholderReserve)
  const tailLen = Math.max(16, Math.floor(budget * clampedRatio))
  const headLen = Math.max(8, budget - tailLen)
  const omittedChars = text.length - headLen - tailLen
  const head = text.slice(0, headLen)
  const tail = text.slice(text.length - tailLen)
  return {
    text: `${head}\n… ${omittedChars} chars omitted …\n${tail}`,
    truncated: true,
    omittedChars,
    maxHeightPx: DEFAULT_APPROVAL_ARGS_MAX_HEIGHT_PX
  }
}

export type ApprovalRuleScope = "once" | "workspace"

export interface ApprovalRuleOption {
  readonly scope: ApprovalRuleScope
  readonly label: string
  readonly toolName: string
  readonly rulePattern: string
}

export function buildApprovalRuleOption(
  toolName: string,
  rawArgs: string,
  scope: ApprovalRuleScope
): ApprovalRuleOption {
  const normalizedTool = toolName.trim() || "tool"
  let rulePattern = normalizedTool
  if (scope === "workspace") {
    try {
      const parsed: unknown = JSON.parse(rawArgs)
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>
        const cmd =
          (typeof rec["command"] === "string" ? rec["command"] : undefined) ??
          (typeof rec["CommandLine"] === "string" ? rec["CommandLine"] : undefined)
        if (cmd && cmd.trim().length > 0) {
          const headToken = cmd.trim().split(/\s+/)[0]
          if (headToken) {
            rulePattern = `${normalizedTool}:${headToken}`
          }
        }
      }
    } catch {
      // Keep tool-level workspace pattern
    }
  }
  return {
    scope,
    label: scope === "workspace" ? "Allow in workspace" : "Allow once",
    toolName: normalizedTool,
    rulePattern
  }
}

export function renderPermissionArgsScrollbox<Msg>(
  h: Html.H<Msg>,
  rawArgs: string,
  options?: {
    readonly maxChars?: number | undefined
    readonly maxHeightPx?: number | undefined
    readonly testId?: string | undefined
  }
) {
  const formatted = formatApprovalRawArgs(rawArgs)
  const result = middleTruncateTailAnchored(formatted, options?.maxChars ?? DEFAULT_APPROVAL_ARGS_MAX_CHARS)
  const maxHeightPx = options?.maxHeightPx ?? DEFAULT_APPROVAL_ARGS_MAX_HEIGHT_PX
  return h.pre
    .class("pm-permission-args-scrollbox")
    .attrs({
      "data-testid": options?.testId ?? "permission-args-scrollbox",
      "data-truncated": result.truncated ? "true" : "false",
      "data-omitted-chars": String(result.omittedChars),
      "data-anchor": "fromEnd"
    })
    .style({
      maxHeight: `${maxHeightPx}px`,
      overflowY: "auto",
      overflowX: "auto",
      margin: "0",
      padding: "10px",
      borderRadius: "8px",
      border: "1px solid var(--oa-hairline)",
      background: "var(--oa-void)",
      color: "var(--oa-ink-primary)",
      fontFamily: "var(--oa-font-mono, 'Psionic Mono', monospace)",
      fontSize: "12.5px",
      lineHeight: "18px",
      whiteSpace: "pre-wrap",
      wordBreak: "break-word"
    })
    .children(result.text)
}

export interface QuestionCardCollapseState {
  readonly collapsed: boolean
  readonly currentIndex: number
  readonly selectionsByKey: Readonly<Record<string, ReadonlyArray<string>>>
  readonly otherTextByIndex: Readonly<Record<number, string>>
}

export function createQuestionCardCollapseState(
  initial?: Partial<QuestionCardCollapseState>
): QuestionCardCollapseState {
  return {
    collapsed: initial?.collapsed ?? false,
    currentIndex: Math.max(0, initial?.currentIndex ?? 0),
    selectionsByKey: initial?.selectionsByKey ?? {},
    otherTextByIndex: initial?.otherTextByIndex ?? {}
  }
}

export function toggleQuestionCardCollapsed(
  state: QuestionCardCollapseState
): QuestionCardCollapseState {
  return {
    ...state,
    collapsed: !state.collapsed
  }
}

export function formatQuestionStepHeader(currentIndex: number, total: number): string {
  const safeTotal = Math.max(0, Math.floor(total))
  if (safeTotal === 0) return "0 / 0"
  const clamped = Math.min(Math.max(0, Math.floor(currentIndex)), safeTotal - 1)
  return `${clamped + 1} / ${safeTotal}`
}

export function formatCollapsedQuestionBarLabel(
  currentIndex: number,
  total: number,
  answeredCount: number
): string {
  const step = formatQuestionStepHeader(currentIndex, total)
  if (answeredCount > 0) {
    return `Question ${step} (${answeredCount} answered)`
  }
  return `Question ${step}`
}

export function renderQuestionCardHeader<Msg>(
  h: Html.H<Msg>,
  props: {
    readonly currentIndex: number
    readonly total: number
    readonly collapsed: boolean
    readonly answeredCount?: number | undefined
    readonly onToggleCollapse: Msg
  }
) {
  const stepLabel = formatQuestionStepHeader(props.currentIndex, props.total)
  const titleText = props.collapsed
    ? formatCollapsedQuestionBarLabel(props.currentIndex, props.total, props.answeredCount ?? 0)
    : `Question ${stepLabel}`

  return h.div
    .class(
      props.collapsed
        ? "pm-question-header pm-question-header-collapsed"
        : "pm-question-header"
    )
    .attrs({
      "data-testid": props.collapsed ? "question-collapsed-bar" : "question-step-header",
      "data-collapsed": props.collapsed ? "true" : "false",
      "data-step": stepLabel
    })
    .style({
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "8px",
      minHeight: "40px",
      padding: "6px 10px",
      borderRadius: "8px",
      background: "var(--oa-surface-1)",
      border: "1px solid var(--oa-hairline)"
    })
    .children(
      h.span
        .attrs({
          "data-testid": "question-step-indicator",
          style:
            "font-size:13px;line-height:18px;font-weight:500;color:var(--oa-ink-primary);font-variant-numeric:tabular-nums"
        })
        .children(titleText),
      ArcadeButton(h, {
        key: "question-collapse-toggle",
        preset: "hud",
        size: "sm",
        onClick: props.onToggleCollapse,
        testId: "question-collapse-toggle",
        attrs: {
          "aria-expanded": props.collapsed ? "false" : "true",
          "data-variant": "ghost"
        },
        text: props.collapsed ? "Expand" : "Collapse"
      })
    )
}

export interface PlanMarkdownDownloadMeta {
  readonly filename: string
  readonly content: string
  readonly mimeType: string
}

export function buildPlanMarkdownDownloadMeta(
  planMarkdown: string,
  filename = "plan.md"
): PlanMarkdownDownloadMeta {
  const safeName = filename.trim().endsWith(".md") ? filename.trim() : "plan.md"
  return {
    filename: safeName,
    content: planMarkdown,
    mimeType: "text/markdown;charset=utf-8"
  }
}

export function renderPlanCardActions<Msg>(
  h: Html.H<Msg>,
  props: {
    readonly planMarkdown: string
    readonly copied?: boolean | undefined
    readonly onCopy?: Msg | undefined
    readonly onSavePlan: Msg
  }
) {
  return h.div
    .class("pm-plan-card-actions")
    .attrs({ "data-testid": "plan-card-actions" })
    .style({
      display: "inline-flex",
      alignItems: "center",
      gap: "8px"
    })
    .children(
      ArcadeCopyButton(h, {
        key: "plan-copy-btn",
        text: props.planMarkdown,
        copied: props.copied,
        ariaLabel: "Copy plan markdown",
        onCopy: props.onCopy,
        testId: "plan-copy-btn"
      }),
      ArcadeButton(h, {
        key: "plan-save-md-btn",
        preset: "hud",
        size: "sm",
        onClick: props.onSavePlan,
        testId: "plan-save-md-btn",
        attrs: { "data-variant": "ghost" },
        text: "Save plan.md"
      })
    )
}

export interface ApprovalGateCardSummary {
  readonly effectiveVerdict: "allow" | "prompt" | "block"
  readonly chunkCount: number
  readonly pooledFromStride2k: boolean
  readonly badgeLabel: string | null
}

/**
 * Evaluates incoming remote approval card text/diffs using strided `2,048`-token max-risk
 * pooling (`> 4,096` tokens) and strict `ZL-05` Layer-1 deterministic block dominance.
 */
export function evaluateIncomingApprovalGateBadge(
  commandOrDiff: string,
  zealotSuggestedVerdict: "allow" | "prompt" | "block" = "allow",
  estimatedTokens?: number | undefined
): ApprovalGateCardSummary {
  const layer1 = classifyDeterministicLayer1(commandOrDiff)
  const effectiveVerdict = combineLayer1AndZealotVerdict(layer1, zealotSuggestedVerdict)
  const tokCount = estimatedTokens ?? Math.max(1, Math.ceil(commandOrDiff.length / 4))
  const chunks = computeGateStrideChunkRanges(tokCount)
  return {
    effectiveVerdict,
    chunkCount: chunks.length,
    pooledFromStride2k: chunks.length > 1,
    badgeLabel:
      effectiveVerdict === "block"
        ? "Blocked"
        : effectiveVerdict === "prompt"
          ? "Review risk"
          : null
  }
}
