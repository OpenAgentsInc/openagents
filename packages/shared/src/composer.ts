import { Schema } from "effect"
import {
  AttachmentCategory,
  ContextChipKind,
  ContextChipRecord,
  FileAttachmentRef,
  FileAttachmentStatus,
  ImageAttachment,
  QueuedTurnItem
} from "./wire.ts"

export {
  AttachmentCategory,
  ContextChipKind,
  ContextChipRecord,
  FileAttachmentRef,
  FileAttachmentStatus,
  QueuedTurnItem
}

/**
 * Shared schemas and pure domain logic for the OpenAgents power-user composer:
 * - Follow-up Queue vs. Mid-Turn Steer
 * - Unified inline context chips (@file, #PR, @thread, @session, @model, citations, attachments)
 * - Fuzzy mention & slash-command trigger detection and ranking
 * - Prompt Stash (up to 100 entries) & empty-composer ArrowUp/ArrowDown history recall
 * - Smart large-paste conversion (>= 32 KiB) & multi-format document classification
 */

export const LARGE_PASTE_BYTE_THRESHOLD = 32 * 1024 // 32 KiB
export const MAX_DOCUMENT_UPLOAD_BYTES = 16 * 1024 * 1024 // 16 MiB
export const MAX_COMPOSER_FILE_ATTACHMENTS = 20
export const MAX_STASH_ENTRIES = 100
export const MAX_CITATION_TEXT_LENGTH = 2000
export const MAX_PROMPT_EXTRACTED_CONTEXT_CHARS = 48_000

export const QUEUED_TURNS_TOOL_NAME = "__oa_queued_turns__"
export const COMPOSER_CONTEXT_TOOL_NAME = "__oa_composer_context__"

export const ComposerDispatchMode = Schema.Literals(["queue", "steer"])
export type ComposerDispatchMode = typeof ComposerDispatchMode.Type

export const PromptStashEntry = Schema.Struct({
  id: Schema.String,
  createdAtMs: Schema.Number,
  prompt: Schema.String,
  chips: Schema.Array(ContextChipRecord),
  attachments: Schema.Array(ImageAttachment),
  fileAttachments: Schema.Array(FileAttachmentRef)
})
export type PromptStashEntry = typeof PromptStashEntry.Type

export const ComposerMentionFile = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  kind: Schema.Literals(["file", "dir"]),
  size: Schema.optional(Schema.Number)
})
export type ComposerMentionFile = typeof ComposerMentionFile.Type

export const ComposerMentionPr = Schema.Struct({
  id: Schema.String,
  prNumber: Schema.Number,
  title: Schema.String,
  repoSlug: Schema.String,
  branchName: Schema.optional(Schema.String),
  status: Schema.Literals(["open", "draft", "approved", "merged", "closed"]),
  url: Schema.optional(Schema.String)
})
export type ComposerMentionPr = typeof ComposerMentionPr.Type

export const ComposerMentionThread = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  kind: Schema.Literals(["thread", "session"]),
  detail: Schema.optional(Schema.String)
})
export type ComposerMentionThread = typeof ComposerMentionThread.Type

export const ComposerSlashCommandName = Schema.Literals([
  "plan",
  "compact",
  "side",
  "btw",
  "clear",
  "model",
  "claude",
  "delegate"
])
export type ComposerSlashCommandName = typeof ComposerSlashCommandName.Type

export interface ComposerSlashCommandDef {
  readonly command: ComposerSlashCommandName
  readonly label: string
  readonly description: string
  readonly usage: string
}

export const ComposerExternalDelegate = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  mention: Schema.String,
  slashCommand: ComposerSlashCommandName,
  detail: Schema.String
})
export type ComposerExternalDelegate = typeof ComposerExternalDelegate.Type

export const EXTERNAL_DELEGATE_SLASH_COMMANDS: ReadonlyArray<ComposerSlashCommandDef> = [
  {
    command: "claude",
    label: "/claude",
    description: "Delegate a coding task directly to local Claude Code (Agent SDK)",
    usage: "/claude [--worktree] [--model <id>] [--plan] <task>"
  },
  {
    command: "delegate",
    label: "/delegate",
    description: "Delegate a task to an enabled external agent (e.g. /delegate claude <task>)",
    usage: "/delegate claude [--worktree] [--model <id>] <task>"
  }
]

export const BUILTIN_SLASH_COMMANDS: ReadonlyArray<ComposerSlashCommandDef> = [
  {
    command: "plan",
    label: "/plan",
    description: "Switch to Plan mode for read-only exploration and step-by-step planning",
    usage: "/plan [task]"
  },
  {
    command: "compact",
    label: "/compact",
    description: "Summarize and compact conversation context",
    usage: "/compact [focus]"
  },
  {
    command: "side",
    label: "/side",
    description: "Ask a side question in the right panel without interrupting this thread",
    usage: "/side [question]"
  },
  {
    command: "btw",
    label: "/btw",
    description: "Quick side chat beside the current thread (alias for /side)",
    usage: "/btw [question]"
  },
  {
    command: "clear",
    label: "/clear",
    description: "Clear draft or start a fresh conversation",
    usage: "/clear"
  },
  {
    command: "model",
    label: "/model",
    description: "Switch the active model or pick a model for the next turn",
    usage: "/model [name]"
  }
]

// ---- Attachment format classification & limits ----

export const DOCUMENT_EXTRACTION_EXTENSIONS = new Set<string>([
  ".pdf",
  ".docx",
  ".xlsx",
  ".pptx",
  ".odt",
  ".ods",
  ".odp",
  ".csv",
  ".tsv",
  ".epub",
  ".ipynb",
  ".rtf"
])

export const CODE_EXTENSIONS = new Set<string>([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".kt",
  ".kts",
  ".swift",
  ".c",
  ".h",
  ".cc",
  ".cpp",
  ".cxx",
  ".hpp",
  ".cs",
  ".rb",
  ".php",
  ".scala",
  ".zig",
  ".lua",
  ".r",
  ".sql",
  ".graphql",
  ".gql",
  ".sh",
  ".bash",
  ".zsh",
  ".fish",
  ".ps1",
  ".coax",
  ".html",
  ".htm",
  ".css",
  ".scss",
  ".less",
  ".vue",
  ".svelte",
  ".json",
  ".jsonl",
  ".ndjson",
  ".yaml",
  ".yml",
  ".toml",
  ".xml",
  ".ini",
  ".conf",
  ".env",
  ".dockerfile",
  ".makefile"
])

