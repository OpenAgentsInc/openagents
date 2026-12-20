// Firm reason: 6 (Approved packages/ui TypeScript Effect v4 unified & split diff line parsers + Myers <0.4 word diff).

export const WORD_DIFF_MAX_EDIT_RATIO = 0.4
const DEFAULT_MAX_WORD_MYERS_EDITS = 512
const WORD_DIFF_MAX_LINE_CHARS = 2_000

export interface WordDiffSpan {
  readonly start: number
  readonly end: number
  readonly text: string
}

export interface WordDiffSegment {
  readonly text: string
  readonly changed: boolean
}

export interface WordDiffEditOp<T> {
  readonly kind: "equal" | "del" | "add"
  readonly value: T
}

export interface WordLevelDiffResult {
  readonly applied: boolean
  readonly editRatio: number
  readonly oldSegments: ReadonlyArray<WordDiffSegment>
  readonly newSegments: ReadonlyArray<WordDiffSegment>
  readonly removedSpans: ReadonlyArray<WordDiffSpan>
  readonly addedSpans: ReadonlyArray<WordDiffSpan>
}

export interface ParsedDiffLine {
  readonly kind: "hunk" | "add" | "del" | "ctx" | "meta"
  readonly oldNum: number | null
  readonly newNum: number | null
  readonly text: string
  readonly addedSpans?: ReadonlyArray<WordDiffSpan> | undefined
  readonly removedSpans?: ReadonlyArray<WordDiffSpan> | undefined
  readonly wordSegments?: ReadonlyArray<WordDiffSegment> | undefined
}

export interface SplitDiffRow {
  readonly kind: "hunk" | "meta" | "pair"
  readonly text?: string | undefined
  readonly left: ParsedDiffLine | null
  readonly right: ParsedDiffLine | null
}

const WORD_TOKEN_RE = /[A-Za-z0-9_$]+|\s+|[^\sA-Za-z0-9_$]/g

export const tokenizeForWordDiff = (line: string): ReadonlyArray<string> =>
  line.length === 0 ? [] : (line.match(WORD_TOKEN_RE) ?? [line])

export function computeMyersWordDiff<T>(
  oldItems: ReadonlyArray<T>,
  newItems: ReadonlyArray<T>,
  maxEdits = DEFAULT_MAX_WORD_MYERS_EDITS
): ReadonlyArray<WordDiffEditOp<T>> {
  let prefix = 0
  while (
    prefix < oldItems.length &&
    prefix < newItems.length &&
    oldItems[prefix] === newItems[prefix]
  ) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < oldItems.length - prefix &&
    suffix < newItems.length - prefix &&
    oldItems[oldItems.length - 1 - suffix] === newItems[newItems.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const ops: Array<WordDiffEditOp<T>> = []
  for (let i = 0; i < prefix; i += 1) {
    ops.push({ kind: "equal", value: oldItems[i]! })
  }
  const aMid = oldItems.slice(prefix, oldItems.length - suffix)
  const bMid = newItems.slice(prefix, newItems.length - suffix)
  const n = aMid.length
  const m = bMid.length

  if (n === 0 && m > 0) {
    for (let j = 0; j < m; j += 1) ops.push({ kind: "add", value: bMid[j]! })
  } else if (m === 0 && n > 0) {
    for (let i = 0; i < n; i += 1) ops.push({ kind: "del", value: aMid[i]! })
  } else if (n > 0 && m > 0) {
    const maxD = Math.min(n + m, Math.max(16, maxEdits))
    const offset = maxD
    const v = new Int32Array(2 * maxD + 1)
    const trace: Array<Int32Array> = []
    let foundD = -1
    for (let d = 0; d <= maxD; d += 1) {
      for (let k = -d; k <= d; k += 2) {
        const down = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)
        let x = down ? v[offset + k + 1]! : v[offset + k - 1]! + 1
        let y = x - k
        while (x < n && y < m && aMid[x] === bMid[y]) {
          x += 1
          y += 1
        }
        v[offset + k] = x
        if (x >= n && y >= m) {
          foundD = d
          break
        }
      }
      if (foundD >= 0) break
      trace.push(v.subarray(offset - d, offset + d + 1).slice())
    }
    if (foundD < 0) {
      for (let i = 0; i < n; i += 1) ops.push({ kind: "del", value: aMid[i]! })
      for (let j = 0; j < m; j += 1) ops.push({ kind: "add", value: bMid[j]! })
    } else {
      const rev: Array<WordDiffEditOp<T>> = []
      let x = n
      let y = m
      for (let step = foundD; step > 0; step -= 1) {
        const prevD = step - 1
        const slice = trace[prevD]!
        const k = x - y
        const down = k === -step || (k !== step && slice[k - 1 + prevD]! < slice[k + 1 + prevD]!)
        const prevK = down ? k + 1 : k - 1
        const prevX = slice[prevK + prevD]!
        const prevY = prevX - prevK
        while (x > prevX && y > prevY) {
          x -= 1
          y -= 1
          rev.push({ kind: "equal", value: aMid[x]! })
        }
        if (down) {
          y -= 1
          rev.push({ kind: "add", value: bMid[y]! })
        } else {
          x -= 1
          rev.push({ kind: "del", value: aMid[x]! })
        }
      }
      while (x > 0 && y > 0) {
        x -= 1
        y -= 1
        rev.push({ kind: "equal", value: aMid[x]! })
      }
      rev.reverse()
      ops.push(...rev)
    }
  }

  for (let s = 0; s < suffix; s += 1) {
    ops.push({ kind: "equal", value: oldItems[oldItems.length - suffix + s]! })
  }
  return ops
}

