/**
 * Pinned `ContextNotes` rolling session scratchpad (`OMP-02` / `#14885`).
 *
 * Persisted as a versioned `{ type: "context_notes", version: 1, text, updatedAt }`
 * entry in session JSONL (`<= 16_384` UTF-8 bytes) and rendered inside `<context_notes>`
 * across every manual, auto, mid-turn, model-switch, and reactive overflow compaction
 * boundary so the active goal, worktree/branch, verified commands, and checklist
 * can never be lost to compaction amnesia.
 */
import { byteBoundary } from "@openagentsinc/agent/tools/workspaceTools.ts"

export const MAX_CONTEXT_NOTES_BYTES = 16_384
export const CONTEXT_NOTES_VERSION = 1 as const
export const CONTEXT_NOTES_OPEN_TAG = "<context_notes"
export const CONTEXT_NOTES_CLOSE_TAG = "</context_notes>"

const WORKING_FACTS_HEADING = "## Working Facts"
const MAX_VERIFIED_COMMANDS = 8
const MAX_ACTIVE_ISSUES = 8
const MAX_TASK_SUMMARY_CHARS = 320

const VERIFIED_COMMAND_RE =
  /\b(?:pnpm|npm|bun|npx|vitest|pytest|cargo|coax|tsc|tsgo|tsrs|go\s+test|make|cmake|ctest|git\s+(?:status|diff|log|rev-parse|worktree|branch|push|commit)|check|test|verify|build|lint)\b/i

export interface ContextNotesEntry {
  readonly version: typeof CONTEXT_NOTES_VERSION
  readonly text: string
  readonly updatedAt: string
}

export interface ContextNotesRecord extends ContextNotesEntry {
  readonly type: "context_notes"
}

export interface ContextNotesTodoSummary {
  readonly id: string
  readonly content: string
  readonly status: "pending" | "in_progress" | "completed" | "cancelled"
}

export interface ContextNotesAutoFacts {
  readonly activeWorktreePath?: string | undefined
  readonly activeBranch?: string | undefined
  readonly activeIssueNumbers?: ReadonlyArray<string> | undefined
  readonly activeTaskSummary?: string | undefined
  readonly verifiedCommands?: ReadonlyArray<string> | undefined
  readonly pendingTodos?: ReadonlyArray<ContextNotesTodoSummary> | undefined
}

const CONTEXT_NOTES_BLOCK_RE = /<context_notes\b[^>]*>[\s\S]*?<\/context_notes>/g

/**
 * Strip all `<context_notes ...>...</context_notes>` blocks from `content`, or replace the
 * first occurrence with `replacementBlock` (removing any duplicate blocks).
 */
export function replaceContextNotesBlocks(
  content: string,
  replacementBlock?: string
): string {
  if (!content.includes(CONTEXT_NOTES_OPEN_TAG)) return content
  let replaced = false
  const out = content.replace(CONTEXT_NOTES_BLOCK_RE, () => {
    if (!replaced && replacementBlock && replacementBlock.trim().length > 0) {
      replaced = true
      return replacementBlock.trim()
    }
    return ""
  })
  return out.replace(/\n{3,}/g, "\n\n").trim()
}

export function capContextNotesUtf8(text: string, maxBytes = MAX_CONTEXT_NOTES_BYTES): string {
  if (maxBytes <= 0 || text.length === 0) return ""
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text
  const suffix = "\n…[context_notes capped]"
  const suffixBytes = Buffer.byteLength(suffix, "utf8")
  if (maxBytes <= suffixBytes + 16) {
    return text.slice(0, byteBoundary(text, maxBytes))
  }
  const budget = maxBytes - suffixBytes
  return `${text.slice(0, byteBoundary(text, budget)).trimEnd()}${suffix}`
}

