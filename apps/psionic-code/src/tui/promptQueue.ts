/**
 * Layer 7 — Generation-numbered 3-state turn lifecycle guard, priority prompt queue,
 * and read-only immediate slash-command classifier for Psionic Code's TUI.
 */
import { BoxRenderable, TextRenderable, bold, fg, t, type CliRenderer } from "@opentui/core"
import { cloudCapabilities } from "#capabilities/cloud"
import type { PsionicThemeTokens } from "./theme.ts"

export type TurnLifecycleState = "idle" | "dispatching" | "running"

export interface TurnLifecycleSnapshot {
  readonly state: TurnLifecycleState
  readonly generation: number
  readonly active: boolean
}

/**
 * Generation-numbered 3-state turn guard (`idle -> dispatching -> running -> idle`).
 *
 * Prevents double-dispatch across async boundaries (`beginDispatch()` atomically
 * reserves a monotonically increasing generation) and guarantees stale completions
 * from interrupted or superseded turns cannot prematurely unlock a newer turn.
 */
export class TurnLifecycleGuard {
  private state: TurnLifecycleState = "idle"
  private generation = 0

  getState(): TurnLifecycleState {
    return this.state
  }

  getGeneration(): number {
    return this.generation
  }

  isActive(): boolean {
    return this.state !== "idle"
  }

  isDispatching(): boolean {
    return this.state === "dispatching"
  }

  isRunning(): boolean {
    return this.state === "running"
  }

  getSnapshot(): TurnLifecycleSnapshot {
    return {
      state: this.state,
      generation: this.generation,
      active: this.state !== "idle"
    }
  }

  /**
   * Atomically claim the turn slot from `"idle"` -> `"dispatching"` and return the
   * monotonic generation token, or `undefined` if a turn is already active.
   */
  beginDispatch(): number | undefined {
    if (this.state !== "idle") return undefined
    this.generation += 1
    this.state = "dispatching"
    return this.generation
  }

  /**
   * Advance `"dispatching"` -> `"running"` only if `gen` matches the current generation.
   */
  markRunning(gen: number): boolean {
    if (gen !== this.generation || this.state !== "dispatching") {
      return false
    }
    this.state = "running"
    return true
  }

  /**
   * Complete the active turn and return to `"idle"` only if `gen` matches the current
   * generation. Stale generations are ignored and return `false`.
   */
  finish(gen: number): boolean {
    if (gen !== this.generation || this.state === "idle") {
      return false
    }
    this.state = "idle"
    return true
  }

  /**
   * Force reset to `"idle"` (e.g. during teardown), advancing generation so any
   * still-unwinding async turn cannot mutate guard state afterward.
   */
  forceReset(): void {
    this.generation += 1
    this.state = "idle"
  }
}

export type PromptQueuePriority = "now" | "next" | "later"

export interface QueuedPrompt {
  readonly id: string
  readonly text: string
  readonly priority: PromptQueuePriority
  readonly enqueuedAt: number
}

interface InternalQueuedPrompt extends QueuedPrompt {
  readonly seq: number
}

const PRIORITY_RANK: Readonly<Record<PromptQueuePriority, number>> = {
  now: 0,
  next: 1,
  later: 2
}

export interface FormatChipBarOptions {
  readonly maxWidth?: number | undefined
  readonly maxChips?: number | undefined
}

function collapsePreviewText(text: string, maxLen: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim()
  if (maxLen <= 1) return collapsed.slice(0, Math.max(0, maxLen))
  if (collapsed.length <= maxLen) return collapsed
  return `${collapsed.slice(0, maxLen - 1)}…`
}

/**
 * Priority prompt queue with tiers `"now" > "next" > "later"` and strict FIFO order
 * within each tier. Supports popping the most recently enqueued prompt back into an
 * empty composer via `popLatestForEdit()` (Up-arrow edit flow).
 */
export class PromptQueue {
  private readonly items: Array<InternalQueuedPrompt> = []
  private nextSeq = 0
  private readonly now: () => number

  constructor(options?: { readonly now?: (() => number) | undefined }) {
    this.now = options?.now ?? Date.now
  }

  get size(): number {
    return this.items.length
  }

  isEmpty(): boolean {
    return this.items.length === 0
  }

  enqueue(text: string, priority: PromptQueuePriority = "next"): QueuedPrompt | undefined {
    const trimmed = text.trim()
    if (trimmed.length === 0) return undefined
    this.nextSeq += 1
    const entry: InternalQueuedPrompt = {
      id: `q_${this.nextSeq}`,
      text: trimmed,
      priority,
      enqueuedAt: this.now(),
      seq: this.nextSeq
    }
    this.items.push(entry)
    return {
      id: entry.id,
      text: entry.text,
      priority: entry.priority,
      enqueuedAt: entry.enqueuedAt
    }
  }

  private getSortedIndices(): Array<number> {
    return this.items
      .map((_, idx) => idx)
      .sort((aIdx, bIdx) => {
        const a = this.items[aIdx]!
        const b = this.items[bIdx]!
        const rankDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
        if (rankDiff !== 0) return rankDiff
        return a.seq - b.seq
      })
  }

