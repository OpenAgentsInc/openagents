// Firm reason: 6 (Approved web/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Ephemeral `CommandOutputStream` (`#14418`, Wave T3-N3).
 *
 * Implements T3 Code's `CommandOutputHub` law (`#48441`):
 *   - Buffers live shell/PTY/Docker stdout & stderr in an in-memory bounded UTF-8 ring buffer
 *     (`maxRetainedBytesPerCommand = 256 * 1024`) per active `(sessionId, commandId)`.
 *   - Streams live `replace` / `append` frames **only to active expanded-row subscribers** —
 *     emitting `0` wire frames and `0` `turn_item.updated` SQLite/Convex writes while a command
 *     row is collapsed (`subscriberCount === 0`).
 *   - Settles at completion into a single compact `{ exitCode, previewHeadTail, totalBytes, spillHandle }`
 *     record (`<= 4 KiB` head/tail preview + sequential `out-0001.txt` handle per `#14375`),
 *     optionally spilling full output to `0600` session storage via `spillOversizedToolOutput`.
 */
import path from "node:path"
import { Effect, Queue, Stream } from "effect"
import {
  countTextLines,
  sanitizeSpillToolSlug,
  spillOversizedToolOutput
} from "../sessionArtifacts.ts"

export const DEFAULT_MAX_RETAINED_BYTES_PER_COMMAND = 256 * 1024 // 256 KiB
export const DEFAULT_COMMAND_PREVIEW_MAX_BYTES = 4 * 1024 // 4 KiB
export const DEFAULT_MAX_SETTLED_COMMANDS_RETAINED = 64

export type CommandStreamChannel = "stdout" | "stderr"

export interface CommandOutputTarget {
  readonly sessionId: string
  readonly commandId: string
}

export interface SettledCommandRecord {
  readonly sessionId: string
  readonly commandId: string
  readonly exitCode: number
  readonly timedOut: boolean
  readonly previewHeadTail: string
  readonly totalBytes: number
  readonly totalLines: number
  readonly truncated: boolean
  /** Sequential `out-0001.txt` (or `out-0001-<tool>.txt`) spill handle when output exceeded preview budget (`#14375`). */
  readonly spillHandle: string | null
  /** Full filesystem path when `sessionsRoot` / `spillToDisk` persisted the spill file. */
  readonly spillPath: string | null
}

export type CommandOutputFrame =
  | {
      readonly kind: "replace"
      readonly sessionId: string
      readonly commandId: string
      readonly text: string
      readonly totalBytes: number
      readonly truncated: boolean
      readonly running: true
    }
  | {
      readonly kind: "append"
      readonly sessionId: string
      readonly commandId: string
      readonly stream: CommandStreamChannel
      readonly text: string
      readonly totalBytes: number
      readonly truncated: boolean
      readonly running: true
    }
  | {
      readonly kind: "settled"
      readonly sessionId: string
      readonly commandId: string
      readonly text: string
      readonly totalBytes: number
      readonly truncated: boolean
      readonly running: false
      readonly record: SettledCommandRecord
    }

export type CommandOutputSubscriber = (frame: CommandOutputFrame) => void

export interface CommandOutputStreamOptions {
  readonly maxRetainedBytesPerCommand?: number | undefined
  readonly previewMaxBytes?: number | undefined
  readonly maxSettledRetained?: number | undefined
  /** Optional root directory for real `0600` disk spills (`<sessionsRoot>/<sessionId>/tool-outputs/out-0001.txt`). */
  readonly sessionsRoot?: string | undefined
  /** Write oversized outputs to disk via `spillOversizedToolOutput` when `sessionsRoot` is set (default `Boolean(sessionsRoot)`). */
  readonly spillToDisk?: boolean | undefined
  /** Optional callback invoked ONCE when a command finishes (representing the single durable event-store commit). */
  readonly onCommandSettled?: ((record: SettledCommandRecord) => void) | undefined
}

