/**
 * Layer 7 — Generation-numbered 3-state turn lifecycle guard, priority prompt queue
 * (preserving attached `images` & `displayUserText` across enqueue/dequeue/edit),
 * and read-only immediate slash-command classifier for Psionic Code's TUI.
 */
import { BoxRenderable, TextRenderable, bold, fg, t, type CliRenderer } from "@opentui/core"
import { cloudCapabilities } from "#capabilities/cloud"
import {
  InMemoryLiveSteeringQueue,
  LiveSteeringChannel,
  isLiveSteeringChannel,
  type ConsumedLiveSteeringMessage,
  type LiveSteeringClaim,
  type LiveSteeringMessage,
  type LiveSteeringQueue
} from "../chat/liveSteering.ts"
import type { ChatImageAttachment } from "../chat/provider.ts"
import type { StoredPasteEntry } from "./composerHelpers.ts"
import { isWorkspaceTrustFeatureEnabled } from "../features.ts"
import type { PsionicThemeTokens } from "./theme.ts"

export {
  InMemoryLiveSteeringQueue,
  LiveSteeringChannel,
  isLiveSteeringChannel,
  type ConsumedLiveSteeringMessage,
  type LiveSteeringClaim,
  type LiveSteeringMessage,
  type LiveSteeringQueue
}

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
export type PromptDeliveryMode = "steer" | "queue"

export interface PendingSteerPrompt {
  readonly text: string
  readonly displayUserText?: string | false | undefined
  readonly images?: ReadonlyArray<ChatImageAttachment> | undefined
}

/**
 * Coordinates mid-turn steering when the user presses Enter while a turn is
 * already active.
 *
 * Unlike `PromptQueue` (which defers Option/Alt+Enter prompts until the active
 * turn finishes), `SteerController`:
 *   1. Stages the incoming prompt so it dispatches immediately as soon as the
 *      interrupted turn unwinds (ahead of any deferred `PromptQueue` items).
 *   2. Tags the specific interrupted turn generation as "steered" so the TUI
 *      renders `_[steered]_` instead of `_[cancelled]_`, skips pre-TTFT prompt
 *      restoration into the composer, breaks goal/RSI continuation chains, and
 *      never leaks steer state into subsequent turns.
 *   3. Clears cleanly on explicit user cancel (`Esc` / `Ctrl+C`) or teardown.
 */
export class SteerController implements LiveSteeringQueue {
  private readonly pending: Array<LiveSteeringMessage> = []
  private readonly deferredBoundary: Array<LiveSteeringMessage> = []
  private steeredGeneration: number | undefined
  private unsettledClaims = 0
  private nextSeq = 0
  private readonly waiters = new Set<() => void>()
  private readonly now: () => number

  constructor(options?: { readonly now?: (() => number) | undefined }) {
    this.now = options?.now ?? Date.now
  }

  stage(prompt: PendingSteerPrompt): number {
    const trimmed = prompt.text.trim()
    const images = prompt.images && prompt.images.length > 0 ? [...prompt.images] : undefined
    if (trimmed.length === 0 && !images) return this.size
    this.nextSeq += 1
    this.pending.push({
      id: `steer_${this.nextSeq}`,
      text: trimmed,
      enqueuedAt: this.now(),
      displayUserText: prompt.displayUserText,
      images
    })
    this.notifyWaiters()
    return this.size
  }

  get size(): number {
    return this.deferredBoundary.length + this.pending.length
  }

  hasPending(): boolean {
    return this.deferredBoundary.length > 0 || this.pending.length > 0
  }

  hasDeferred(): boolean {
    return this.deferredBoundary.length > 0
  }

  peek(): PendingSteerPrompt | undefined {
    return this.deferredBoundary[0] ?? this.pending[0]
  }

  /**
   * Dequeues the next steering prompt in strict FIFO order (`deferredBoundary` ahead of `pending`).
   */
  takeNext(): PendingSteerPrompt | undefined {
    if (this.deferredBoundary.length > 0) {
      return this.deferredBoundary.shift()
    }
    return this.pending.shift()
  }

