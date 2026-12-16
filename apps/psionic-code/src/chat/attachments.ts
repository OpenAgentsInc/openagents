/**
 * Layer 2 — Turn-start contextual attachment & `<system-reminder>` builder (`R2-20` / `S6-39`).
 *
 * Produces clean, deduplicated, throttled `<system-reminder>` attachments at turn start:
 * 1. **External file-modified / deleted detection:** inspects `FileStateCache` entries against
 *    on-disk `mtimeMs` / `size` / SHA-256 `contentHash` and emits concise diff/snippet reminders
 *    without re-notifying unchanged signatures.
 * 2. **Todo idle nag:** gently nudges the model to update `todowrite` after `N` turns of active
 *    (`pending` / `in_progress`) todos with no checklist updates.
 * 3. **Plan-mode reminder:** reminds the model of active plan-mode read-only discipline, plan file
 *    path, and `exit_plan_mode` on entry and at bounded intervals.
 * 4. **Date-change reminder:** detects calendar date rollovers mid-session (e.g. past midnight).
 * 5. **MCP server/tool delta reminder:** announces newly connected, disconnected/errored, or
 *    tool-changed MCP servers since the previous turn.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"

export const DEFAULT_TODO_IDLE_THRESHOLD_TURNS = 5
export const DEFAULT_PLAN_REMINDER_INTERVAL_TURNS = 5
export const DEFAULT_MAX_MODIFIED_FILES_PER_TURN = 5
export const DEFAULT_MAX_FILE_SNIPPET_CHARS = 2_000

export type TurnAttachmentKind =
  | "external_file_modified"
  | "external_file_deleted"
  | "todo_idle"
  | "plan_mode"
  | "date_changed"
  | "mcp_delta"

export interface TurnAttachment {
  readonly kind: TurnAttachmentKind
  readonly priority: "high" | "medium" | "low"
  readonly summary: string
  readonly content: string
  readonly metadata?: Readonly<Record<string, string | number | boolean>> | undefined
}

export interface TrackedFileStateEntry {
  readonly path: string
  readonly mtimeMs: number
  readonly size: number
  readonly contentHash: string
  readonly readAtMs: number
  readonly lastOp?: "read" | "write" | "edit" | undefined
  readonly lineCount?: number | undefined
}

export interface TrackedFileStateCacheLike {
  values(): ReadonlyArray<TrackedFileStateEntry>
}

export interface AttachmentTodoItem {
  readonly id: string
  readonly content: string
  readonly status: "pending" | "in_progress" | "completed" | "cancelled"
  readonly priority?: "high" | "medium" | "low" | undefined
}

export interface AttachmentPlanModeState {
  readonly active: boolean
  readonly planPath?: string | undefined
  readonly summary?: string | undefined
}

export interface AttachmentMcpServerState {
  readonly name: string
  readonly status: "connected" | "disconnected" | "error" | string
  readonly toolNames?: ReadonlyArray<string> | undefined
  readonly instructions?: string | undefined
  readonly error?: string | undefined
}

export interface FileStatLike {
  readonly mtimeMs: number
  readonly size: number
}

export interface ExternalFileChange {
  readonly path: string
  readonly displayPath: string
  readonly kind: "modified" | "deleted"
  readonly previousSize: number
  readonly currentSize?: number | undefined
  readonly previousMtimeMs: number
  readonly currentMtimeMs?: number | undefined
  readonly currentHash?: string | undefined
  readonly snippet?: string | undefined
  readonly diffPreview?: string | undefined
}

export interface McpServerSnapshotEntry {
  readonly status: string
  readonly toolNames: ReadonlyArray<string>
}

export interface TurnAttachmentState {
  /** Maps normalized file path -> last notified disk signature (`mtime:size:hash` or `deleted`). */
  readonly notifiedFileSignatures: Map<string, string>
  /** Last observed canonical signature of active todo list. */
  lastTodoSignature: string | undefined
  /** Consecutive turns elapsed with active todos and no todo state change. */
  turnsSinceTodoUpdate: number
  /** Whether plan mode was active on the previous turn. */
  wasPlanModeActive: boolean
  /** Last plan path announced in plan mode. */
  lastPlanPath: string | undefined
  /** Turns elapsed since the last plan-mode reminder was emitted. */
  turnsSincePlanReminder: number
  /** Last known calendar date (`YYYY-MM-DD`). */
  lastKnownDate: string | undefined
  /** Last observed MCP server snapshot keyed by server name. */
  lastMcpSnapshot: Map<string, McpServerSnapshotEntry> | undefined
}