function extractIssueRefs(text: string): ReadonlyArray<string> {
  const matches = text.match(/#\d{2,7}\b/g)
  if (!matches) return []
  const seen = new Set<string>()
  for (const m of matches) {
    seen.add(m)
    if (seen.size >= MAX_ACTIVE_ISSUES) break
  }
  return [...seen]
}

function stripLeadingXmlReminders(raw: string): string {
  let text = raw.trim()
  const wrapperTags = [
    "system-reminder",
    "task_notifications",
    "task-notification",
    "hook_context",
    "session_start_hook_context",
    "background-result",
    "thinking_cap_carry_forward"
  ]
  while (text.length > 0) {
    let stripped = false
    for (const tag of wrapperTags) {
      if (
        text.startsWith(`<${tag}>`) ||
        text.startsWith(`<${tag} `) ||
        text.startsWith(`<${tag}\n`)
      ) {
        const closeTag = `</${tag}>`
        const closeIdx = text.indexOf(closeTag)
        if (closeIdx >= 0) {
          text = text.slice(closeIdx + closeTag.length).trim()
          stripped = true
          break
        }
      }
    }
    if (!stripped) break
  }
  return text
}

function splitPersistedContextNotesText(rawText: string): {
  readonly pinnedText: string
  readonly facts: {
    activeWorktreePath?: string
    activeBranch?: string
    activeIssueNumbers: Array<string>
    activeTaskSummary?: string
    verifiedCommands: Array<string>
  }
} {
  const trimmed = rawText.trim()
  const markerIdx = trimmed.indexOf(WORKING_FACTS_HEADING)
  const pinnedText = (markerIdx >= 0 ? trimmed.slice(0, markerIdx) : trimmed).trim()
  const factsBody = markerIdx >= 0 ? trimmed.slice(markerIdx + WORKING_FACTS_HEADING.length) : ""

  let activeWorktreePath: string | undefined
  let activeBranch: string | undefined
  let activeTaskSummary: string | undefined
  const activeIssueNumbers: Array<string> = []
  const verifiedCommands: Array<string> = []
  let inVerifiedSection = false

  for (const rawLine of factsBody.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    if (line.startsWith("- Worktree:")) {
      inVerifiedSection = false
      const rest = line.slice("- Worktree:".length).trim()
      const branchMatch = /^(.+?)\s+\(branch:\s*([^)]+)\)$/.exec(rest)
      if (branchMatch?.[1]) {
        activeWorktreePath = branchMatch[1].trim()
        if (branchMatch[2]) activeBranch = branchMatch[2].trim()
      } else if (rest.length > 0) {
        activeWorktreePath = rest
      }
      continue
    }
    if (line.startsWith("- Branch:")) {
      inVerifiedSection = false
      const b = line.slice("- Branch:".length).trim()
      if (b.length > 0) activeBranch = b
      continue
    }
    if (line.startsWith("- Issues:")) {
      inVerifiedSection = false
      for (const issue of extractIssueRefs(line)) {
        if (!activeIssueNumbers.includes(issue)) activeIssueNumbers.push(issue)
      }
      continue
    }
    if (line.startsWith("- Active objective:")) {
      inVerifiedSection = false
      const obj = line.slice("- Active objective:".length).trim()
      if (obj.length > 0) activeTaskSummary = obj
      continue
    }
    if (line.startsWith("- Verified commands:")) {
      inVerifiedSection = true
      continue
    }
    if (line.startsWith("- Pending todos:")) {
      inVerifiedSection = false
      continue
    }
    if (inVerifiedSection && line.startsWith("- `") && line.endsWith("`")) {
      const cmd = line.slice(3, -1).trim()
      if (cmd.length > 0 && !verifiedCommands.includes(cmd)) {
        verifiedCommands.push(cmd)
      }
    }
  }

  return {
    pinnedText,
    facts: {
      ...(activeWorktreePath !== undefined ? { activeWorktreePath } : {}),
      ...(activeBranch !== undefined ? { activeBranch } : {}),
      activeIssueNumbers,
      ...(activeTaskSummary !== undefined ? { activeTaskSummary } : {}),
      verifiedCommands
    }
  }
}

export interface ContextNotesStoreOptions {
  readonly initialText?: string | undefined
  readonly updatedAt?: string | undefined
  readonly onPersist?: ((entry: ContextNotesEntry) => void) | undefined
}

export class ContextNotesStore {
  private pinnedText = ""
  private activeWorktreePath: string | undefined
  private activeBranch: string | undefined
  private activeIssueNumbers: Array<string> = []
  private activeTaskSummary: string | undefined
  private verifiedCommands: Array<string> = []
  private pendingTodos: Array<ContextNotesTodoSummary> = []
  private pinnedRevision = 0
  private renderedPinnedRevision = 0
  private updatedAt: string
  private lastPersistedSerialized = ""
  private onPersist: ((entry: ContextNotesEntry) => void) | undefined

  constructor(options: ContextNotesStoreOptions = {}) {
    this.updatedAt = options.updatedAt ?? new Date().toISOString()
    this.onPersist = options.onPersist
    if (options.initialText && options.initialText.trim().length > 0) {
      this.restore({
        version: CONTEXT_NOTES_VERSION,
        text: options.initialText,
        updatedAt: this.updatedAt
      })
    }
  }

  setPersistCallback(cb: ((entry: ContextNotesEntry) => void) | undefined): void {
    this.onPersist = cb
  }