  /**
   * `LiveSteeringQueue` batch dequeue used at round boundaries or by `LiveSteeringChannel`.
   */
  takeBatch(maxCount = Number.POSITIVE_INFINITY): ReadonlyArray<LiveSteeringMessage> {
    if (!this.hasPending() || maxCount <= 0) return []
    const out: Array<LiveSteeringMessage> = []
    const limit = Number.isFinite(maxCount) ? Math.floor(maxCount) : Number.POSITIVE_INFINITY
    while (out.length < limit && this.deferredBoundary.length > 0) {
      out.push(this.deferredBoundary.shift()!)
    }
    while (out.length < limit && this.pending.length > 0) {
      out.push(this.pending.shift()!)
    }
    return out
  }

  /**
   * Claims the next live steering item ONLY if no earlier steering message was deferred
   * to a round boundary (preventing out-of-order leapfrogging).
   */
  claimLive():
    | {
        readonly message: LiveSteeringMessage
        accept(): void
        defer(): void
      }
    | undefined {
    if (this.deferredBoundary.length > 0 || this.unsettledClaims > 0 || this.pending.length === 0) {
      return undefined
    }
    const next = this.pending.shift()!
    this.unsettledClaims += 1
    let settled = false
    return {
      message: next,
      accept: () => {
        if (settled) return
        settled = true
        this.unsettledClaims -= 1
      },
      defer: () => {
        if (settled) return
        settled = true
        this.unsettledClaims -= 1
        // Prepend ahead of any items staged while this claim was in flight so strict FIFO holds!
        this.deferredBoundary.push(next)
      }
    }
  }

  /**
   * Restores unconsumed steering messages back to the front of the queue preserving FIFO order.
   */
  restoreFront(messages: ReadonlyArray<LiveSteeringMessage>): void {
    if (messages.length === 0) return
    this.deferredBoundary.unshift(...messages)
    this.notifyWaiters()
  }

  wait(signal: AbortSignal): Promise<void> {
    if (this.hasPending() || signal.aborted) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const done = (): void => {
        this.waiters.delete(done)
        signal.removeEventListener("abort", done)
        resolve()
      }
      this.waiters.add(done)
      signal.addEventListener("abort", done, { once: true })
    })
  }

  createRoundChannel(initialRound = 0): LiveSteeringChannel {
    return new LiveSteeringChannel(this, initialRound)
  }

  markActiveTurnSteered(generation: number): void {
    this.steeredGeneration = generation
  }

  isGenerationSteered(generation: number): boolean {
    return this.steeredGeneration === generation
  }

  clearGeneration(generation: number): void {
    if (this.steeredGeneration === generation) {
      this.steeredGeneration = undefined
    }
  }

  clear(): number {
    const count = this.size
    this.deferredBoundary.length = 0
    this.pending.length = 0
    this.steeredGeneration = undefined
    return count
  }

  private notifyWaiters(): void {
    for (const waiter of [...this.waiters]) {
      waiter()
    }
  }
}

export interface QueuedPromptMetadata {
  readonly displayUserText?: string | undefined
  readonly images?: ReadonlyArray<ChatImageAttachment> | undefined
  readonly pastes?: ReadonlyArray<StoredPasteEntry> | undefined
}

export interface QueuedPrompt {
  readonly id: string
  readonly text: string
  readonly priority: PromptQueuePriority
  readonly enqueuedAt: number
  readonly displayUserText?: string | undefined
  readonly images?: ReadonlyArray<ChatImageAttachment> | undefined
  readonly pastes?: ReadonlyArray<StoredPasteEntry> | undefined
}