interface ActiveCommandBuffer {
  readonly sessionId: string
  readonly commandId: string
  toolName: string | undefined
  headPrefix: string
  headBytes: number
  tailChunks: Array<{ readonly text: string; readonly bytes: number }>
  tailBytes: number
  totalBytes: number
  newlineCount: number
  endedWithNewline: boolean
  truncated: boolean
}

const commandKey = (target: CommandOutputTarget): string =>
  `${target.sessionId}\0${target.commandId}`

const trimLeadingUtf8ToMaxBytes = (text: string, maxBytes: number): string => {
  const buf = Buffer.from(text, "utf8")
  if (buf.byteLength <= maxBytes) return text
  let start = buf.byteLength - Math.max(0, maxBytes)
  // Advance past UTF-8 continuation bytes (10xxxxxx) so we never produce U+FFFD replacement noise.
  while (start < buf.byteLength && (buf[start]! & 0xc0) === 0x80) {
    start += 1
  }
  return buf.subarray(start).toString("utf8")
}

const trimTrailingUtf8ToMaxBytes = (text: string, maxBytes: number): string => {
  const buf = Buffer.from(text, "utf8")
  if (buf.byteLength <= maxBytes) return text
  let end = Math.max(0, maxBytes)
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) {
    end -= 1
  }
  return buf.subarray(0, end).toString("utf8")
}

const countNewlinesInChunk = (chunk: string): number => {
  let n = 0
  for (let i = 0; i < chunk.length; i += 1) {
    if (chunk.charCodeAt(i) === 10) n += 1
  }
  return n
}

export const buildCompactHeadTailPreview = (opts: {
  readonly fullOrTailText: string
  readonly headPrefix: string
  readonly totalBytes: number
  readonly maxPreviewBytes: number
  readonly spillHandle: string | null
}): string => {
  const { fullOrTailText, headPrefix, totalBytes, maxPreviewBytes, spillHandle } = opts
  if (totalBytes <= maxPreviewBytes && Buffer.byteLength(fullOrTailText, "utf8") <= maxPreviewBytes) {
    return fullOrTailText
  }

  const handleLabel = spillHandle ? ` — full output in ${spillHandle}` : ""
  const markerStub = `\n... [omitted ${totalBytes} bytes${handleLabel}] ...\n`
  const budget = Math.max(128, maxPreviewBytes - Buffer.byteLength(markerStub, "utf8") - 32)
  const headBudget = Math.max(48, Math.floor(budget * 0.4))
  const tailBudget = Math.max(48, budget - headBudget)

  const head = trimTrailingUtf8ToMaxBytes(headPrefix, headBudget)
  const tail = trimLeadingUtf8ToMaxBytes(fullOrTailText, tailBudget)
  const keptBytes = Buffer.byteLength(head, "utf8") + Buffer.byteLength(tail, "utf8")
  const omittedBytes = Math.max(0, totalBytes - keptBytes)
  const marker = `\n... [omitted ${omittedBytes.toLocaleString("en-US")} bytes (${totalBytes.toLocaleString("en-US")} bytes total)${handleLabel}] ...\n`
  return `${head}${marker}${tail}`
}

export class CommandOutputStream {
  readonly maxRetainedBytesPerCommand: number
  readonly previewMaxBytes: number
  readonly maxSettledRetained: number
  private readonly sessionsRoot: string | undefined
  private readonly spillToDisk: boolean
  private readonly onCommandSettled: ((record: SettledCommandRecord) => void) | undefined

  private readonly active = new Map<string, ActiveCommandBuffer>()
  private readonly settled = new Map<string, SettledCommandRecord>()
  private readonly subscribers = new Map<string, Set<CommandOutputSubscriber>>()
  private readonly seqBySession = new Map<string, number>()

  private emittedFramesCount = 0
  private appendedChunksCount = 0
  private settledCommitsCount = 0