  hasPinnedNotes(): boolean {
    return this.pinnedText.trim().length > 0
  }

  hasDurableFacts(): boolean {
    return (
      this.hasPinnedNotes() ||
      this.activeWorktreePath !== undefined ||
      this.activeBranch !== undefined ||
      this.activeIssueNumbers.length > 0 ||
      this.verifiedCommands.length > 0
    )
  }

  getPinnedText(): string {
    return this.pinnedText
  }

  getUpdatedAt(): string {
    return this.updatedAt
  }

  hasUnrenderedPinnedUpdate(): boolean {
    return this.hasPinnedNotes() && this.pinnedRevision > this.renderedPinnedRevision
  }

  markPinnedNotesRendered(): void {
    this.renderedPinnedRevision = this.pinnedRevision
  }

  setNotes(text: string): ContextNotesEntry {
    const cleaned = text.trim()
    this.pinnedText = capContextNotesUtf8(cleaned, MAX_CONTEXT_NOTES_BYTES - 512)
    this.pinnedRevision += 1
    this.updatedAt = new Date().toISOString()
    return this.persistNow()
  }

  appendNote(note: string): ContextNotesEntry {
    const cleaned = note.trim()
    if (cleaned.length === 0) {
      return this.toEntry()
    }
    const bullet = cleaned.startsWith("- ") || cleaned.startsWith("* ") ? cleaned : `- ${cleaned}`
    const combined =
      this.pinnedText.trim().length > 0 ? `${this.pinnedText.trimEnd()}\n${bullet}` : bullet
    const maxPinnedBytes = MAX_CONTEXT_NOTES_BYTES - 512
    if (Buffer.byteLength(combined, "utf8") <= maxPinnedBytes) {
      this.pinnedText = combined
    } else {
      // Drop oldest lines first so rolling notes stay within budget while keeping newest items
      const lines = combined.split("\n")
      while (lines.length > 1 && Buffer.byteLength(lines.join("\n"), "utf8") > maxPinnedBytes) {
        lines.shift()
      }
      this.pinnedText = capContextNotesUtf8(lines.join("\n"), maxPinnedBytes)
    }
    this.pinnedRevision += 1
    this.updatedAt = new Date().toISOString()
    return this.persistNow()
  }

  clearNotes(): ContextNotesEntry {
    this.pinnedText = ""
    this.pinnedRevision += 1
    this.updatedAt = new Date().toISOString()
    return this.persistNow()
  }

  resetAll(): void {
    this.pinnedText = ""
    this.pinnedRevision = 0
    this.renderedPinnedRevision = 0
    this.activeWorktreePath = undefined
    this.activeBranch = undefined
    this.activeIssueNumbers = []
    this.activeTaskSummary = undefined
    this.verifiedCommands = []
    this.pendingTodos = []
    this.lastPersistedSerialized = ""
    this.updatedAt = new Date().toISOString()
  }

  restore(
    entry:
      | {
          readonly version?: number | undefined
          readonly text: string
          readonly updatedAt?: string | undefined
        }
      | undefined
  ): void {
    if (!entry) {
      this.resetAll()
      return
    }
    const parsed = splitPersistedContextNotesText(entry.text)
    this.pinnedText = capContextNotesUtf8(parsed.pinnedText, MAX_CONTEXT_NOTES_BYTES - 512)
    this.pinnedRevision = this.pinnedText.length > 0 ? 1 : 0
    this.renderedPinnedRevision = 0
    this.activeWorktreePath = parsed.facts.activeWorktreePath
    this.activeBranch = parsed.facts.activeBranch
    this.activeIssueNumbers = [...parsed.facts.activeIssueNumbers]
    this.activeTaskSummary = parsed.facts.activeTaskSummary
    this.verifiedCommands = [...parsed.facts.verifiedCommands]
    this.updatedAt = entry.updatedAt ?? new Date().toISOString()
    this.lastPersistedSerialized = entry.text
  }

  observeUserPrompt(rawPrompt: string): void {
    const clean = stripLeadingXmlReminders(rawPrompt)
    if (
      clean.length === 0 ||
      clean.startsWith("<compacted_context") ||
      clean.startsWith("<post_compaction_restoration") ||
      clean.startsWith("<mid_turn_compacted_ledger") ||
      clean.startsWith(CONTEXT_NOTES_OPEN_TAG) ||
      clean.startsWith("Earlier rounds compacted")
    ) {
      return
    }
    const issues = extractIssueRefs(clean)
    for (const issue of issues) {
      if (!this.activeIssueNumbers.includes(issue)) {
        this.activeIssueNumbers.push(issue)
        if (this.activeIssueNumbers.length > MAX_ACTIVE_ISSUES) {
          this.activeIssueNumbers.shift()
        }
      }
    }
    const oneLine = clean.replace(/\s+/g, " ").trim().slice(0, MAX_TASK_SUMMARY_CHARS)
    if (oneLine.length > 0) {
      this.activeTaskSummary = oneLine
      this.updatedAt = new Date().toISOString()
    }
  }