export interface PoppedEditablePrompts {
  readonly items: ReadonlyArray<QueuedPrompt>
  readonly combinedText: string
  readonly combinedDisplayText: string
  readonly images: ReadonlyArray<ChatImageAttachment>
  readonly pastes: ReadonlyArray<StoredPasteEntry>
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

function toPublicQueuedPrompt(entry: InternalQueuedPrompt): QueuedPrompt {
  return {
    id: entry.id,
    text: entry.text,
    priority: entry.priority,
    enqueuedAt: entry.enqueuedAt,
    ...(entry.displayUserText !== undefined ? { displayUserText: entry.displayUserText } : {}),
    ...(entry.images !== undefined && entry.images.length > 0 ? { images: [...entry.images] } : {}),
    ...(entry.pastes !== undefined && entry.pastes.length > 0 ? { pastes: [...entry.pastes] } : {})
  }
}

/**
 * Priority prompt queue with tiers `"now" > "next" > "later"` and strict FIFO order
 * within each tier. Preserves attached multimodal `images` and compact `displayUserText`
 * (e.g. `[Pasted text #N]` / `[Image #N]` pills) across enqueue, dequeue, and Up-arrow
 * edit restoration (`popLatestForEdit()` / `popAllEditable()`).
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

  enqueue(
    text: string,
    priority: PromptQueuePriority = "next",
    metadata?: QueuedPromptMetadata
  ): QueuedPrompt | undefined {
    const trimmed = text.trim()
    const images =
      metadata?.images && metadata.images.length > 0 ? [...metadata.images] : undefined
    const pastes =
      metadata?.pastes && metadata.pastes.length > 0 ? [...metadata.pastes] : undefined
    if (trimmed.length === 0 && !images) return undefined
    const displayUserText =
      metadata?.displayUserText !== undefined && metadata.displayUserText.trim().length > 0
        ? metadata.displayUserText.trim()
        : undefined
    this.nextSeq += 1
    const entry: InternalQueuedPrompt = {
      id: `q_${this.nextSeq}`,
      text: trimmed,
      priority,
      enqueuedAt: this.now(),
      seq: this.nextSeq,
      ...(displayUserText !== undefined ? { displayUserText } : {}),
      ...(images !== undefined ? { images } : {}),
      ...(pastes !== undefined ? { pastes } : {})
    }
    this.items.push(entry)
    return toPublicQueuedPrompt(entry)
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
    return toPublicQueuedPrompt(this.items[firstIdx]!)
  }

  dequeue(): QueuedPrompt | undefined {
    if (this.items.length === 0) return undefined
    const firstIdx = this.getSortedIndices()[0]
    if (firstIdx === undefined) return undefined
    const [removed] = this.items.splice(firstIdx, 1)
    if (!removed) return undefined
    return toPublicQueuedPrompt(removed)
  }

  /**
   * Remove and return the most recently enqueued prompt (with its `images` &
   * `displayUserText`) so pressing `Up` restores the last queued message for editing.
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
    return toPublicQueuedPrompt(removed)
  }

  /**
   * Pop all queued prompts in priority+FIFO order so the composer can combine them
   * with any existing draft while preserving all attached images and display pills.
   */
  popAllEditable(): PoppedEditablePrompts | undefined {
    if (this.items.length === 0) return undefined
    const ordered = this.list()
    this.items.length = 0
    const images: Array<ChatImageAttachment> = []
    const pastes: Array<StoredPasteEntry> = []
    for (const item of ordered) {
      if (item.images) {
        images.push(...item.images)
      }
      if (item.pastes) {
        pastes.push(...item.pastes)
      }
    }
    return {
      items: ordered,
      combinedText: ordered.map((item) => item.text).filter((t) => t.length > 0).join("\n"),
      combinedDisplayText: ordered
        .map((item) => item.displayUserText ?? item.text)
        .filter((t) => t.length > 0)
        .join("\n"),
      images,
      pastes
    }
  }

  reorder(id: string, priority: PromptQueuePriority): boolean {
    const idx = this.items.findIndex((item) => item.id === id)
    if (idx < 0) return false
    const existing = this.items[idx]!
    this.items[idx] = { ...existing, priority }
    return true
  }

  remove(id: string): boolean {
    const idx = this.items.findIndex((item) => item.id === id)
    if (idx < 0) return false
    this.items.splice(idx, 1)
    return true
  }