const coalesceWordSegments = (
  raw: ReadonlyArray<WordDiffSegment>
): ReadonlyArray<WordDiffSegment> => {
  const merged: Array<WordDiffSegment> = []
  for (const seg of raw) {
    if (!seg.text) continue
    const prev = merged[merged.length - 1]
    if (prev && prev.changed === seg.changed) {
      merged[merged.length - 1] = { text: prev.text + seg.text, changed: seg.changed }
    } else {
      merged.push(seg)
    }
  }
  return merged
}

const segmentsToSpans = (
  segments: ReadonlyArray<WordDiffSegment>
): ReadonlyArray<WordDiffSpan> => {
  const spans: Array<WordDiffSpan> = []
  let offset = 0
  for (const seg of segments) {
    const end = offset + seg.text.length
    if (seg.changed && seg.text.length > 0) {
      spans.push({ start: offset, end, text: seg.text })
    }
    offset = end
  }
  return spans
}

export const computeWordLevelDiff = (
  oldLine: string,
  newLine: string,
  maxEditRatio = WORD_DIFF_MAX_EDIT_RATIO
): WordLevelDiffResult => {
  const fallbackOld = oldLine.length > 0 ? [{ text: oldLine, changed: false }] : []
  const fallbackNew = newLine.length > 0 ? [{ text: newLine, changed: false }] : []
  if (
    oldLine === newLine ||
    oldLine.length + newLine.length === 0 ||
    oldLine.length > WORD_DIFF_MAX_LINE_CHARS ||
    newLine.length > WORD_DIFF_MAX_LINE_CHARS
  ) {
    return {
      applied: false,
      editRatio: 0,
      oldSegments: fallbackOld,
      newSegments: fallbackNew,
      removedSpans: [],
      addedSpans: []
    }
  }

  const rawOld: Array<WordDiffSegment> = []
  const rawNew: Array<WordDiffSegment> = []
  let changedChars = 0
  for (const op of computeMyersWordDiff(
    tokenizeForWordDiff(oldLine),
    tokenizeForWordDiff(newLine)
  )) {
    if (op.kind === "equal") {
      rawOld.push({ text: op.value, changed: false })
      rawNew.push({ text: op.value, changed: false })
    } else if (op.kind === "del") {
      rawOld.push({ text: op.value, changed: true })
      changedChars += op.value.length
    } else {
      rawNew.push({ text: op.value, changed: true })
      changedChars += op.value.length
    }
  }

  const editRatio = changedChars / (oldLine.length + newLine.length)
  const applied = changedChars > 0 && editRatio < maxEditRatio
  if (!applied) {
    return {
      applied: false,
      editRatio,
      oldSegments: fallbackOld,
      newSegments: fallbackNew,
      removedSpans: [],
      addedSpans: []
    }
  }

  const oldSegments = coalesceWordSegments(rawOld)
  const newSegments = coalesceWordSegments(rawNew)
  return {
    applied: true,
    editRatio,
    oldSegments,
    newSegments,
    removedSpans: segmentsToSpans(oldSegments),
    addedSpans: segmentsToSpans(newSegments)
  }
}

const isGitHeaderBoilerplate = (raw: string): boolean =>
  raw.startsWith("diff --git ") ||
  raw.startsWith("index ") ||
  raw.startsWith("--- ") ||
  raw.startsWith("+++ ") ||
  raw === "---" ||
  raw === "+++" ||
  raw.startsWith("new file mode ") ||
  raw.startsWith("deleted file mode ") ||
  raw.startsWith("old mode ") ||
  raw.startsWith("new mode ") ||
  raw.startsWith("similarity index ") ||
  raw.startsWith("dissimilarity index ") ||
  raw.startsWith("rename from ") ||
  raw.startsWith("rename to ") ||
  raw.startsWith("copy from ") ||
  raw.startsWith("copy to ")

