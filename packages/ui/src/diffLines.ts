// Firm reason: 6 (Approved packages/ui TypeScript Effect v4 unified & split diff line parsers extracted from DiffView.ts #14345).

export interface ParsedDiffLine {
  readonly kind: "hunk" | "add" | "del" | "ctx" | "meta"
  readonly oldNum: number | null
  readonly newNum: number | null
  readonly text: string
}

export interface SplitDiffRow {
  readonly kind: "hunk" | "meta" | "pair"
  readonly text?: string | undefined
  readonly left: ParsedDiffLine | null
  readonly right: ParsedDiffLine | null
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

/**
 * Parses a unified git patch into structured diff lines while stripping raw git
 * header boilerplate (`diff --git`, `index`, `--- a/...`, `+++ b/...`, file mode
 * lines, rename headers) so rendered diff cards stay focused on actual hunks.
 */
export const parseUnifiedDiffLines = (patch: string): ReadonlyArray<ParsedDiffLine> => {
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
  return out
}

/**
 * Middle-truncates long workspace file paths so the basename/filename is ALWAYS
 * visible (e.g. `deploy/sandbox/cloudbuild-canary.yaml` -> `deploy/…/cloudbuild-canary.yaml`).
 */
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

/**
 * Aligns unified diff lines into side-by-side split rows, pairing adjacent
 * deletion and addition runs cleanly for split-pane review.
 */
export const buildSplitDiffRows = (patch: string): ReadonlyArray<SplitDiffRow> => {
  const lines = parseUnifiedDiffLines(patch)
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
