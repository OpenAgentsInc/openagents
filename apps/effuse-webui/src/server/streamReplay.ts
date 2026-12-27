/**
 * OWUI-A6 Clean-Room Primitive: Zero-DB-Write Streaming Replay Log with Adjacent-Text Coalescing
 *
 * Keeps hot streaming tokens out of SQLite. Active chat runs append monotonic sequence-numbered
 * deltas into an in-memory replay log, compacting every 100 events via adjacent-text coalescing
 * so mid-stream browser reloads recover the exact live assistant state seamlessly, while SQLite
 * writes happen once on turn completion, pause, or cancellation.
 */
import type { ToolStep } from "../shared/schemas.ts"

export type StreamDeltaEvent =
  | { readonly seq: number; readonly kind: "text"; readonly delta: string }
  | { readonly seq: number; readonly kind: "step"; readonly step: ToolStep }
  | { readonly seq: number; readonly kind: "status"; readonly status: "streaming" | "done" | "cancelled" | "error" }

export interface ActiveStreamRun {
  readonly runId: string
  readonly chatId: string
  readonly messageId: string
  readonly modelId: string
  readonly startedAtMs: number
  seq: number
  status: "streaming" | "done" | "cancelled" | "error"
  events: Array<StreamDeltaEvent>
  abortController: AbortController
}

export interface StreamReplaySnapshot {
  readonly runId: string
  readonly chatId: string
  readonly messageId: string
  readonly modelId: string
  readonly seq: number
  readonly status: "streaming" | "done" | "cancelled" | "error"
  readonly content: string
  readonly steps: ReadonlyArray<ToolStep>
}

export const COMPACT_EVERY_EVENTS = 100 as const

export function coalesceAdjacentTextDeltas(
  events: ReadonlyArray<StreamDeltaEvent>
): Array<StreamDeltaEvent> {
  const out: Array<StreamDeltaEvent> = []
  for (const ev of events) {
    const prev = out[out.length - 1]
    if (ev.kind === "text" && prev && prev.kind === "text") {
      out[out.length - 1] = {
        seq: ev.seq,
        kind: "text",
        delta: prev.delta + ev.delta
      }
    } else {
      out.push(ev)
    }
  }
  return out
}

export function materializeStreamEvents(events: ReadonlyArray<StreamDeltaEvent>): {
  readonly content: string
  readonly steps: ReadonlyArray<ToolStep>
} {
  let content = ""
  const stepById = new Map<string, ToolStep>()
  const stepOrder: Array<string> = []
  for (const ev of events) {
    if (ev.kind === "text") {
      content += ev.delta
    } else if (ev.kind === "step") {
      if (!stepById.has(ev.step.id)) {
        stepOrder.push(ev.step.id)
      }
      stepById.set(ev.step.id, ev.step)
    }
  }
  return {
    content,
    steps: stepOrder.map((id) => stepById.get(id)!).filter(Boolean)
  }
}

export class StreamReplayRegistry {
  private readonly byRunId = new Map<string, ActiveStreamRun>()
  private readonly byChatId = new Map<string, Set<string>>()

  createRun(params: {
    readonly runId: string
    readonly chatId: string
    readonly messageId: string
    readonly modelId: string
  }): ActiveStreamRun {
    const run: ActiveStreamRun = {
      runId: params.runId,
      chatId: params.chatId,
      messageId: params.messageId,
      modelId: params.modelId,
      startedAtMs: Date.now(),
      seq: 0,
      status: "streaming",
      events: [],
      abortController: new AbortController()
    }
    this.byRunId.set(run.runId, run)
    let set = this.byChatId.get(run.chatId)
    if (!set) {
      set = new Set()
      this.byChatId.set(run.chatId, set)
    }
    set.add(run.runId)
    return run
  }

  appendText(runId: string, delta: string): StreamDeltaEvent | null {
    const run = this.byRunId.get(runId)
    if (!run || run.status !== "streaming" || delta.length === 0) return null
    run.seq += 1
    const ev: StreamDeltaEvent = { seq: run.seq, kind: "text", delta }
    run.events.push(ev)
    if (run.events.length >= COMPACT_EVERY_EVENTS) {
      run.events = coalesceAdjacentTextDeltas(run.events)
    }
    return ev
  }

  appendStep(runId: string, step: ToolStep): StreamDeltaEvent | null {
    const run = this.byRunId.get(runId)
    if (!run || run.status !== "streaming") return null
    run.seq += 1
    const ev: StreamDeltaEvent = { seq: run.seq, kind: "step", step }
    run.events.push(ev)
    return ev
  }

  finishRun(
    runId: string,
    status: "done" | "cancelled" | "error"
  ): StreamReplaySnapshot | null {
    const run = this.byRunId.get(runId)
    if (!run) return null
    run.status = status
    run.seq += 1
    run.events.push({ seq: run.seq, kind: "status", status })
    run.events = coalesceAdjacentTextDeltas(run.events)
    const snap = this.snapshot(runId)
    this.byRunId.delete(runId)
    this.byChatId.get(run.chatId)?.delete(runId)
    return snap
  }

  cancelRun(runId: string): boolean {
    const run = this.byRunId.get(runId)
    if (!run) return false
    run.abortController.abort("cancelled_by_user")
    run.status = "cancelled"
    return true
  }

  getRun(runId: string): ActiveStreamRun | undefined {
    return this.byRunId.get(runId)
  }

  hasActiveRunForChat(chatId: string): boolean {
    const set = this.byChatId.get(chatId)
    return set !== undefined && set.size > 0
  }

  snapshot(runId: string): StreamReplaySnapshot | null {
    const run = this.byRunId.get(runId)
    if (!run) return null
    const materialized = materializeStreamEvents(run.events)
    return {
      runId: run.runId,
      chatId: run.chatId,
      messageId: run.messageId,
      modelId: run.modelId,
      seq: run.seq,
      status: run.status,
      content: materialized.content,
      steps: materialized.steps
    }
  }

  snapshotsForChat(chatId: string): ReadonlyArray<StreamReplaySnapshot> {
    const set = this.byChatId.get(chatId)
    if (!set) return []
    const out: Array<StreamReplaySnapshot> = []
    for (const runId of set) {
      const snap = this.snapshot(runId)
      if (snap) out.push(snap)
    }
    return out
  }
}