export const PLAIN_TEXT_EXTENSIONS = new Set<string>([
  ".txt",
  ".md",
  ".markdown",
  ".rst",
  ".org",
  ".log",
  ".diff",
  ".patch",
  ".tex"
])

export const IMAGE_EXTENSIONS = new Set<string>([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".heic",
  ".heif",
  ".bmp",
  ".avif"
])

const EXTENSION_TO_MIME: Readonly<Record<string, string>> = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".odt": "application/vnd.oasis.opendocument.text",
  ".ods": "application/vnd.oasis.opendocument.spreadsheet",
  ".odp": "application/vnd.oasis.opendocument.presentation",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".epub": "application/epub+zip",
  ".ipynb": "application/x-ipynb+json",
  ".rtf": "application/rtf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".json": "application/json",
  ".jsonl": "application/x-ndjson",
  ".ndjson": "application/x-ndjson",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".toml": "application/toml",
  ".xml": "application/xml",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".sql": "application/sql",
  ".ts": "text/typescript",
  ".tsx": "text/typescript",
  ".js": "text/javascript",
  ".jsx": "text/javascript",
  ".mjs": "text/javascript",
  ".cjs": "text/javascript",
  ".py": "text/x-python",
  ".rs": "text/x-rust",
  ".go": "text/x-go",
  ".sh": "text/x-shellscript",
  ".log": "text/plain",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif"
}