  observeWorktree(worktreePath: string | undefined, branch?: string | undefined): void {
    const cleanPath = worktreePath?.trim()
    const cleanBranch = branch?.trim()
    const nextPath = cleanPath && cleanPath.length > 0 ? cleanPath : undefined
    const nextBranch = cleanBranch && cleanBranch.length > 0 ? cleanBranch : undefined
    if (this.activeWorktreePath !== nextPath || this.activeBranch !== nextBranch) {
      this.activeWorktreePath = nextPath
      this.activeBranch = nextBranch
      this.updatedAt = new Date().toISOString()
    }
  }

  observeVerifiedCommand(command: string, ok: boolean): void {
    if (!ok) return
    const normalized = command.replace(/\s+/g, " ").trim().slice(0, 140)
    if (normalized.length === 0 || !VERIFIED_COMMAND_RE.test(normalized)) return
    const existingIdx = this.verifiedCommands.indexOf(normalized)
    if (existingIdx >= 0) {
      this.verifiedCommands.splice(existingIdx, 1)
    }
    this.verifiedCommands.push(normalized)
    while (this.verifiedCommands.length > MAX_VERIFIED_COMMANDS) {
      this.verifiedCommands.shift()
    }
    this.updatedAt = new Date().toISOString()
  }

  syncTodos(todos: ReadonlyArray<ContextNotesTodoSummary>): void {
    this.pendingTodos = todos.filter(
      (t) => t.status === "pending" || t.status === "in_progress"
    )
  }

  renderText(extraFacts?: ContextNotesAutoFacts): string {
    const worktreePath = extraFacts?.activeWorktreePath ?? this.activeWorktreePath
    const branch = extraFacts?.activeBranch ?? this.activeBranch
    const issues = extraFacts?.activeIssueNumbers ?? this.activeIssueNumbers
    const taskSummary = extraFacts?.activeTaskSummary ?? this.activeTaskSummary
    const verified = extraFacts?.verifiedCommands ?? this.verifiedCommands
    const todos = (extraFacts?.pendingTodos ?? this.pendingTodos).filter(
      (t) => t.status === "pending" || t.status === "in_progress"
    )

    const factLines: Array<string> = []
    if (worktreePath) {
      factLines.push(
        branch ? `- Worktree: ${worktreePath} (branch: ${branch})` : `- Worktree: ${worktreePath}`
      )
    } else if (branch) {
      factLines.push(`- Branch: ${branch}`)
    }
    if (issues.length > 0) {
      factLines.push(`- Issues: ${issues.join(", ")}`)
    }
    if (taskSummary && taskSummary.length > 0) {
      factLines.push(`- Active objective: ${taskSummary}`)
    }
    if (verified.length > 0) {
      factLines.push("- Verified commands:")
      for (const cmd of verified.slice(-MAX_VERIFIED_COMMANDS)) {
        factLines.push(`  - \`${cmd}\``)
      }
    }
    if (todos.length > 0) {
      factLines.push("- Pending todos:")
      for (const item of todos.slice(0, 12)) {
        factLines.push(`  - (${item.status}) ${item.content} [id:${item.id}]`)
      }
    }

    const parts: Array<string> = []
    if (this.pinnedText.trim().length > 0) {
      parts.push(this.pinnedText.trim())
    }
    if (factLines.length > 0) {
      parts.push(`${WORKING_FACTS_HEADING}\n${factLines.join("\n")}`)
    }
    if (parts.length === 0) return ""
    return capContextNotesUtf8(parts.join("\n\n"), MAX_CONTEXT_NOTES_BYTES)
  }