  list(): ReadonlyArray<QueuedPrompt> {
    return this.getSortedIndices().map((idx) => toPublicQueuedPrompt(this.items[idx]!))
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
      const imgTag =
        item.images && item.images.length > 0 ? ` [${item.images.length} img]` : ""
      const labelSource = item.displayUserText ?? item.text
      const preview = collapsePreviewText(
        labelSource,
        Math.max(8, perChipBudget - priorityTag.length - imgTag.length)
      )
      return `${priorityTag}${preview}${imgTag}`
    })

    return `${header} ${chips.join(" · ")}${morePart}${suffix}`
  }
}

const ALWAYS_SAFE_NO_ARG_COMMANDS = new Set([
  "status",
  "usage",
  "cost",
  "context",
  "doctor",
  "files",
  "skills",
  ...(typeof __PSIONIC_FEATURE_WALLET__ !== "undefined" && __PSIONIC_FEATURE_WALLET__
    ? ["wallet"]
    : []),
  "tools",
  "log",
  "transcript",
  "checkpoints",
  "sessions",
  "version",
  "release-notes",
  "changelog",
  "whats-new",
  "stats",
  "terminal-setup",
  ...(cloudCapabilities.cloudEnabled ? ["whoami", "credits", "claim"] : []),
  "model",
  "models",
  "upgrade-model",
  "model-upgrade",
  "effort"
])

const ALWAYS_IMMEDIATE_ANY_ARG_COMMANDS = new Set([
  "help",
  "export",
  "find",
  "theme",
  "tui",
  "config",
  "settings",
  "todos",
  "tasks",
  "cron",
  "workflows",
  "permissions",
  "perm",
  "permission",
  "bypass",
  "persistent",
  "btw",
  "copy",
  "keybindings",
  "team",
  "color",
  "exit",
  "quit",
  "q"
])

const STATUS_OR_LIST_ONLY_COMMANDS = new Set(["hooks", "mcp", "output-style"])

/**
 * Canonical union of slash command names that can execute immediately (either with
 * zero args or safe subcommands/args) during an active streaming turn.
 */
export const SAFE_IMMEDIATE_COMMANDS: ReadonlySet<string> = new Set([
  ...ALWAYS_SAFE_NO_ARG_COMMANDS,
  ...ALWAYS_IMMEDIATE_ANY_ARG_COMMANDS,
  ...STATUS_OR_LIST_ONLY_COMMANDS,
  "diff",
  "agents",
  ...(cloudCapabilities.cloudEnabled ? ["provider", "providers"] : []),
  ...(isWorkspaceTrustFeatureEnabled() ? ["trust"] : []),
  ...(cloudCapabilities.remoteEnabled ? ["remote-control"] : []),
  "codemode",
  "coordinator",
  "decision",
  "memory",
  "goal",
  "rsi",
  "rewind",
  "undo",
  "mode"
])

const STATUS_SUBCOMMAND_ONLY_COMMANDS = new Set([
  ...(cloudCapabilities.remoteEnabled ? ["remote-control"] : [])
])

const EXPLICIT_STATUS_ONLY_COMMANDS = new Set(["codemode", "coordinator"])

const DECISION_READONLY_SUBCOMMANDS = new Set(["status", "receipts", "trace", "manifest"])

const MEMORY_READONLY_SUBCOMMANDS = new Set(["list", "verify"])

const GOAL_IMMEDIATE_SUBCOMMANDS = new Set(["status", "pause", "clear"])

const RSI_IMMEDIATE_SUBCOMMANDS = new Set(["help", "status", "scorecard", "pause", "clear"])

const REWIND_READONLY_SUBCOMMANDS = new Set(["list", "help", "-h", "--help"])

const MODE_PERMISSION_SUBCOMMANDS = new Set([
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

  if (name === "trust") {
    return (
      isWorkspaceTrustFeatureEnabled() &&
      (restTokens.length === 0 || (restTokens.length === 1 && restTokens[0] === "status"))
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