  constructor(options?: CommandOutputStreamOptions) {
    this.maxRetainedBytesPerCommand = Math.max(
      1_024,
      Math.trunc(options?.maxRetainedBytesPerCommand ?? DEFAULT_MAX_RETAINED_BYTES_PER_COMMAND)
    )
    this.previewMaxBytes = Math.max(
      256,
      Math.trunc(options?.previewMaxBytes ?? DEFAULT_COMMAND_PREVIEW_MAX_BYTES)
    )
    this.maxSettledRetained = Math.max(
      4,
      Math.trunc(options?.maxSettledRetained ?? DEFAULT_MAX_SETTLED_COMMANDS_RETAINED)
    )
    this.sessionsRoot = options?.sessionsRoot
    this.spillToDisk = options?.spillToDisk ?? Boolean(options?.sessionsRoot)
    this.onCommandSettled = options?.onCommandSettled
  }

  private allocateMemorySpillHandle(sessionId: string, toolName?: string): string {
    const next = (this.seqBySession.get(sessionId) ?? 0) + 1
    this.seqBySession.set(sessionId, next)
    const padded = String(next).padStart(4, "0")
    const slug = sanitizeSpillToolSlug(toolName)
    return slug.length > 0 ? `out-${padded}-${slug}.txt` : `out-${padded}.txt`
  }

  private materializeTailText(buf: ActiveCommandBuffer): string {
    if (buf.tailChunks.length === 0) return ""
    if (buf.tailChunks.length === 1) return buf.tailChunks[0]!.text
    const joined = buf.tailChunks.map((c) => c.text).join("")
    buf.tailChunks = [{ text: joined, bytes: buf.tailBytes }]
    return joined
  }

  /**
   * Appends a live stdout/stderr chunk into the bounded `256 KiB` per-command ring buffer.
   * Emits an `append` frame ONLY to currently subscribed (expanded-row) listeners;
   * performs zero event-store writes.
   */
  append(input: {
    readonly sessionId: string
    readonly commandId: string
    readonly chunk: string
    readonly stream?: CommandStreamChannel | undefined
    readonly toolName?: string | undefined
  }): void {
    if (input.chunk.length === 0) return
    const key = commandKey(input)
    if (this.settled.has(key)) return

    let state = this.active.get(key)
    if (!state) {
      state = {
        sessionId: input.sessionId,
        commandId: input.commandId,
        toolName: input.toolName,
        headPrefix: "",
        headBytes: 0,
        tailChunks: [],
        tailBytes: 0,
        totalBytes: 0,
        newlineCount: 0,
        endedWithNewline: false,
        truncated: false
      }
      this.active.set(key, state)
    } else if (!state.toolName && input.toolName) {
      state.toolName = input.toolName
    }

    const chunkBytes = Buffer.byteLength(input.chunk, "utf8")
    state.totalBytes += chunkBytes
    state.newlineCount += countNewlinesInChunk(input.chunk)
    state.endedWithNewline = input.chunk.charCodeAt(input.chunk.length - 1) === 10
    this.appendedChunksCount += 1

    const maxHeadBytes = Math.max(128, Math.floor(this.previewMaxBytes * 0.5))
    if (state.headBytes < maxHeadBytes) {
      const remainingHead = maxHeadBytes - state.headBytes
      const slice =
        chunkBytes <= remainingHead
          ? input.chunk
          : trimTrailingUtf8ToMaxBytes(input.chunk, remainingHead)
      state.headPrefix += slice
      state.headBytes += Buffer.byteLength(slice, "utf8")
    }

    if (chunkBytes >= this.maxRetainedBytesPerCommand) {
      const trimmed = trimLeadingUtf8ToMaxBytes(input.chunk, this.maxRetainedBytesPerCommand)
      const trimmedBytes = Buffer.byteLength(trimmed, "utf8")
      state.tailChunks = [{ text: trimmed, bytes: trimmedBytes }]
      state.tailBytes = trimmedBytes
      state.truncated = state.totalBytes > trimmedBytes
    } else {
      state.tailChunks.push({ text: input.chunk, bytes: chunkBytes })
      state.tailBytes += chunkBytes
      while (state.tailBytes > this.maxRetainedBytesPerCommand && state.tailChunks.length > 0) {
        state.truncated = true
        const head = state.tailChunks[0]!
        const excess = state.tailBytes - this.maxRetainedBytesPerCommand
        if (head.bytes <= excess) {
          state.tailChunks.shift()
          state.tailBytes -= head.bytes
        } else {
          const keepBytes = head.bytes - excess
          const keptText = trimLeadingUtf8ToMaxBytes(head.text, keepBytes)
          const keptBytes = Buffer.byteLength(keptText, "utf8")
          state.tailBytes -= head.bytes - keptBytes
          state.tailChunks[0] = { text: keptText, bytes: keptBytes }
          break
        }
      }
    }

    const listeners = this.subscribers.get(key)
    if (!listeners || listeners.size === 0) {
      return
    }

    // If a single chunk exceeded the ring buffer, send a bounded `replace` instead of an oversized `append`.
    const frame: CommandOutputFrame =
      chunkBytes > this.maxRetainedBytesPerCommand
        ? {
            kind: "replace",
            sessionId: input.sessionId,
            commandId: input.commandId,
            text: this.materializeTailText(state),
            totalBytes: state.totalBytes,
            truncated: state.truncated,
            running: true
          }
        : {
            kind: "append",
            sessionId: input.sessionId,
            commandId: input.commandId,
            stream: input.stream ?? "stdout",
            text: input.chunk,
            totalBytes: state.totalBytes,
            truncated: state.truncated,
            running: true
          }

    for (const cb of listeners) {
      this.emittedFramesCount += 1
      cb(frame)
    }
  }