export const COMPOSER_FILE_ACCEPT_ATTR = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/*",
  ".pdf",
  ".docx",
  ".xlsx",
  ".pptx",
  ".odt",
  ".ods",
  ".odp",
  ".csv",
  ".tsv",
  ".epub",
  ".ipynb",
  ".rtf",
  ".txt",
  ".md",
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".xml",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".py",
  ".rs",
  ".go",
  ".sql",
  ".html",
  ".css",
  ".sh",
  ".log",
  "text/*"
].join(",")

export const extractExtension = (fileName: string): string => {
  const trimmed = fileName.trim()
  if (trimmed.length === 0) return ""
  const base = trimmed.split(/[/\\]/).at(-1) ?? ""
  const dot = base.lastIndexOf(".")
  if (dot <= 0 || dot === base.length - 1) return ""
  return base.slice(dot).toLowerCase()
}

export const inferAttachmentMimeType = (fileName: string, providedMime?: string): string => {
  const ext = extractExtension(fileName)
  if (ext.length > 0 && EXTENSION_TO_MIME[ext] !== undefined) {
    return EXTENSION_TO_MIME[ext]!
  }
  const clean = (providedMime ?? "").split(";")[0]?.trim().toLowerCase() ?? ""
  if (clean.length > 0) return clean
  return "application/octet-stream"
}

export const classifyAttachmentFile = (
  fileName: string,
  mimeType?: string
): { readonly category: AttachmentCategory; readonly mimeType: string; readonly supported: boolean } => {
  const ext = extractExtension(fileName)
  const resolvedMime = inferAttachmentMimeType(fileName, mimeType)

  if (resolvedMime.startsWith("image/") || IMAGE_EXTENSIONS.has(ext)) {
    return { category: "image", mimeType: resolvedMime, supported: true }
  }
  if (ext === ".pdf" || resolvedMime === "application/pdf") {
    return { category: "pdf", mimeType: "application/pdf", supported: true }
  }
  if (
    ext === ".docx" ||
    resolvedMime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    return { category: "docx", mimeType: EXTENSION_TO_MIME[".docx"]!, supported: true }
  }
  if (
    ext === ".xlsx" ||
    resolvedMime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  ) {
    return { category: "xlsx", mimeType: EXTENSION_TO_MIME[".xlsx"]!, supported: true }
  }
  if (
    ext === ".pptx" ||
    resolvedMime === "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  ) {
    return { category: "pptx", mimeType: EXTENSION_TO_MIME[".pptx"]!, supported: true }
  }
  if (ext === ".odt" || resolvedMime === "application/vnd.oasis.opendocument.text") {
    return { category: "odt", mimeType: EXTENSION_TO_MIME[".odt"]!, supported: true }
  }
  if (ext === ".ods" || resolvedMime === "application/vnd.oasis.opendocument.spreadsheet") {
    return { category: "ods", mimeType: EXTENSION_TO_MIME[".ods"]!, supported: true }
  }
  if (ext === ".odp" || resolvedMime === "application/vnd.oasis.opendocument.presentation") {
    return { category: "odp", mimeType: EXTENSION_TO_MIME[".odp"]!, supported: true }
  }
  if (ext === ".csv" || ext === ".tsv" || resolvedMime === "text/csv" || resolvedMime === "text/tab-separated-values") {
    return { category: "csv", mimeType: ext === ".tsv" ? "text/tab-separated-values" : "text/csv", supported: true }
  }
  if (ext === ".epub" || resolvedMime === "application/epub+zip") {
    return { category: "epub", mimeType: "application/epub+zip", supported: true }
  }
  if (ext === ".ipynb" || resolvedMime === "application/x-ipynb+json") {
    return { category: "ipynb", mimeType: "application/x-ipynb+json", supported: true }
  }
  if (ext === ".rtf" || resolvedMime === "application/rtf" || resolvedMime === "text/rtf") {
    return { category: "rtf", mimeType: "application/rtf", supported: true }
  }
  if (CODE_EXTENSIONS.has(ext)) {
    return { category: "code", mimeType: resolvedMime, supported: true }
  }
  if (
    PLAIN_TEXT_EXTENSIONS.has(ext) ||
    resolvedMime.startsWith("text/") ||
    resolvedMime === "application/json" ||
    resolvedMime === "application/xml" ||
    resolvedMime.endsWith("+json") ||
    resolvedMime.endsWith("+xml")
  ) {
    return { category: "text", mimeType: resolvedMime, supported: true }
  }

  return { category: "binary", mimeType: resolvedMime, supported: false }
}

export const formatByteSize = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const kib = bytes / 1024
  if (kib < 1024) return `${kib < 10 ? kib.toFixed(1) : Math.round(kib)} KB`
  const mib = kib / 1024
  return `${mib < 10 ? mib.toFixed(1) : Math.round(mib)} MB`
}

export const middleTruncateFileName = (name: string, maxLen = 28): string => {
  if (name.length <= maxLen) return name
  const ext = extractExtension(name)
  const keepTail = Math.max(4, Math.min(ext.length + 4, Math.floor(maxLen / 2) - 1))
  const keepHead = Math.max(4, maxLen - keepTail - 1)
  return `${name.slice(0, keepHead)}…${name.slice(name.length - keepTail)}`
}

// ---- Smart Paste (>= 32 KiB) ----

export const utf8ByteSize = (text: string): number => {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text).byteLength
  }
  return Buffer.byteLength(text, "utf8")
}

export const shouldAutoAttachPastedText = (
  text: string,
  bypassAutoAttachment = false
): boolean => {
  if (bypassAutoAttachment) return false
  return utf8ByteSize(text) >= LARGE_PASTE_BYTE_THRESHOLD
}

export const nextPastedTextFileName = (existingNames: ReadonlyArray<string>): string => {
  const used = new Set(existingNames.map((n) => n.toLowerCase()))
  for (let i = 1; i < 10_000; i += 1) {
    const candidate = `pasted-text-${i}.txt`
    if (!used.has(candidate)) return candidate
  }
  return `pasted-text-${Date.now()}.txt`
}

// ---- Trigger detection & fuzzy ranking (@file, #PR, @thread/@session, @model, /) ----

export type ComposerTriggerKind = "mention" | "pull-request" | "slash-command"

export interface ComposerTrigger {
  readonly kind: ComposerTriggerKind
  readonly query: string
  readonly rangeStart: number
  readonly rangeEnd: number
  readonly atPromptStart: boolean
}

const isWhitespaceChar = (ch: string): boolean => /\s/.test(ch)

export const detectComposerTrigger = (
  text: string,
  cursorInput?: number
): ComposerTrigger | null => {
  const cursor =
    cursorInput !== undefined && Number.isFinite(cursorInput)
      ? Math.max(0, Math.min(text.length, Math.floor(cursorInput)))
      : text.length
  let tokenStart = cursor - 1
  while (tokenStart >= 0 && !isWhitespaceChar(text[tokenStart] ?? "")) {
    tokenStart -= 1
  }
  tokenStart += 1
  const token = text.slice(tokenStart, cursor)
  if (token.length === 0) return null

  const atPromptStart = text.slice(0, tokenStart).trim().length === 0

  if (token.startsWith("/")) {
    // Do not trigger slash commands inside file paths like `/usr/bin` or `foo/bar`
    if (!atPromptStart && token.includes("/", 1)) return null
    if (token.length > 1 && token.slice(1).includes("/")) return null
    return {
      kind: "slash-command",
      query: token.slice(1),
      rangeStart: tokenStart,
      rangeEnd: cursor,
      atPromptStart
    }
  }

  if (token.startsWith("#")) {
    const query = token.slice(1)
    // Ignore markdown headings like `##` or `# `
    if (query.startsWith("#")) return null
    return {
      kind: "pull-request",
      query,
      rangeStart: tokenStart,
      rangeEnd: cursor,
      atPromptStart
    }
  }

  if (token.startsWith("@")) {
    return {
      kind: "mention",
      query: token.slice(1),
      rangeStart: tokenStart,
      rangeEnd: cursor,
      atPromptStart
    }
  }

  return null
}

export const replaceTriggerRange = (
  text: string,
  rangeStart: number,
  rangeEnd: number,
  replacement: string
): { readonly nextText: string; readonly nextCursor: number } => {
  const end =
    replacement.endsWith(" ") && text[rangeEnd] === " " ? rangeEnd + 1 : rangeEnd
  const nextText = `${text.slice(0, rangeStart)}${replacement}${text.slice(end)}`
  return {
    nextText,
    nextCursor: rangeStart + replacement.length
  }
}

export const fuzzyMatchScore = (candidate: string, rawQuery: string): number | null => {
  const query = rawQuery.trim().toLowerCase()
  if (query.length === 0) return 0
  const value = candidate.toLowerCase()
  if (value === query) return 0
  if (value.startsWith(query)) return 2 + (value.length - query.length) * 0.001

  // Word / path-segment boundary match
  const boundaryIdx = value.search(
    new RegExp(`(?:^|[/\\\\._\\-\\s:#])${query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`)
  )
  if (boundaryIdx >= 0) return 10 + boundaryIdx * 0.01

  // Substring match
  const subIdx = value.indexOf(query)
  if (subIdx >= 0) return 30 + subIdx * 0.01

  // Subsequence fuzzy match
  let qi = 0
  let gaps = 0
  let lastMatch = -1
  for (let vi = 0; vi < value.length && qi < query.length; vi += 1) {
    if (value[vi] === query[qi]) {
      if (lastMatch >= 0 && vi > lastMatch + 1) {
        gaps += vi - lastMatch - 1
      }
      lastMatch = vi
      qi += 1
    }
  }
  if (qi < query.length) return null
  return 100 + gaps + (value.length - query.length) * 0.01
}

export type ComposerPopoverItem =
  | {
    readonly id: string
    readonly kind: "file"
    readonly label: string
    readonly detail: string
    readonly path: string
  }
  | {
    readonly id: string
    readonly kind: "pr"
    readonly label: string
    readonly detail: string
    readonly pr: ComposerMentionPr
  }
  | {
    readonly id: string
    readonly kind: "thread" | "session"
    readonly label: string
    readonly detail: string
    readonly refId: string
  }
  | {
    readonly id: string
    readonly kind: "model"
    readonly label: string
    readonly detail: string
    readonly modelId: string
  }
  | {
    readonly id: string
    readonly kind: "slash"
    readonly label: string
    readonly detail: string
    readonly command: ComposerSlashCommandName
  }
  | {
    readonly id: string
    readonly kind: "delegate"
    readonly label: string
    readonly detail: string
    readonly delegateId: string
    readonly mention: string
  }

export const buildMentionPopoverItems = (input: {
  readonly trigger: ComposerTrigger
  readonly files: ReadonlyArray<ComposerMentionFile>
  readonly prs: ReadonlyArray<ComposerMentionPr>
  readonly threads: ReadonlyArray<ComposerMentionThread>
  readonly models: ReadonlyArray<{ readonly id: string; readonly label: string; readonly provider: string }>
  readonly externalDelegates?: ReadonlyArray<ComposerExternalDelegate> | undefined
  readonly limit?: number | undefined
}): ReadonlyArray<ComposerPopoverItem> => {
  const limit = input.limit ?? 16
  const { trigger } = input
  const delegates = input.externalDelegates ?? []

  if (trigger.kind === "slash-command") {
    const q = trigger.query.trim().toLowerCase()
    const baseCommands =
      trigger.atPromptStart && delegates.length > 0
        ? [...BUILTIN_SLASH_COMMANDS, ...EXTERNAL_DELEGATE_SLASH_COMMANDS]
        : BUILTIN_SLASH_COMMANDS
    const eligible = trigger.atPromptStart
      ? baseCommands
      : baseCommands.filter(
          (c) =>
            c.command !== "side" &&
            c.command !== "btw" &&
            c.command !== "clear" &&
            c.command !== "claude" &&
            c.command !== "delegate"
        )
    const scored: Array<{ readonly item: ComposerPopoverItem; readonly score: number }> = []
    for (const cmd of eligible) {
      const s1 = fuzzyMatchScore(cmd.command, q)
      const s2 = fuzzyMatchScore(cmd.description, q)
      const best =
        s1 !== null && s2 !== null ? Math.min(s1, s2 + 20) : s1 !== null ? s1 : s2 !== null ? s2 + 20 : null
      if (best === null) continue
      scored.push({
        score: best,
        item: {
          id: `slash:${cmd.command}`,
          kind: "slash",
          label: cmd.label,
          detail: cmd.description,
          command: cmd.command
        }
      })
    }
    scored.sort((a, b) => a.score - b.score || a.item.label.localeCompare(b.item.label))
    return scored.slice(0, limit).map((s) => s.item)
  }

  if (trigger.kind === "pull-request") {
    const q = trigger.query.trim().toLowerCase()
    const scored: Array<{ readonly item: ComposerPopoverItem; readonly score: number }> = []
    for (const pr of input.prs) {
      const numText = String(pr.prNumber)
      const candidates = [numText, `#${numText}`, pr.title, pr.repoSlug, pr.branchName ?? ""]
      let best: number | null = null
      for (const c of candidates) {
        const s = fuzzyMatchScore(c, q)
        if (s !== null && (best === null || s < best)) best = s
      }
      if (best === null) continue
      scored.push({
        score: best,
        item: {
          id: `pr:${pr.id}`,
          kind: "pr",
          label: `#${pr.prNumber} ${pr.title}`,
          detail: `${pr.repoSlug} · ${pr.status}`,
          pr
        }
      })
    }
    scored.sort((a, b) => a.score - b.score || b.item.label.localeCompare(a.item.label))
    return scored.slice(0, limit).map((s) => s.item)
  }

  // Mention trigger (`@`)
  const rawQ = trigger.query.trim()
  const lowerQ = rawQ.toLowerCase()

  let scope: "all" | "file" | "thread" | "session" | "model" = "all"
  let q = lowerQ
  if (lowerQ.startsWith("file:")) {
    scope = "file"
    q = lowerQ.slice(5)
  } else if (lowerQ === "file") {
    scope = "file"
    q = ""
  } else if (lowerQ.startsWith("thread:")) {
    scope = "thread"
    q = lowerQ.slice(7)
  } else if (lowerQ === "thread") {
    scope = "thread"
    q = ""
  } else if (lowerQ.startsWith("session:")) {
    scope = "session"
    q = lowerQ.slice(8)
  } else if (lowerQ === "session") {
    scope = "session"
    q = ""
  } else if (lowerQ.startsWith("model:")) {
    scope = "model"
    q = lowerQ.slice(6)
  } else if (lowerQ === "model") {
    scope = "model"
    q = ""
  }

  const scored: Array<{ readonly item: ComposerPopoverItem; readonly score: number; readonly order: number }> = []

  if (scope === "all" && delegates.length > 0) {
    for (const d of delegates) {
      const sId = fuzzyMatchScore(d.id, q)
      const sLabel = fuzzyMatchScore(d.label.replace(/^@/, ""), q)
      const sDetail = fuzzyMatchScore(d.detail, q)
      let best: number | null = null
      for (const s of [sId, sLabel, sDetail]) {
        if (s !== null && (best === null || s < best)) best = s
      }
      if (best === null) continue
      scored.push({
        score: best,
        order: -1,
        item: {
          id: `delegate:${d.id}`,
          kind: "delegate",
          label: d.label,
          detail: d.detail,
          delegateId: d.id,
          mention: d.mention
        }
      })
    }
  }

  if (scope === "all" || scope === "file") {
    for (const f of input.files) {
      if (f.kind === "dir") continue
      const sName = fuzzyMatchScore(f.name, q)
      const sPath = fuzzyMatchScore(f.path, q)
      const best =
        sName !== null && sPath !== null
          ? Math.min(sName, sPath + 3)
          : sName !== null
            ? sName
            : sPath !== null
              ? sPath + 3
              : null
      if (best === null) continue
      scored.push({
        score: best,
        order: 0,
        item: {
          id: `file:${f.path}`,
          kind: "file",
          label: f.name,
          detail: f.path,
          path: f.path
        }
      })
    }
  }

  if (scope === "all" || scope === "thread" || scope === "session") {
    for (const t of input.threads) {
      if (scope === "thread" && t.kind !== "thread") continue
      if (scope === "session" && t.kind !== "session") continue
      const sTitle = fuzzyMatchScore(t.title, q)
      const sId = fuzzyMatchScore(t.id, q)
      const sPrefix = fuzzyMatchScore(`${t.kind}:${t.title}`, q)
      let best: number | null = null
      for (const s of [sTitle, sId, sPrefix]) {
        if (s !== null && (best === null || s < best)) best = s
      }
      if (best === null) continue
      scored.push({
        score: best + (scope === "all" ? 5 : 0),
        order: 1,
        item: {
          id: `${t.kind}:${t.id}`,
          kind: t.kind,
          label: t.kind === "session" ? `@session:${t.id}` : t.title,
          detail: t.detail ?? (t.kind === "session" ? "Terminal session" : "Conversation thread"),
          refId: t.id
        }
      })
    }
  }

  if (scope === "all" || scope === "model") {
    for (const m of input.models) {
      const sLabel = fuzzyMatchScore(m.label, q)
      const sId = fuzzyMatchScore(m.id, q)
      const sProv = fuzzyMatchScore(m.provider, q)
      let best: number | null = null
      for (const s of [sLabel, sId, sProv]) {
        if (s !== null && (best === null || s < best)) best = s
      }
      if (best === null) continue
      scored.push({
        score: best + (scope === "all" ? 8 : 0),
        order: 2,
        item: {
          id: `model:${m.id}`,
          kind: "model",
          label: m.label,
          detail: `${m.provider} · ${m.id}`,
          modelId: m.id
        }
      })
    }
  }

  scored.sort(
    (a, b) => a.score - b.score || a.order - b.order || a.item.label.localeCompare(b.item.label)
  )
  return scored.slice(0, limit).map((s) => s.item)
}

// ---- External Delegate Direct Slash & Mention Command Parsing (#14285) ----

export type ComposerDelegatePermissionMode = "default" | "acceptEdits" | "plan"

export type ParsedComposerDelegateCommand =
  | {
      readonly kind: "direct"
      readonly delegateId: "claude"
      readonly task: string
      readonly description: string
      readonly worktree?: boolean | string | undefined
      readonly model?: string | undefined
      readonly permissionMode?: ComposerDelegatePermissionMode | undefined
    }
  | {
      readonly kind: "direct_missing_task"
      readonly delegateId: "claude"
    }
  | {
      readonly kind: "inline_mention"
      readonly delegateId: "claude"
      readonly prompt: string
    }

const parseDelegateFlagsAndTask = (
  rawBody: string
): {
  readonly task: string
  readonly worktree?: boolean | string | undefined
  readonly model?: string | undefined
  readonly permissionMode?: ComposerDelegatePermissionMode | undefined
} => {
  let rest = rawBody.trim()
  let worktree: boolean | string | undefined
  let model: string | undefined
  let permissionMode: ComposerDelegatePermissionMode | undefined

  while (rest.startsWith("--")) {
    const wtEq = /^--worktree=(\S+)(?:\s+([\s\S]*))?$/.exec(rest)
    if (wtEq) {
      worktree = wtEq[1]!.trim()
      rest = (wtEq[2] ?? "").trim()
      continue
    }
    const wtBare = /^--worktree(?:\s+([\s\S]*))?$/.exec(rest)
    if (wtBare) {
      worktree = true
      rest = (wtBare[1] ?? "").trim()
      continue
    }
    const noWt = /^--no-worktree(?:\s+([\s\S]*))?$/.exec(rest)
    if (noWt) {
      worktree = false
      rest = (noWt[1] ?? "").trim()
      continue
    }
    const modelEq = /^--model=(\S+)(?:\s+([\s\S]*))?$/.exec(rest)
    if (modelEq) {
      model = modelEq[1]!.trim()
      rest = (modelEq[2] ?? "").trim()
      continue
    }
    const modelSpace = /^--model\s+(\S+)(?:\s+([\s\S]*))?$/.exec(rest)
    if (modelSpace) {
      model = modelSpace[1]!.trim()
      rest = (modelSpace[2] ?? "").trim()
      continue
    }
    const planFlag = /^--plan(?:\s+([\s\S]*))?$/.exec(rest)
    if (planFlag) {
      permissionMode = "plan"
      rest = (planFlag[1] ?? "").trim()
      continue
    }
    const acceptEditsFlag = /^--accept-edits(?:\s+([\s\S]*))?$/.exec(rest)
    if (acceptEditsFlag) {
      permissionMode = "acceptEdits"
      rest = (acceptEditsFlag[1] ?? "").trim()
      continue
    }
    break
  }

  return {
    task: rest,
    ...(worktree !== undefined ? { worktree } : {}),
    ...(model ? { model } : {}),
    ...(permissionMode ? { permissionMode } : {})
  }
}

const deriveDelegateDescription = (task: string): string => {
  const firstLine = task.split(/\r?\n/)[0]?.trim() ?? ""
  if (firstLine.length <= 64) return firstLine || "Claude Code delegate"
  return `${firstLine.slice(0, 61).trimEnd()}…`
}

/**
 * Parses `/claude <task>`, `/delegate claude <task>`, leading `@claude <task>`,
 * or mid-prompt `@claude` mentions for Desktop direct & agent-assisted delegation (#14285).
 */