export interface TurnStartAttachmentInput {
  readonly cwd?: string | undefined
  readonly fileStateCache?: TrackedFileStateCacheLike | undefined
  /** Optional map of cached file text keyed by file path to generate compact line diffs. */
  readonly previousFileContents?: ReadonlyMap<string, string> | undefined
  readonly todos?: ReadonlyArray<AttachmentTodoItem> | undefined
  /** Set `true` when `todowrite` ran since the previous turn. */
  readonly todoUpdatedThisTurn?: boolean | undefined
  readonly planMode?: AttachmentPlanModeState | undefined
  readonly mcpServers?: ReadonlyArray<AttachmentMcpServerState> | undefined
  readonly now?: Date | undefined
  readonly useUtcDate?: boolean | undefined
  readonly todoIdleThresholdTurns?: number | undefined
  readonly planReminderIntervalTurns?: number | undefined
  readonly maxModifiedFilesPerTurn?: number | undefined
  readonly maxFileSnippetChars?: number | undefined
  readonly emitInitialMcpDelta?: boolean | undefined
  /** Injectable filesystem probes for deterministic unit testing. */
  readonly statFile?: ((filePath: string) => FileStatLike | undefined) | undefined
  readonly readFileBuffer?: ((filePath: string) => Buffer | undefined) | undefined
}

export interface TurnStartAttachmentResult {
  readonly attachments: ReadonlyArray<TurnAttachment>
  readonly formattedBlock: string
  readonly modifiedFiles: ReadonlyArray<ExternalFileChange>
}

export function createTurnAttachmentState(): TurnAttachmentState {
  return {
    notifiedFileSignatures: new Map<string, string>(),
    lastTodoSignature: undefined,
    turnsSinceTodoUpdate: 0,
    wasPlanModeActive: false,
    lastPlanPath: undefined,
    turnsSincePlanReminder: 0,
    lastKnownDate: undefined,
    lastMcpSnapshot: undefined
  }
}

export function cloneTurnAttachmentState(state: TurnAttachmentState): TurnAttachmentState {
  return {
    notifiedFileSignatures: new Map(state.notifiedFileSignatures),
    lastTodoSignature: state.lastTodoSignature,
    turnsSinceTodoUpdate: state.turnsSinceTodoUpdate,
    wasPlanModeActive: state.wasPlanModeActive,
    lastPlanPath: state.lastPlanPath,
    turnsSincePlanReminder: state.turnsSincePlanReminder,
    lastKnownDate: state.lastKnownDate,
    lastMcpSnapshot: state.lastMcpSnapshot
      ? new Map(
          [...state.lastMcpSnapshot.entries()].map(([k, v]) => [
            k,
            { status: v.status, toolNames: [...v.toolNames] }
          ])
        )
      : undefined
  }
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex")
}

function toDisplayPath(filePath: string, cwd: string | undefined): string {
  if (!cwd || !path.isAbsolute(filePath)) return filePath
  let normalizedCwd = cwd
  try {
    normalizedCwd = fs.realpathSync(cwd)
  } catch {
    // Keep original cwd if realpath fails
  }
  const rel = path.relative(normalizedCwd, filePath)
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : filePath
}

function clipText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const head = Math.max(80, Math.floor(maxChars * 0.55))
  const tail = Math.max(80, maxChars - head - 36)
  return `${text.slice(0, head)}\n…[trimmed ${text.length - head - tail} chars]…\n${text.slice(-tail)}`
}