const attachIntraLineWordSpans = (
  lines: Array<ParsedDiffLine>,
  maxEditRatio = WORD_DIFF_MAX_EDIT_RATIO
): ReadonlyArray<ParsedDiffLine> => {
  let idx = 0
  while (idx < lines.length) {
    if (lines[idx]!.kind !== "del") {
      idx += 1
      continue
    }
    const delStart = idx
    while (idx < lines.length && lines[idx]!.kind === "del") idx += 1
    const delEnd = idx
    const addStart = idx
    while (idx < lines.length && lines[idx]!.kind === "add") idx += 1
    const pairs = Math.min(delEnd - delStart, idx - addStart)
    for (let p = 0; p < pairs; p += 1) {
      const delLine = lines[delStart + p]!
      const addLine = lines[addStart + p]!
      const delBody = delLine.text.startsWith("-") ? delLine.text.slice(1) : delLine.text
      const addBody = addLine.text.startsWith("+") ? addLine.text.slice(1) : addLine.text
      const wd = computeWordLevelDiff(delBody, addBody, maxEditRatio)
      if (wd.applied) {
        lines[delStart + p] = {
          ...delLine,
          removedSpans: wd.removedSpans,
          wordSegments: wd.oldSegments
        }
        lines[addStart + p] = {
          ...addLine,
          addedSpans: wd.addedSpans,
          wordSegments: wd.newSegments
        }
      }
    }
  }
  return lines
}

export const parseUnifiedDiffLines = (
  patch: string,
  options?: { readonly maxWordEditRatio?: number | undefined }
): ReadonlyArray<ParsedDiffLine> => {
  const out: Array<ParsedDiffLine> = []
  let oldLine = 0
  let newLine = 0
  let inHunk = false
  for (const raw of patch.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      inHunk = false
      continue
    }
    if (raw.startsWith("@@")) {
      const m = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
      if (m) {
        oldLine = Number(m[1])
        newLine = Number(m[2])
      }
      inHunk = true
      out.push({ kind: "hunk", oldNum: null, newNum: null, text: raw })
    } else if (!inHunk && isGitHeaderBoilerplate(raw)) {
      continue
    } else if (raw.startsWith("\\ ")) {
      out.push({ kind: "meta", oldNum: null, newNum: null, text: raw })
    } else if (raw.startsWith("+")) {
      inHunk = true
      out.push({ kind: "add", oldNum: null, newNum: newLine, text: raw })
      newLine += 1
    } else if (raw.startsWith("-")) {
      inHunk = true
      out.push({ kind: "del", oldNum: oldLine, newNum: null, text: raw })
      oldLine += 1
    } else if (raw.length > 0) {
      inHunk = true
      out.push({ kind: "ctx", oldNum: oldLine, newNum: newLine, text: raw })
      oldLine += 1
      newLine += 1
    }
  }
  return attachIntraLineWordSpans(out, options?.maxWordEditRatio ?? WORD_DIFF_MAX_EDIT_RATIO)
}

export const middleTruncateFilePath = (filePath: string, maxLength = 34): string => {
  const normalized = filePath.replace(/\\/g, "/").trim()
  if (normalized.length <= maxLength) return normalized
  const parts = normalized.split("/").filter((part) => part.length > 0)
  if (parts.length <= 1) return normalized
  const basename = parts[parts.length - 1]!
  const first = parts[0]!
  if (parts.length >= 3) {
    const firstAndBase = `${first}/…/${basename}`
    if (firstAndBase.length <= maxLength) {
      return firstAndBase
    }
  }
  const ellipsisBase = `…/${basename}`
  if (parts.length === 2) {
    const budgetForFirst = maxLength - basename.length - 2
    if (budgetForFirst >= 3) {
      return `${first.slice(0, budgetForFirst)}…/${basename}`
    }
  }
  return ellipsisBase
}

export const buildSplitDiffRowsFromLines = (
  lines: ReadonlyArray<ParsedDiffLine>
): ReadonlyArray<SplitDiffRow> => {
  const rows: Array<SplitDiffRow> = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (line.kind === "hunk" || line.kind === "meta") {
      rows.push({ kind: line.kind, text: line.text, left: null, right: null })
      i += 1
      continue
    }
    if (line.kind === "ctx") {
      rows.push({ kind: "pair", left: line, right: line })
      i += 1
      continue
    }
    const dels: Array<ParsedDiffLine> = []
    const adds: Array<ParsedDiffLine> = []
    while (i < lines.length && lines[i]!.kind === "del") {
      dels.push(lines[i]!)
      i += 1
    }
    while (i < lines.length && lines[i]!.kind === "add") {
      adds.push(lines[i]!)
      i += 1
    }
    const maxLen = Math.max(dels.length, adds.length)
    for (let k = 0; k < maxLen; k += 1) {
      rows.push({
        kind: "pair",
        left: dels[k] ?? null,
        right: adds[k] ?? null
      })
    }
  }
  return rows
}

export const buildSplitDiffRows = (patch: string): ReadonlyArray<SplitDiffRow> =>
  buildSplitDiffRowsFromLines(parseUnifiedDiffLines(patch))