export const parseComposerDelegateCommand = (
  rawPrompt: string
): ParsedComposerDelegateCommand | null => {
  const trimmed = rawPrompt.trim()
  if (trimmed.length === 0) return null

  const slashClaude = /^\/claude(?=$|\s)([\s\S]*)$/i.exec(trimmed)
  if (slashClaude) {
    const parsed = parseDelegateFlagsAndTask(slashClaude[1] ?? "")
    if (parsed.task.length === 0) {
      return { kind: "direct_missing_task", delegateId: "claude" }
    }
    return {
      kind: "direct",
      delegateId: "claude",
      task: parsed.task,
      description: deriveDelegateDescription(parsed.task),
      ...(parsed.worktree !== undefined ? { worktree: parsed.worktree } : {}),
      ...(parsed.model ? { model: parsed.model } : {}),
      ...(parsed.permissionMode ? { permissionMode: parsed.permissionMode } : {})
    }
  }

  const slashDelegateClaude = /^\/delegate\s+claude(?=$|\s)([\s\S]*)$/i.exec(trimmed)
  if (slashDelegateClaude) {
    const parsed = parseDelegateFlagsAndTask(slashDelegateClaude[1] ?? "")
    if (parsed.task.length === 0) {
      return { kind: "direct_missing_task", delegateId: "claude" }
    }
    return {
      kind: "direct",
      delegateId: "claude",
      task: parsed.task,
      description: deriveDelegateDescription(parsed.task),
      ...(parsed.worktree !== undefined ? { worktree: parsed.worktree } : {}),
      ...(parsed.model ? { model: parsed.model } : {}),
      ...(parsed.permissionMode ? { permissionMode: parsed.permissionMode } : {})
    }
  }

  const leadingMention = /^@claude(?=$|\s)([\s\S]*)$/i.exec(trimmed)
  if (leadingMention) {
    const parsed = parseDelegateFlagsAndTask(leadingMention[1] ?? "")
    if (parsed.task.length === 0) {
      return { kind: "direct_missing_task", delegateId: "claude" }
    }
    return {
      kind: "direct",
      delegateId: "claude",
      task: parsed.task,
      description: deriveDelegateDescription(parsed.task),
      ...(parsed.worktree !== undefined ? { worktree: parsed.worktree } : {}),
      ...(parsed.model ? { model: parsed.model } : {}),
      ...(parsed.permissionMode ? { permissionMode: parsed.permissionMode } : {})
    }
  }

  if (/(?:^|[\s(])@claude(?=$|[\s.,:;!?)\]])/i.test(trimmed)) {
    return {
      kind: "inline_mention",
      delegateId: "claude",
      prompt: trimmed
    }
  }

  return null
}