/**
 * Compute a compact bounded line-level diff preview between `before` and `after`
 * without external dependencies.
 */
function buildCompactLineDiffPreview(
  before: string,
  after: string,
  maxChars: number
): string {
  const prevLines = before.split(/\r?\n/)
  const nextLines = after.split(/\r?\n/)
  let prefix = 0
  const minLen = Math.min(prevLines.length, nextLines.length)
  while (prefix < minLen && prevLines[prefix] === nextLines[prefix]) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < minLen - prefix &&
    prevLines[prevLines.length - 1 - suffix] === nextLines[nextLines.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const removed = prevLines.slice(prefix, prevLines.length - suffix)
  const added = nextLines.slice(prefix, nextLines.length - suffix)
  if (removed.length === 0 && added.length === 0) return ""

  const lines: Array<string> = [
    `@@ line ${prefix + 1} (-${removed.length}, +${added.length}) @@`
  ]
  const contextStart = Math.max(0, prefix - 1)
  for (let i = contextStart; i < prefix; i += 1) {
    lines.push(`  ${prevLines[i]}`)
  }
  for (const line of removed.slice(0, 20)) {
    lines.push(`- ${line}`)
  }
  if (removed.length > 20) {
    lines.push(`- … (${removed.length - 20} more removed lines)`)
  }
  for (const line of added.slice(0, 20)) {
    lines.push(`+ ${line}`)
  }
  if (added.length > 20) {
    lines.push(`+ … (${added.length - 20} more added lines)`)
  }
  if (suffix > 0) {
    lines.push(`  ${nextLines[nextLines.length - suffix]}`)
  }
  return clipText(lines.join("\n"), maxChars)
}

function defaultStatFile(filePath: string): FileStatLike | undefined {
  try {
    const s = fs.statSync(filePath)
    return { mtimeMs: s.mtimeMs, size: s.size }
  } catch {
    return undefined
  }
}

function defaultReadFileBuffer(filePath: string): Buffer | undefined {
  try {
    return fs.readFileSync(filePath)
  } catch {
    return undefined
  }
}

/**
 * Inspect tracked `FileStateCache` entries against disk state to detect external edits or
 * deletions since the agent's last read/write, deduplicating unchanged notification signatures.
 */
export function detectExternallyModifiedFiles(
  cache: TrackedFileStateCacheLike,
  options: {
    readonly cwd?: string | undefined
    readonly state?: TurnAttachmentState | undefined
    readonly previousFileContents?: ReadonlyMap<string, string> | undefined
    readonly maxFiles?: number | undefined
    readonly maxSnippetChars?: number | undefined
    readonly statFile?: ((filePath: string) => FileStatLike | undefined) | undefined
    readonly readFileBuffer?: ((filePath: string) => Buffer | undefined) | undefined
  } = {}
): ReadonlyArray<ExternalFileChange> {
  const maxFiles = Math.max(
    0,
    Math.floor(options.maxFiles ?? DEFAULT_MAX_MODIFIED_FILES_PER_TURN)
  )
  if (maxFiles === 0) return []
  const maxSnippetChars = Math.max(
    200,
    Math.floor(options.maxSnippetChars ?? DEFAULT_MAX_FILE_SNIPPET_CHARS)
  )
  const statFile = options.statFile ?? defaultStatFile
  const readFileBuffer = options.readFileBuffer ?? defaultReadFileBuffer
  const notified = options.state?.notifiedFileSignatures

  // Prioritize most-recently read/edited files first
  const entries = [...cache.values()].sort((a, b) => b.readAtMs - a.readAtMs)
  const changes: Array<ExternalFileChange> = []

  for (const entry of entries) {
    if (changes.length >= maxFiles) break
    const stat = statFile(entry.path)
    const displayPath = toDisplayPath(entry.path, options.cwd)

    if (!stat) {
      const sig = "deleted"
      if (notified?.get(entry.path) === sig) continue
      notified?.set(entry.path, sig)
      changes.push({
        path: entry.path,
        displayPath,
        kind: "deleted",
        previousSize: entry.size,
        previousMtimeMs: entry.mtimeMs
      })
      continue
    }

    // Fast path: unchanged mtime AND size means file has not drifted on disk
    if (stat.mtimeMs === entry.mtimeMs && stat.size === entry.size) {
      // Clear any stale notification signature if the file returned to cached state
      notified?.delete(entry.path)
      continue
    }

    const buf = readFileBuffer(entry.path)
    if (!buf) continue
    const currentHash = sha256Hex(buf)
    // Ignore touch-only mtime updates where file content hash is byte-identical
    if (currentHash === entry.contentHash) {
      continue
    }

    const sig = `${stat.mtimeMs}:${stat.size}:${currentHash}`
    if (notified?.get(entry.path) === sig) continue
    notified?.set(entry.path, sig)

    const isBinary = buf.subarray(0, Math.min(buf.byteLength, 8_192)).includes(0)
    let snippet: string | undefined
    let diffPreview: string | undefined
    if (!isBinary) {
      const currentText = buf.toString("utf8")
      const prevText = options.previousFileContents?.get(entry.path)
      if (prevText !== undefined) {
        diffPreview = buildCompactLineDiffPreview(prevText, currentText, maxSnippetChars)
      } else {
        snippet = clipText(currentText, maxSnippetChars)
      }
    }

    changes.push({
      path: entry.path,
      displayPath,
      kind: "modified",
      previousSize: entry.size,
      currentSize: stat.size,
      previousMtimeMs: entry.mtimeMs,
      currentMtimeMs: stat.mtimeMs,
      currentHash,
      ...(snippet !== undefined ? { snippet } : {}),
      ...(diffPreview !== undefined && diffPreview.length > 0 ? { diffPreview } : {})
    })
  }

  return changes
}

export function formatCalendarDate(date: Date, useUtc: boolean = false): string {
  const year = useUtc ? date.getUTCFullYear() : date.getFullYear()
  const month = String((useUtc ? date.getUTCMonth() : date.getMonth()) + 1).padStart(2, "0")
  const day = String(useUtc ? date.getUTCDate() : date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

function buildTodoSignature(todos: ReadonlyArray<AttachmentTodoItem>): string {
  return todos
    .map((t) => `${t.id}:${t.status}:${t.priority ?? ""}:${t.content}`)
    .join("|")
}

function buildExternalFileAttachments(
  changes: ReadonlyArray<ExternalFileChange>
): ReadonlyArray<TurnAttachment> {
  const out: Array<TurnAttachment> = []
  for (const ch of changes) {
    if (ch.kind === "deleted") {
      out.push({
        kind: "external_file_deleted",
        priority: "high",
        summary: `File deleted externally: ${ch.displayPath}`,
        content: `Note: ${ch.displayPath} was deleted on disk since you last read it (previous size: ${ch.previousSize} bytes).`,
        metadata: { path: ch.displayPath, previousSize: ch.previousSize }
      })
      continue
    }

    const sizeDelta =
      ch.currentSize !== undefined
        ? `${ch.previousSize} -> ${ch.currentSize} bytes`
        : `${ch.previousSize} bytes`
    const detailBody = ch.diffPreview
      ? `Diff preview:\n${ch.diffPreview}`
      : ch.snippet
        ? `Updated content preview:\n${ch.snippet}`
        : "(binary file modified on disk)"

    out.push({
      kind: "external_file_modified",
      priority: "high",
      summary: `File modified externally: ${ch.displayPath} (${sizeDelta})`,
      content: `Note: ${ch.displayPath} was modified externally on disk (${sizeDelta}). Re-read before editing if needed.\n${detailBody}`,
      metadata: {
        path: ch.displayPath,
        previousSize: ch.previousSize,
        ...(ch.currentSize !== undefined ? { currentSize: ch.currentSize } : {})
      }
    })
  }
  return out
}

function evaluateTodoIdleAttachment(
  todos: ReadonlyArray<AttachmentTodoItem> | undefined,
  todoUpdatedThisTurn: boolean,
  thresholdTurns: number,
  state: TurnAttachmentState
): TurnAttachment | undefined {
  if (!todos || todos.length === 0) {
    state.lastTodoSignature = undefined
    state.turnsSinceTodoUpdate = 0
    return undefined
  }

  const active = todos.filter((t) => t.status === "pending" || t.status === "in_progress")
  if (active.length === 0) {
    state.lastTodoSignature = buildTodoSignature(todos)
    state.turnsSinceTodoUpdate = 0
    return undefined
  }

  const sig = buildTodoSignature(todos)
  if (todoUpdatedThisTurn || state.lastTodoSignature === undefined || state.lastTodoSignature !== sig) {
    state.lastTodoSignature = sig
    state.turnsSinceTodoUpdate = 0
    return undefined
  }

  state.turnsSinceTodoUpdate += 1
  if (state.turnsSinceTodoUpdate < thresholdTurns) {
    return undefined
  }

  const idleTurns = state.turnsSinceTodoUpdate
  state.turnsSinceTodoUpdate = 0
  const itemLines = active.slice(0, 8).map((item) => {
    const icon = item.status === "in_progress" ? "◐" : "○"
    return `  ${icon} [${item.status}] ${item.content} (${item.id})`
  })
  const overflow =
    active.length > 8 ? `\n  … (+${active.length - 8} more active todos)` : ""
  return {
    kind: "todo_idle",
    priority: "low",
    summary: `Todo checklist unchanged for ${idleTurns} turns (${active.length} active)`,
    content:
      `The todo list has not been updated in ${idleTurns} turns and still has ${active.length} active item${active.length === 1 ? "" : "s"}. Update status via \`todowrite\` as tasks complete or change:\n` +
      `${itemLines.join("\n")}${overflow}`,
    metadata: { idleTurns, activeCount: active.length }
  }
}

function evaluatePlanModeAttachment(
  planMode: AttachmentPlanModeState | undefined,
  intervalTurns: number,
  state: TurnAttachmentState
): TurnAttachment | undefined {
  if (!planMode || !planMode.active) {
    state.wasPlanModeActive = false
    state.lastPlanPath = undefined
    state.turnsSincePlanReminder = 0
    return undefined
  }

  const normalizedPath = planMode.planPath?.trim() || undefined
  const justEntered = !state.wasPlanModeActive
  const pathChanged = normalizedPath !== state.lastPlanPath

  state.wasPlanModeActive = true
  state.lastPlanPath = normalizedPath

  if (!justEntered && !pathChanged) {
    state.turnsSincePlanReminder += 1
    if (state.turnsSincePlanReminder < intervalTurns) {
      return undefined
    }
  }
  state.turnsSincePlanReminder = 0

  const pathNote = normalizedPath ? ` Active plan file: ${normalizedPath}.` : ""
  const summaryNote =
    planMode.summary && planMode.summary.trim().length > 0
      ? ` ${planMode.summary.trim()}`
      : ""
  return {
    kind: "plan_mode",
    priority: "medium",
    summary: justEntered ? "Plan mode active" : "Plan mode reminder",
    content: `Plan mode is active — explore and design without modifying project files.${pathNote}${summaryNote} Call \`exit_plan_mode\` when the plan is ready for user approval.`,
    metadata: {
      justEntered,
      ...(normalizedPath ? { planPath: normalizedPath } : {})
    }
  }
}

function evaluateDateChangeAttachment(
  now: Date,
  useUtc: boolean,
  state: TurnAttachmentState
): TurnAttachment | undefined {
  const currentDate = formatCalendarDate(now, useUtc)
  const previousDate = state.lastKnownDate
  state.lastKnownDate = currentDate
  if (previousDate === undefined || previousDate === currentDate) {
    return undefined
  }
  return {
    kind: "date_changed",
    priority: "low",
    summary: `Date changed: ${previousDate} -> ${currentDate}`,
    content: `Today's date has changed from ${previousDate} to ${currentDate}.`,
    metadata: { previousDate, currentDate }
  }
}

function evaluateMcpDeltaAttachment(
  servers: ReadonlyArray<AttachmentMcpServerState> | undefined,
  emitInitial: boolean,
  state: TurnAttachmentState
): TurnAttachment | undefined {
  if (servers === undefined) return undefined

  const currentMap = new Map<string, McpServerSnapshotEntry>()
  const byName = new Map<string, AttachmentMcpServerState>()
  for (const s of servers) {
    const name = s.name.trim()
    if (name.length === 0) continue
    const sortedTools = [...new Set(s.toolNames ?? [])].sort()
    currentMap.set(name, { status: s.status, toolNames: sortedTools })
    byName.set(name, s)
  }

  const prevMap = state.lastMcpSnapshot
  state.lastMcpSnapshot = currentMap

  if (prevMap === undefined && !emitInitial) {
    return undefined
  }

  const baseline = prevMap ?? new Map<string, McpServerSnapshotEntry>()
  const deltaLines: Array<string> = []

  // Detect newly added, status-changed, or tool-changed servers
  for (const [name, cur] of currentMap.entries()) {
    const prev = baseline.get(name)
    const meta = byName.get(name)
    if (!prev) {
      if (cur.status === "connected") {
        const toolNote =
          cur.toolNames.length > 0 ? ` (${cur.toolNames.length} tools: ${cur.toolNames.slice(0, 8).join(", ")}${cur.toolNames.length > 8 ? ", …" : ""})` : ""
        const instrNote =
          meta?.instructions && meta.instructions.trim().length > 0
            ? ` — ${meta.instructions.trim().slice(0, 200)}`
            : ""
        deltaLines.push(`- Connected MCP server '${name}'${toolNote}${instrNote}`)
      } else if (cur.status === "error") {
        deltaLines.push(`- MCP server '${name}' failed to connect${meta?.error ? `: ${meta.error.slice(0, 140)}` : ""}`)
      }
      continue
    }

    if (prev.status !== cur.status) {
      if (cur.status === "connected") {
        const toolNote =
          cur.toolNames.length > 0 ? ` (${cur.toolNames.length} tools)` : ""
        deltaLines.push(`- MCP server '${name}' is now connected${toolNote}`)
      } else {
        deltaLines.push(
          `- MCP server '${name}' status changed: ${prev.status} -> ${cur.status}${meta?.error ? ` (${meta.error.slice(0, 120)})` : ""}`
        )
      }
      continue
    }

    // Same status — check tool list changes
    const prevSet = new Set(prev.toolNames)
    const curSet = new Set(cur.toolNames)
    const addedTools = cur.toolNames.filter((t) => !prevSet.has(t))
    const removedTools = prev.toolNames.filter((t) => !curSet.has(t))
    if (addedTools.length > 0 || removedTools.length > 0) {
      const parts: Array<string> = []
      if (addedTools.length > 0) parts.push(`+${addedTools.length} added (${addedTools.slice(0, 6).join(", ")})`)
      if (removedTools.length > 0) parts.push(`-${removedTools.length} removed (${removedTools.slice(0, 6).join(", ")})`)
      deltaLines.push(`- MCP server '${name}' tools changed: ${parts.join("; ")}`)
    }
  }

  // Detect removed servers
  for (const [name, prev] of baseline.entries()) {
    if (!currentMap.has(name) && prev.status === "connected") {
      deltaLines.push(`- MCP server '${name}' disconnected/removed`)
    }
  }

  if (deltaLines.length === 0) return undefined

  return {
    kind: "mcp_delta",
    priority: "medium",
    summary: `MCP server delta (${deltaLines.length} change${deltaLines.length === 1 ? "" : "s"})`,
    content: `MCP server state updated since last turn:\n${deltaLines.join("\n")}`,
    metadata: { changeCount: deltaLines.length }
  }
}

/**
 * Format an array of turn-start attachments into a clean `<system-reminder>` block suitable
 * for prepending to the turn's user prompt. Returns `""` when empty.
 */
export function formatTurnAttachmentsBlock(
  attachments: ReadonlyArray<TurnAttachment>
): string {
  if (attachments.length === 0) return ""
  return attachments
    .map((att) => `<system-reminder type="${att.kind}">\n${att.content}\n</system-reminder>`)
    .join("\n\n")
}

/**
 * Collect all active turn-start attachments (external file changes, todo idle nag,
 * plan-mode reminder, date change, MCP server/tool deltas) using the supplied state.
 */
export function collectTurnStartAttachments(
  input: TurnStartAttachmentInput,
  state: TurnAttachmentState = createTurnAttachmentState()
): TurnStartAttachmentResult {
  const attachments: Array<TurnAttachment> = []

  // 1. External file-modified / deleted detection
  const modifiedFiles: ReadonlyArray<ExternalFileChange> = input.fileStateCache
    ? detectExternallyModifiedFiles(input.fileStateCache, {
        cwd: input.cwd,
        state,
        previousFileContents: input.previousFileContents,
        maxFiles: input.maxModifiedFilesPerTurn,
        maxSnippetChars: input.maxFileSnippetChars,
        statFile: input.statFile,
        readFileBuffer: input.readFileBuffer
      })
    : []
  attachments.push(...buildExternalFileAttachments(modifiedFiles))

  // 2. Plan-mode reminder
  const planInterval = Math.max(
    1,
    Math.floor(input.planReminderIntervalTurns ?? DEFAULT_PLAN_REMINDER_INTERVAL_TURNS)
  )
  const planAtt = evaluatePlanModeAttachment(input.planMode, planInterval, state)
  if (planAtt) attachments.push(planAtt)

  // 3. MCP server/tool delta
  const mcpAtt = evaluateMcpDeltaAttachment(
    input.mcpServers,
    input.emitInitialMcpDelta === true,
    state
  )
  if (mcpAtt) attachments.push(mcpAtt)

  // 4. Date rollover
  const dateAtt = evaluateDateChangeAttachment(
    input.now ?? new Date(),
    input.useUtcDate === true,
    state
  )
  if (dateAtt) attachments.push(dateAtt)

  // 5. Todo idle nag
  const todoThreshold = Math.max(
    1,
    Math.floor(input.todoIdleThresholdTurns ?? DEFAULT_TODO_IDLE_THRESHOLD_TURNS)
  )
  const todoAtt = evaluateTodoIdleAttachment(
    input.todos,
    input.todoUpdatedThisTurn === true,
    todoThreshold,
    state
  )
  if (todoAtt) attachments.push(todoAtt)

  return {
    attachments,
    formattedBlock: formatTurnAttachmentsBlock(attachments),
    modifiedFiles
  }
}

/**
 * Stateful convenience wrapper around `collectTurnStartAttachments` for `ChatSession` (Wave `2B`).
 */
export class TurnAttachmentTracker {
  private state: TurnAttachmentState

  constructor(initialState?: TurnAttachmentState) {
    this.state = initialState ? cloneTurnAttachmentState(initialState) : createTurnAttachmentState()
  }

  collect(input: TurnStartAttachmentInput): TurnStartAttachmentResult {
    return collectTurnStartAttachments(input, this.state)
  }

  recordTodoUpdated(): void {
    this.state.turnsSinceTodoUpdate = 0
  }

  getState(): TurnAttachmentState {
    return this.state
  }

  clone(): TurnAttachmentTracker {
    return new TurnAttachmentTracker(this.state)
  }

  reset(): void {
    this.state = createTurnAttachmentState()
  }
}