  /**
   * Finalizes a running command, computes its compact `<= 4 KiB` head/tail preview and
   * sequential `out-0001.txt` spill handle (`#14375`), notifies any active expanded-row
   * subscribers with a terminal `settled` frame, and invokes `onCommandSettled` once.
   */
  finish(input: {
    readonly sessionId: string
    readonly commandId: string
    readonly exitCode: number
    readonly timedOut?: boolean | undefined
    readonly toolName?: string | undefined
    /** Optional full raw text if caller captured complete output out-of-band for disk spill. */
    readonly fullOutputOverride?: string | undefined
  }): SettledCommandRecord {
    const key = commandKey(input)
    const priorSettled = this.settled.get(key)
    if (priorSettled) return priorSettled

    const state = this.active.get(key)
    this.active.delete(key)

    const retainedTail = state ? this.materializeTailText(state) : ""
    const rawForSpill = input.fullOutputOverride ?? retainedTail
    const totalBytes =
      input.fullOutputOverride !== undefined
        ? Buffer.byteLength(input.fullOutputOverride, "utf8")
        : (state?.totalBytes ?? 0)
    const totalLines =
      input.fullOutputOverride !== undefined
        ? countTextLines(input.fullOutputOverride)
        : state && state.totalBytes > 0
          ? state.newlineCount + (state.endedWithNewline ? 0 : 1)
          : 0
    const effectiveToolName = input.toolName ?? state?.toolName
    const needsSpill = totalBytes > this.previewMaxBytes

    let spillHandle: string | null = null
    let spillPath: string | null = null

    if (needsSpill) {
      if (this.spillToDisk) {
        const spilled = spillOversizedToolOutput({
          sessionId: input.sessionId,
          callId: input.commandId,
          toolName: effectiveToolName,
          rawText: rawForSpill,
          targetChars: this.previewMaxBytes,
          sessionsRoot: this.sessionsRoot
        })
        spillPath = spilled.spillPath
        spillHandle = path.basename(spilled.spillPath)
      } else {
        spillHandle = this.allocateMemorySpillHandle(input.sessionId, effectiveToolName)
      }
    }

    const previewHeadTail = buildCompactHeadTailPreview({
      fullOrTailText: retainedTail,
      headPrefix: state?.headPrefix ?? retainedTail,
      totalBytes,
      maxPreviewBytes: this.previewMaxBytes,
      spillHandle
    })

    const record: SettledCommandRecord = {
      sessionId: input.sessionId,
      commandId: input.commandId,
      exitCode: input.exitCode,
      timedOut: input.timedOut === true,
      previewHeadTail,
      totalBytes,
      totalLines,
      truncated: Boolean(state?.truncated || totalBytes > this.previewMaxBytes),
      spillHandle,
      spillPath
    }

    this.settled.set(key, record)
    if (this.settled.size > this.maxSettledRetained) {
      const oldestKey = this.settled.keys().next().value
      if (oldestKey !== undefined) this.settled.delete(oldestKey)
    }

    this.settledCommitsCount += 1
    this.onCommandSettled?.(record)

    const listeners = this.subscribers.get(key)
    if (listeners && listeners.size > 0) {
      const settledFrame: CommandOutputFrame = {
        kind: "settled",
        sessionId: input.sessionId,
        commandId: input.commandId,
        text: retainedTail.length > 0 ? retainedTail : previewHeadTail,
        totalBytes,
        truncated: record.truncated,
        running: false,
        record
      }
      for (const cb of listeners) {
        this.emittedFramesCount += 1
        cb(settledFrame)
      }
      this.subscribers.delete(key)
    }

    return record
  }