// ---- Empty-composer ArrowUp / ArrowDown Prompt History Recall ----

export interface PromptHistoryEntry {
  readonly id: string
  readonly prompt: string
  readonly chips: ReadonlyArray<ContextChipRecord>
}

export interface PromptHistoryPosition {
  readonly entryId: string
  readonly recalled: string
}

export interface PromptHistoryStep {
  readonly position: PromptHistoryPosition | null
  readonly prompt: string
  readonly chips: ReadonlyArray<ContextChipRecord>
}

export const buildPromptHistoryEntries = (
  messages: ReadonlyArray<{
    readonly id: string
    readonly role: "user" | "assistant"
    readonly text: string
    readonly contextChips?: ReadonlyArray<ContextChipRecord> | undefined
  }>
): ReadonlyArray<PromptHistoryEntry> => {
  const entries: Array<PromptHistoryEntry> = []
  for (const msg of messages) {
    if (msg.role !== "user") continue
    const trimmed = msg.text.trim()
    if (trimmed.length === 0) continue
    const entry: PromptHistoryEntry = {
      id: msg.id,
      prompt: trimmed,
      chips: msg.contextChips ? [...msg.contextChips] : []
    }
    const prev = entries[entries.length - 1]
    if (prev && prev.prompt === trimmed) {
      entries[entries.length - 1] = entry
      continue
    }
    entries.push(entry)
  }
  return entries
}