  formatBlock(
    options: {
      readonly extraFacts?: ContextNotesAutoFacts | undefined
      readonly maxBytes?: number | undefined
      readonly includeAutoFactsOnly?: boolean | undefined
      readonly requireDurableFacts?: boolean | undefined
    } = {}
  ): string | undefined {
    const includeAutoOnly = options.includeAutoFactsOnly !== false
    if (!includeAutoOnly && !this.hasPinnedNotes()) {
      return undefined
    }
    if (
      options.requireDurableFacts === true &&
      !this.hasDurableFacts() &&
      options.extraFacts?.activeWorktreePath === undefined &&
      options.extraFacts?.activeBranch === undefined &&
      (options.extraFacts?.activeIssueNumbers?.length ?? 0) === 0 &&
      (options.extraFacts?.verifiedCommands?.length ?? 0) === 0
    ) {
      return undefined
    }
    const body = this.renderText(options.extraFacts)
    if (body.length === 0) return undefined
    const effectiveMaxBytes = Math.min(
      MAX_CONTEXT_NOTES_BYTES,
      Math.max(256, Math.floor(options.maxBytes ?? MAX_CONTEXT_NOTES_BYTES))
    )
    const open = `${CONTEXT_NOTES_OPEN_TAG} version="${CONTEXT_NOTES_VERSION}">`
    const wrapperBytes = Buffer.byteLength(`${open}\n\n${CONTEXT_NOTES_CLOSE_TAG}`, "utf8")
    const bodyBudget = Math.max(64, effectiveMaxBytes - wrapperBytes)
    const cappedBody = capContextNotesUtf8(body, bodyBudget)
    this.renderedPinnedRevision = this.pinnedRevision
    return `${open}\n${cappedBody}\n${CONTEXT_NOTES_CLOSE_TAG}`
  }

  toEntry(): ContextNotesEntry {
    return {
      version: CONTEXT_NOTES_VERSION,
      text: this.renderText(),
      updatedAt: this.updatedAt
    }
  }

  toRecord(): ContextNotesRecord {
    return {
      type: "context_notes",
      ...this.toEntry()
    }
  }

  persistIfChanged(): ContextNotesEntry | undefined {
    const entry = this.toEntry()
    if (entry.text === this.lastPersistedSerialized) return undefined
    if (entry.text.length === 0 && this.lastPersistedSerialized.length === 0) return undefined
    this.lastPersistedSerialized = entry.text
    this.onPersist?.(entry)
    return entry
  }

  private persistNow(): ContextNotesEntry {
    const entry = this.toEntry()
    this.lastPersistedSerialized = entry.text
    this.onPersist?.(entry)
    return entry
  }
}

export function executeNotesSlashCommand(store: ContextNotesStore, rawArgs: string): string {
  const trimmed = rawArgs.trim()
  if (trimmed.length === 0 || trimmed.toLowerCase() === "show") {
    const rendered = store.renderText()
    const bytes = Buffer.byteLength(rendered, "utf8")
    if (rendered.length === 0) {
      return [
        `Context notes: (empty · 0 / ${MAX_CONTEXT_NOTES_BYTES.toLocaleString("en-US")} B)`,
        "Usage: /notes [show | set <text> | add <text> | clear]"
      ].join("\n")
    }
    return [
      `Context notes (${bytes.toLocaleString("en-US")} / ${MAX_CONTEXT_NOTES_BYTES.toLocaleString("en-US")} B · updated ${store.getUpdatedAt()}):`,
      rendered,
      "",
      "Usage: /notes [show | set <text> | add <text> | clear]"
    ].join("\n")
  }

  const spaceIdx = trimmed.search(/\s/)
  const verb = (spaceIdx >= 0 ? trimmed.slice(0, spaceIdx) : trimmed).toLowerCase()
  const rest = spaceIdx >= 0 ? trimmed.slice(spaceIdx + 1).trim() : ""

  if (verb === "clear") {
    store.clearNotes()
    return "Cleared pinned context notes."
  }
  if (verb === "set") {
    if (rest.length === 0) {
      return "Usage: /notes set <text>"
    }
    const entry = store.setNotes(rest)
    const bytes = Buffer.byteLength(entry.text, "utf8")
    return `Updated pinned context notes (${bytes.toLocaleString("en-US")} / ${MAX_CONTEXT_NOTES_BYTES.toLocaleString("en-US")} B).`
  }
  if (verb === "add") {
    if (rest.length === 0) {
      return "Usage: /notes add <text>"
    }
    const entry = store.appendNote(rest)
    const bytes = Buffer.byteLength(entry.text, "utf8")
    return `Appended to pinned context notes (${bytes.toLocaleString("en-US")} / ${MAX_CONTEXT_NOTES_BYTES.toLocaleString("en-US")} B).`
  }

  const entry = store.appendNote(trimmed)
  const bytes = Buffer.byteLength(entry.text, "utf8")
  return `Appended to pinned context notes (${bytes.toLocaleString("en-US")} / ${MAX_CONTEXT_NOTES_BYTES.toLocaleString("en-US")} B).`
}