  /**
   * Subscribes an expanded command row to live output frames. Immediately delivers the current
   * bounded `replace` snapshot (or `settled` frame if already finished), and returns an
   * `unsubscribe` disposer invoked as soon as the user collapses the row.
   */
  subscribe(target: CommandOutputTarget, listener: CommandOutputSubscriber): () => void {
    const key = commandKey(target)
    const finished = this.settled.get(key)
    if (finished) {
      this.emittedFramesCount += 1
      listener({
        kind: "settled",
        sessionId: target.sessionId,
        commandId: target.commandId,
        text: finished.previewHeadTail,
        totalBytes: finished.totalBytes,
        truncated: finished.truncated,
        running: false,
        record: finished
      })
      return () => {}
    }

    let set = this.subscribers.get(key)
    if (!set) {
      set = new Set()
      this.subscribers.set(key, set)
    }
    set.add(listener)

    const current = this.active.get(key)
    this.emittedFramesCount += 1
    listener({
      kind: "replace",
      sessionId: target.sessionId,
      commandId: target.commandId,
      text: current ? this.materializeTailText(current) : "",
      totalBytes: current?.totalBytes ?? 0,
      truncated: current?.truncated ?? false,
      running: true
    })

    return () => {
      const activeSet = this.subscribers.get(key)
      if (!activeSet) return
      activeSet.delete(listener)
      if (activeSet.size === 0) {
        this.subscribers.delete(key)
      }
    }
  }

  /**
   * Effect `Stream` wrapper over `subscribe` that automatically unsubscribes on scope/stream release
   * or when the command emits its terminal `settled` frame.
   */
  subscribeStream(target: CommandOutputTarget): Stream.Stream<CommandOutputFrame> {
    return Stream.callback<CommandOutputFrame>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() =>
          this.subscribe(target, (frame) => {
            Queue.offerUnsafe(queue, frame)
            if (!frame.running) {
              Queue.endUnsafe(queue)
            }
          })
        ),
        (unsubscribe) => Effect.sync(unsubscribe)
      )
    )
  }

  activeSubscriberCount(target: CommandOutputTarget): number {
    return this.subscribers.get(commandKey(target))?.size ?? 0
  }

  retainedBytes(target: CommandOutputTarget): number {
    return this.active.get(commandKey(target))?.tailBytes ?? 0
  }

  getSettledRecord(target: CommandOutputTarget): SettledCommandRecord | undefined {
    return this.settled.get(commandKey(target))
  }

  diagnostics(): {
    readonly activeCommandCount: number
    readonly settledCommandCount: number
    readonly activeSubscriberGroups: number
    readonly appendedChunksCount: number
    readonly emittedFramesCount: number
    readonly settledCommitsCount: number
  } {
    return {
      activeCommandCount: this.active.size,
      settledCommandCount: this.settled.size,
      activeSubscriberGroups: this.subscribers.size,
      appendedChunksCount: this.appendedChunksCount,
      emittedFramesCount: this.emittedFramesCount,
      settledCommitsCount: this.settledCommitsCount
    }
  }
}