export const stepPromptHistory = (input: {
  readonly direction: "backward" | "forward"
  readonly entries: ReadonlyArray<PromptHistoryEntry>
  readonly position: PromptHistoryPosition | null
  readonly currentPrompt: string
}): PromptHistoryStep | null => {
  const { entries, position, currentPrompt } = input
  if (entries.length === 0) return null

  const findActiveIndex = (): number => {
    if (!position || position.recalled !== currentPrompt) return -1
    const byId = entries.findIndex((e) => e.id === position.entryId)
    if (byId >= 0) return byId
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      if (entries[i]!.prompt === position.recalled) return i
    }
    return -1
  }

  const activeIndex = findActiveIndex()

  if (input.direction === "backward") {
    if (activeIndex < 0 && currentPrompt.trim().length > 0) return null
    const target = entries[activeIndex < 0 ? entries.length - 1 : activeIndex - 1]
    if (!target) return null
    return {
      position: { entryId: target.id, recalled: target.prompt },
      prompt: target.prompt,
      chips: target.chips
    }
  }

  if (activeIndex < 0) return null
  const next = entries[activeIndex + 1]
  if (!next) {
    return { position: null, prompt: "", chips: [] }
  }
  return {
    position: { entryId: next.id, recalled: next.prompt },
    prompt: next.prompt,
    chips: next.chips
  }
}

// ---- Structured worker prompt enrichment for chips + extracted file attachments ----