  peek(): QueuedPrompt | undefined {
    if (this.items.length === 0) return undefined
    const firstIdx = this.getSortedIndices()[0]
    if (firstIdx === undefined) return undefined
    const entry = this.items[firstIdx]!
    return {
      id: entry.id,
      text: entry.text,
      priority: entry.priority,
      enqueuedAt: entry.enqueuedAt
    }
  }

  dequeue(): QueuedPrompt | undefined {
    if (this.items.length === 0) return undefined
    const firstIdx = this.getSortedIndices()[0]
    if (firstIdx === undefined) return undefined
    const [removed] = this.items.splice(firstIdx, 1)
    if (!removed) return undefined
    return {
      id: removed.id,
      text: removed.text,
      priority: removed.priority,
      enqueuedAt: removed.enqueuedAt
    }
  }

  /**
   * Remove and return the most recently enqueued prompt so pressing `Up` on an empty
   * composer restores the last queued message for editing.
   */
  popLatestForEdit(): QueuedPrompt | undefined {
    if (this.items.length === 0) return undefined
    let latestIdx = 0
    for (let i = 1; i < this.items.length; i += 1) {
      if (this.items[i]!.seq > this.items[latestIdx]!.seq) {
        latestIdx = i
      }
    }
    const [removed] = this.items.splice(latestIdx, 1)
    if (!removed) return undefined
    return {
      id: removed.id,
      text: removed.text,
      priority: removed.priority,
      enqueuedAt: removed.enqueuedAt
    }
  }

  remove(id: string): boolean {
    const idx = this.items.findIndex((item) => item.id === id)
    if (idx < 0) return false
    this.items.splice(idx, 1)
    return true
  }

  list(): ReadonlyArray<QueuedPrompt> {
    return this.getSortedIndices().map((idx) => {
      const entry = this.items[idx]!
      return {
        id: entry.id,
        text: entry.text,
        priority: entry.priority,
        enqueuedAt: entry.enqueuedAt
      }
    })
  }

  clear(): number {
    const count = this.items.length
    this.items.length = 0
    return count
  }

  formatChipBar(options?: FormatChipBarOptions): string {
    const ordered = this.list()
    if (ordered.length === 0) return ""

    const maxWidth = Math.max(32, options?.maxWidth ?? 96)
    const maxChips = Math.max(1, options?.maxChips ?? 2)
    const suffix = " · ↑ to edit"
    const visible = ordered.slice(0, maxChips)
    const remaining = ordered.length - visible.length
    const morePart = remaining > 0 ? ` · +${remaining} more` : ""

    const header = `[Queued ${ordered.length}]`
    const budget = Math.max(12, maxWidth - header.length - suffix.length - morePart.length - 1)
    const perChipBudget = Math.max(
      10,
      Math.floor((budget - Math.max(0, visible.length - 1) * 3) / visible.length)
    )

    const chips = visible.map((item) => {
      const priorityTag = item.priority === "next" ? "" : `(${item.priority}) `
      const preview = collapsePreviewText(item.text, Math.max(8, perChipBudget - priorityTag.length))
      return `${priorityTag}${preview}`
    })

    return `${header} ${chips.join(" · ")}${morePart}${suffix}`
  }
}

const ALWAYS_SAFE_NO_ARG_COMMANDS = new Set([
  "status",
  "usage",
  "todos",
  "skills",
  "tools",
  "log",
  "transcript",
  "checkpoints",
  "sessions",
  ...(cloudCapabilities.cloudEnabled ? ["whoami"] : []),
  "model",
  "models",
  "harness",
  "effort"
])

const ALWAYS_IMMEDIATE_ANY_ARG_COMMANDS = new Set([
  "help",
  "export",
  "find",
  "theme",
  "tui",
  "vim",
  "config",
  "settings",
  "tasks",
  "cron",
  "workflows",
  "permissions",
  "perm",
  "permission",
  "persistent",
  "exit",
  "quit",
  "q"
])

const STATUS_OR_LIST_ONLY_COMMANDS = new Set(["hooks", "mcp", "output-style"])

const STATUS_SUBCOMMAND_ONLY_COMMANDS = new Set([
  "sandbox",
  "trust",
  ...(cloudCapabilities.remoteEnabled ? ["remote-control"] : [])
])

const EXPLICIT_STATUS_ONLY_COMMANDS = new Set(["codemode", "coordinator"])

const DECISION_READONLY_SUBCOMMANDS = new Set(["status", "receipts", "trace", "manifest"])

const MEMORY_READONLY_SUBCOMMANDS = new Set(["list", "verify"])

const GOAL_IMMEDIATE_SUBCOMMANDS = new Set(["status", "pause", "clear"])

const RSI_IMMEDIATE_SUBCOMMANDS = new Set(["help", "status", "scorecard", "pause", "clear"])

const REWIND_READONLY_SUBCOMMANDS = new Set(["list", "help", "-h", "--help"])

const MODE_PERMISSION_SUBCOMMANDS = new Set([
  "plan",
  "ask",
  "manual",
  "acceptedits",
  "dontask",
  "bypasspermissions"
])