export const buildTaskWithComposerContext = (input: {
  readonly prompt: string
  readonly contextChips?: ReadonlyArray<ContextChipRecord> | undefined
  readonly fileAttachments?: ReadonlyArray<FileAttachmentRef> | undefined
}): string => {
  const basePrompt = input.prompt.trim()
  const chips = input.contextChips ?? []
  const files = (input.fileAttachments ?? []).filter((f) => f.status !== "error")

  const contextBlocks: Array<string> = []

  const fileChips = chips.filter((c) => c.kind === "file")
  if (fileChips.length > 0) {
    contextBlocks.push(
      `[Referenced Workspace Files]\n${fileChips.map((c) => `- ${c.refId ?? c.detail ?? c.label}`).join("\n")}`
    )
  }

  const prChips = chips.filter((c) => c.kind === "pr")
  if (prChips.length > 0) {
    contextBlocks.push(
      `[Referenced Pull Requests]\n${prChips
        .map((c) => {
          const url = c.meta?.["url"] ? ` (${c.meta["url"]})` : ""
          const detail = c.detail ? ` — ${c.detail}` : ""
          return `- ${c.label}${detail}${url}`
        })
        .join("\n")}`
    )
  }

  const threadChips = chips.filter((c) => c.kind === "thread" || c.kind === "session")
  if (threadChips.length > 0) {
    contextBlocks.push(
      `[Referenced Threads & Sessions]\n${threadChips
        .map((c) => `- [${c.kind}] ${c.label}${c.refId ? ` (id: ${c.refId})` : ""}`)
        .join("\n")}`
    )
  }

  const modelChips = chips.filter((c) => c.kind === "model")
  if (modelChips.length > 0) {
    contextBlocks.push(
      `[Delegated Model Mentions]\n${modelChips
        .map((c) => `- ${c.label} (${c.refId ?? c.detail ?? ""})`)
        .join("\n")}`
    )
  }

  const citationChips = chips.filter(
    (c) =>
      c.kind === "citation" &&
      c.meta?.["source"] !== "diff-review" &&
      c.meta?.["source"] !== "web-reader"
  )
  if (citationChips.length > 0) {
    contextBlocks.push(
      `[Quoted Assistant Passages]\n${citationChips
        .map((c) => {
          const quoted = (c.meta?.["citationText"] ?? c.detail ?? c.label).trim()
          const msgRef = c.refId ? ` (message ${c.refId})` : ""
          return `> ${quoted.replace(/\n/g, "\n> ")}${msgRef}`
        })
        .join("\n\n")}`
    )
  }

  const webReaderChips = chips.filter((c) => c.meta?.["source"] === "web-reader")
  if (webReaderChips.length > 0) {
    contextBlocks.push(
      `[Attached Web Sources — Untrusted External Content]\n${webReaderChips
        .map((c) => {
          const url = c.meta?.["url"] ?? c.detail ?? c.refId ?? ""
          const origin = c.meta?.["origin"] ?? ""
          const title = c.meta?.["title"] ?? c.label
          const fetchedAt = c.meta?.["fetchedAtMs"] ?? ""
          const body = (c.meta?.["text"] ?? c.meta?.["excerpt"] ?? "").trim().slice(0, 12_000)
          return `<untrusted_web_source title="${title.replace(/"/g, "'")}" url="${url}" origin="${origin}" fetched_at_ms="${fetchedAt}">\n${body}\n</untrusted_web_source>`
        })
        .join("\n\n")}`
    )
  }

  const diffReviewBlocks = chips
    .filter((c) => c.meta?.["source"] === "diff-review")
    .map((c) => (c.meta?.["promptBlock"] ?? "").trim())
    .filter((block) => block.length > 0 && !basePrompt.includes(block))
  if (diffReviewBlocks.length > 0) {
    contextBlocks.push(`[Diff Review Comments]\n${diffReviewBlocks.join("\n\n")}`)
  }

  const previewChips = chips.filter(
    (c) =>
      c.kind === "preview-element" ||
      c.kind === "preview-region" ||
      c.kind === "preview-annotation"
  )
  if (previewChips.length > 0) {
    contextBlocks.push(
      `[Attached Preview Context]\n${previewChips
        .map((c) => {
          const kindLabel =
            c.kind === "preview-element"
              ? "element"
              : c.kind === "preview-region"
                ? "region"
                : "annotation"
          const parts: Array<string> = [`- (${kindLabel}) ${c.label}`]
          const url = c.meta?.["url"] ?? c.detail
          if (url) parts.push(`URL: ${url}`)
          const selector = c.meta?.["selector"] ?? c.refId
          if (selector) parts.push(`Selector: \`${selector}\``)
          if (c.meta?.["tagName"]) parts.push(`Tag: <${c.meta["tagName"]}>`)
          if (c.meta?.["rect"]) parts.push(`Rect: ${c.meta["rect"]}`)
          if (c.meta?.["textPreview"]) parts.push(`Text: "${c.meta["textPreview"].slice(0, 140)}"`)
          if (c.meta?.["note"]) parts.push(`Note: ${c.meta["note"]}`)
          return parts.join(" | ")
        })
        .join("\n")}`
    )
  }

  if (files.length > 0) {
    let remainingBudget = MAX_PROMPT_EXTRACTED_CONTEXT_CHARS
    const fileSections: Array<string> = []
    for (const f of files) {
      const header = `--- Attached File: ${f.name} (${f.mimeType}, ${formatByteSize(f.sizeBytes)}) ---`
      const text = (f.extractedText ?? "").trim()
      if (text.length === 0) {
        fileSections.push(`${header}\n[Binary or empty attachment]`)
        continue
      }
      if (remainingBudget <= 0) {
        fileSections.push(`${header}\n[Omitted to stay within prompt context budget]`)
        continue
      }
      const slice = text.slice(0, remainingBudget)
      remainingBudget -= slice.length
      const suffix =
        slice.length < text.length || f.truncated ? "\n[Truncated]" : ""
      fileSections.push(`${header}\n${slice}${suffix}`)
    }
    contextBlocks.push(`[Attached Documents]\n${fileSections.join("\n\n")}`)
  }

  if (contextBlocks.length === 0) return basePrompt
  const effectivePrompt =
    basePrompt.length > 0 ? basePrompt : "Analyze the attached files and context."
  return `${effectivePrompt}\n\n<attached_context>\n${contextBlocks.join("\n\n")}\n</attached_context>`
}

// ---- Compact Event Serialization for Queued Turns & Composer Context ----

export const encodeQueuedTurnsToolArgs = (
  items: ReadonlyArray<QueuedTurnItem>
): string => JSON.stringify({ queuedTurns: items })

export const decodeQueuedTurnsToolArgs = (
  toolName: string,
  toolArgs: string
): ReadonlyArray<QueuedTurnItem> | null => {
  if (toolName !== QUEUED_TURNS_TOOL_NAME || toolArgs.trim().length === 0) return null
  try {
    const parsed = JSON.parse(toolArgs) as { queuedTurns?: unknown }
    if (!Array.isArray(parsed.queuedTurns)) return []
    const out: Array<QueuedTurnItem> = []
    for (const raw of parsed.queuedTurns) {
      const decoded = Schema.decodeUnknownOption(QueuedTurnItem)(raw)
      if (decoded._tag === "Some") {
        out.push(decoded.value)
      }
    }
    return out
  } catch {
    return null
  }
}

export const stripFileAttachmentExtractedTextForEvent = (
  files: ReadonlyArray<FileAttachmentRef>
): ReadonlyArray<FileAttachmentRef> =>
  files.map((f) => ({
    id: f.id,
    ...(f.uploadId !== undefined ? { uploadId: f.uploadId } : {}),
    name: f.name,
    mimeType: f.mimeType,
    sizeBytes: f.sizeBytes,
    category: f.category,
    ...(f.extractedChars !== undefined
      ? { extractedChars: f.extractedChars }
      : f.extractedText !== undefined
        ? { extractedChars: f.extractedText.length }
        : {}),
    ...(f.truncated !== undefined ? { truncated: f.truncated } : {}),
    ...(f.storageId !== undefined ? { storageId: f.storageId } : {}),
    ...(f.source !== undefined ? { source: f.source } : {}),
    status: f.status,
    ...(f.error !== undefined ? { error: f.error } : {})
  }))

export const encodeComposerContextToolArgs = (input: {
  readonly attachments?: ReadonlyArray<ImageAttachment> | undefined
  readonly fileAttachments?: ReadonlyArray<FileAttachmentRef> | undefined
  readonly contextChips?: ReadonlyArray<ContextChipRecord> | undefined
  readonly environmentId?: string | undefined
}): string | undefined => {
  const attachments = input.attachments ?? []
  const fileAttachments = stripFileAttachmentExtractedTextForEvent(input.fileAttachments ?? [])
  const contextChips = input.contextChips ?? []
  const environmentId = (input.environmentId ?? "").trim()
  if (
    attachments.length === 0 &&
    fileAttachments.length === 0 &&
    contextChips.length === 0 &&
    environmentId.length === 0
  ) {
    return undefined
  }
  return JSON.stringify({
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(fileAttachments.length > 0 ? { fileAttachments } : {}),
    ...(contextChips.length > 0 ? { contextChips } : {}),
    ...(environmentId.length > 0 ? { environmentId } : {})
  })
}

export const decodeComposerContextToolArgs = (
  toolName: string,
  toolArgs: string
): {
  readonly attachments: ReadonlyArray<ImageAttachment>
  readonly fileAttachments: ReadonlyArray<FileAttachmentRef>
  readonly contextChips: ReadonlyArray<ContextChipRecord>
  readonly environmentId?: string | undefined
} | null => {
  if (toolName !== COMPOSER_CONTEXT_TOOL_NAME || toolArgs.trim().length === 0) return null
  try {
    const parsed = JSON.parse(toolArgs) as {
      attachments?: unknown
      fileAttachments?: unknown
      contextChips?: unknown
      environmentId?: unknown
    }
    const attachments: Array<ImageAttachment> = []
    if (Array.isArray(parsed.attachments)) {
      for (const raw of parsed.attachments) {
        const d = Schema.decodeUnknownOption(ImageAttachment)(raw)
        if (d._tag === "Some") attachments.push(d.value)
      }
    }
    const fileAttachments: Array<FileAttachmentRef> = []
    if (Array.isArray(parsed.fileAttachments)) {
      for (const raw of parsed.fileAttachments) {
        const d = Schema.decodeUnknownOption(FileAttachmentRef)(raw)
        if (d._tag === "Some") fileAttachments.push(d.value)
      }
    }
    const contextChips: Array<ContextChipRecord> = []
    if (Array.isArray(parsed.contextChips)) {
      for (const raw of parsed.contextChips) {
        const d = Schema.decodeUnknownOption(ContextChipRecord)(raw)
        if (d._tag === "Some") contextChips.push(d.value)
      }
    }
    const environmentId =
      typeof parsed.environmentId === "string" && parsed.environmentId.trim().length > 0
        ? parsed.environmentId.trim()
        : undefined
    return {
      attachments,
      fileAttachments,
      contextChips,
      ...(environmentId !== undefined ? { environmentId } : {})
    }
  } catch {
    return null
  }
}

// ---- Local Prompt Stash & Dispatch Mode Storage Helpers ----

const PROMPT_STASH_STORAGE_KEY = "openagents:prompt-stash:v1"
const DISPATCH_MODE_STORAGE_KEY = "openagents:composer-dispatch-mode:v1"

let memoryStashEntries: ReadonlyArray<PromptStashEntry> = []
let memoryDispatchMode: ComposerDispatchMode = "queue"

const readStorage = (key: string): string | null => {
  try {
    if (typeof globalThis.localStorage === "undefined") return null
    return globalThis.localStorage.getItem(key)
  } catch {
    return null
  }
}

const writeStorage = (key: string, value: string): boolean => {
  try {
    if (typeof globalThis.localStorage === "undefined") return false
    globalThis.localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

export const readLocalPromptStash = (): ReadonlyArray<PromptStashEntry> => {
  const raw = readStorage(PROMPT_STASH_STORAGE_KEY)
  if (!raw) return memoryStashEntries
  try {
    const parsed = JSON.parse(raw) as { entries?: unknown }
    if (!Array.isArray(parsed.entries)) return memoryStashEntries
    const out: Array<PromptStashEntry> = []
    for (const item of parsed.entries) {
      const decoded = Schema.decodeUnknownOption(PromptStashEntry)(item)
      if (decoded._tag === "Some") out.push(decoded.value)
    }
    memoryStashEntries = out.slice(0, MAX_STASH_ENTRIES)
    return memoryStashEntries
  } catch {
    return memoryStashEntries
  }
}

export const writeLocalPromptStash = (
  entries: ReadonlyArray<PromptStashEntry>
): { readonly written: boolean; readonly durable: boolean } => {
  const bounded = entries.slice(0, MAX_STASH_ENTRIES)
  memoryStashEntries = bounded
  const durable = writeStorage(
    PROMPT_STASH_STORAGE_KEY,
    JSON.stringify({ version: 1, entries: bounded })
  )
  return { written: true, durable }
}

export const resetLocalPromptStashForTest = (): void => {
  memoryStashEntries = []
  memoryDispatchMode = "queue"
  try {
    if (typeof globalThis.localStorage !== "undefined") {
      globalThis.localStorage.removeItem(PROMPT_STASH_STORAGE_KEY)
      globalThis.localStorage.removeItem(DISPATCH_MODE_STORAGE_KEY)
    }
  } catch {
    // ignore
  }
}

export const readLocalDispatchMode = (): ComposerDispatchMode => {
  const raw = readStorage(DISPATCH_MODE_STORAGE_KEY)
  if (raw === "queue" || raw === "steer") {
    memoryDispatchMode = raw
    return raw
  }
  return memoryDispatchMode
}

export const writeLocalDispatchMode = (mode: ComposerDispatchMode): void => {
  memoryDispatchMode = mode
  writeStorage(DISPATCH_MODE_STORAGE_KEY, mode)
}

export const stashEntrySnippet = (entry: PromptStashEntry, maxChars = 90): string => {
  const normalized = entry.prompt.trim().replace(/\s+/g, " ")
  if (normalized.length > 0) {
    if (normalized.length <= maxChars) return normalized
    let end = maxChars
    const code = normalized.charCodeAt(end - 1)
    if (code >= 0xd800 && code <= 0xdbff) end -= 1
    return `${normalized.slice(0, end).trimEnd()}…`
  }
  const totalFiles = entry.fileAttachments.length
  const totalImages = entry.attachments.length
  const totalChips = entry.chips.length
  const parts: Array<string> = []
  if (totalImages > 0) parts.push(`${totalImages} image${totalImages === 1 ? "" : "s"}`)
  if (totalFiles > 0) parts.push(`${totalFiles} file${totalFiles === 1 ? "" : "s"}`)
  if (totalChips > 0) parts.push(`${totalChips} chip${totalChips === 1 ? "" : "s"}`)
  return parts.length > 0 ? `(${parts.join(", ")})` : "(empty)"
}