/**
 * Returns `true` when `raw` is a local slash command that should execute immediately
 * during an active streaming turn instead of sitting in the prompt queue.
 *
 * Prompts, custom commands/skills, and commands that start an LLM turn or mutate
 * active turn history/endpoints (`/clear`, `/compact`, `/rewind`, `/mode local`,
 * `/model <id>`, `/goal <objective>`, etc.) return `false` so they queue safely.
 */
export function isSafeImmediateSlashCommand(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed.startsWith("/")) return false

  // Reject POSIX filesystem paths (e.g. `/tmp/foo`, `/usr/local/bin`)
  const firstToken = trimmed.split(/\s+/, 1)[0] ?? ""
  if (firstToken.indexOf("/", 1) !== -1) return false

  const body = trimmed.slice(1).trim()
  if (body.length === 0) return false

  const tokens = body.split(/\s+/)
  const name = (tokens[0] ?? "").toLowerCase()
  const restTokens = tokens.slice(1).map((tok) => tok.toLowerCase())

  if (ALWAYS_IMMEDIATE_ANY_ARG_COMMANDS.has(name)) {
    return true
  }

  if (ALWAYS_SAFE_NO_ARG_COMMANDS.has(name)) {
    return restTokens.length === 0
  }

  if (name === "diff") {
    return (
      restTokens.length === 0 ||
      (restTokens.length === 1 && (restTokens[0] === "--staged" || restTokens[0] === "staged"))
    )
  }

  if (name === "agents") {
    if (restTokens.length === 0) return true
    if (
      restTokens.length === 1 &&
      (restTokens[0] === "model" ||
        restTokens[0] === "models" ||
        restTokens[0] === "effort" ||
        restTokens[0] === "reasoning")
    ) {
      return true
    }
    return false
  }

  if (cloudCapabilities.cloudEnabled && (name === "provider" || name === "providers")) {
    return restTokens.length === 0 || (restTokens.length === 1 && restTokens[0] === "list")
  }

  if (STATUS_OR_LIST_ONLY_COMMANDS.has(name)) {
    return (
      restTokens.length === 0 ||
      (restTokens.length === 1 && (restTokens[0] === "status" || restTokens[0] === "list"))
    )
  }

  if (STATUS_SUBCOMMAND_ONLY_COMMANDS.has(name)) {
    return restTokens.length === 0 || (restTokens.length === 1 && restTokens[0] === "status")
  }

  if (EXPLICIT_STATUS_ONLY_COMMANDS.has(name)) {
    return restTokens.length === 1 && restTokens[0] === "status"
  }

  if (name === "decision") {
    return (
      restTokens.length === 0 ||
      (restTokens.length === 1 && DECISION_READONLY_SUBCOMMANDS.has(restTokens[0]!))
    )
  }

  if (name === "memory") {
    return (
      restTokens.length === 0 ||
      (restTokens.length === 1 && MEMORY_READONLY_SUBCOMMANDS.has(restTokens[0]!))
    )
  }

  if (name === "goal") {
    return (
      restTokens.length === 0 ||
      (restTokens.length === 1 && GOAL_IMMEDIATE_SUBCOMMANDS.has(restTokens[0]!))
    )
  }

  if (name === "rsi") {
    return restTokens.length >= 1 && RSI_IMMEDIATE_SUBCOMMANDS.has(restTokens[0]!)
  }

  if (name === "rewind" || name === "undo") {
    return restTokens.length === 1 && REWIND_READONLY_SUBCOMMANDS.has(restTokens[0]!)
  }

  if (name === "mode") {
    return (
      restTokens.length === 0 ||
      (restTokens.length === 1 && MODE_PERMISSION_SUBCOMMANDS.has(restTokens[0]!))
    )
  }

  return false
}

/**
 * Render the compact queued-prompt chip bar directly above the composer when
 * prompts are queued, or collapse it cleanly when the queue is empty.
 */
export function renderPromptQueueBar(
  renderer: CliRenderer,
  container: BoxRenderable,
  theme: PsionicThemeTokens,
  queue: PromptQueue,
  options?: { readonly maxWidth?: number | undefined }
): void {
  for (const child of [...container.getChildren()]) {
    container.remove(child)
  }
  const ordered = queue.list()
  if (ordered.length === 0) {
    container.border = false
    container.paddingLeft = 0
    container.paddingRight = 0
    return
  }

  const maxWidth = Math.max(36, options?.maxWidth ?? 96)
  const chipLine = queue.formatChipBar({ maxWidth, maxChips: 2 })
  const header = `[Queued ${ordered.length}]`
  const rest = chipLine.startsWith(header) ? chipLine.slice(header.length) : ` ${chipLine}`

  container.border = false
  container.paddingLeft = 1
  container.paddingRight = 1
  container.add(
    new TextRenderable(renderer, {
      content: t`${bold(fg(theme.text.accent)(header))}${fg(theme.text.secondary)(rest)}`,
      width: "100%",
      height: 1,
      truncate: true
    })
  )
}
