// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q2 event domains, pure projections & isolated EventBus)
import { Context, Effect, Layer, ManagedRuntime, PubSub, Stream } from "effect"
/**
 * Agent Q Event-Sourced Session Log, Pure Projections & Isolated Event Bus
 * (`packages/agent/src/q/events.ts`, `MASTER_SPEC.md` §4.4).
 *
 * Enforces:
 * 1. `assistant/message` vs. `assistant/attempt`: cancelled turns, retried 429/5xx calls, and
 *    truncated SSE attempts remain in the forensic log as `assistant/attempt` and NEVER pollute
 *    `deriveProjectedMessages()`.
 * 2. Distinct Subagent Attribution: child agent words carry `source: { kind: "agent-message" }`
 *    while runtime settlement notices carry `source: { kind: "subagent-settled", form: "notice" }`.
 * 3. Pure Message Projections: plugins mask old outputs or offload images without mutating
 *    historical log events (`100%` `Snapshot B` prefix stability up to projection boundary).
 * 4. Defensively cloned `emit` snapshots + observer fault isolation (`catch`) so a throwing
 *    telemetry subscriber never aborts an active turn.
 */

export type QSubagentAttributionSource =
  | { readonly kind: "agent-message"; readonly senderSessionId: string }
  | { readonly kind: "subagent-settled"; readonly form: "notice"; readonly subagentId: string }
  | {
      readonly kind: "fast-path"
      readonly ruleId: string
      readonly tier: "reflex_canned" | "lookup_template" | "micro_classified"
      readonly latencyMs: number
    }

export type QSessionEvent =
  | { readonly seq: number; readonly type: "turn/start"; readonly turnId: string; readonly timestampMs: number }
  | { readonly seq: number; readonly type: "step/start"; readonly stepIndex: number; readonly timestampMs: number }
  | { readonly seq: number; readonly type: "system/message"; readonly content: string }
  | {
      readonly seq: number
      readonly type: "user/message"
      readonly content: string
      readonly source?: QSubagentAttributionSource | { readonly kind: "compact-checkpoint" } | undefined
    }
  | {
      readonly seq: number
      readonly type: "assistant/message"
      readonly content: string
      readonly reasoningContent?: string | undefined
      readonly toolCalls?: ReadonlyArray<{
        readonly id: string
        readonly name: string
        readonly argumentsJson: string
      }> | undefined
    }
  | {
      readonly seq: number
      readonly type: "assistant/attempt"
      readonly reason: "cancelled" | "http_retry" | "stream_interrupted" | "thinking_cap_retry"
      readonly partialContent?: string | undefined
      readonly partialReasoning?: string | undefined
      readonly tokensUsed: number
    }
  | {
      readonly seq: number
      readonly type: "tool/call"
      readonly callId: string
      readonly toolName: string
      readonly args: Readonly<Record<string, unknown>>
    }
  | {
      readonly seq: number
      readonly type: "tool/result"
      readonly callId: string
      readonly toolName: string
      readonly content: string
      readonly isError: boolean
    }
  | {
      readonly seq: number
      readonly type: "compaction/start"
      readonly compactionId: string
      readonly upToSeq: number
      readonly timestampMs: number
    }
  | {
      readonly seq: number
      readonly type: "compaction/summary"
      readonly compactionId: string
      readonly shadowedThroughSeq: number
      readonly renderedLedgerPrompt: string
    }
  | {
      readonly seq: number
      readonly type: "compaction/end"
      readonly compactionId: string
      readonly timestampMs: number
    }
  | {
      readonly seq: number
      readonly type: "image/offload"
      readonly targetSeq: number
      readonly artifactPath: string
    }
  | {
      readonly seq: number
      readonly type: "subagent/settled"
      readonly subagentId: string
      readonly status: "completed" | "failed" | "cancelled"
      readonly summary: string
      readonly source: QSubagentAttributionSource
    }
  | { readonly seq: number; readonly type: "step/end"; readonly stepIndex: number; readonly timestampMs: number }
  | { readonly seq: number; readonly type: "turn/end"; readonly turnId: string; readonly timestampMs: number }

export interface QDerivedChatMessage {
  readonly seq: number
  readonly role: "system" | "user" | "assistant" | "tool"
  readonly content: string
  readonly reasoningContent?: string | undefined
  readonly toolCallId?: string | undefined
  readonly toolCalls?: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly argumentsJson: string
  }> | undefined
  readonly attribution?: QSubagentAttributionSource | undefined
}

export type QMessageProjection = (
  messages: ReadonlyArray<QDerivedChatMessage>,
  rawEvents: ReadonlyArray<QSessionEvent>
) => ReadonlyArray<QDerivedChatMessage>

/**
 * Purely derives model-visible messages from the append-only `QSessionEvent` log:
 * - Honours settled `compaction/summary..compaction/end` brackets (`shadowedThroughSeq`).
 * - Excludes `assistant/attempt` records so aborted/retried attempts never poison context.
 * - Applies registered pure `QMessageProjection` transforms without mutating `events`.
 */
export const deriveProjectedMessages = (
  events: ReadonlyArray<QSessionEvent>,
  projections: ReadonlyArray<QMessageProjection> = []
): ReadonlyArray<QDerivedChatMessage> => {
  const closedCompactions = new Set<string>()
  for (const ev of events) {
    if (ev.type === "compaction/end") {
      closedCompactions.add(ev.compactionId)
    }
  }

  let activeShadowedThroughSeq = 0
  let latestCompactionMessage: QDerivedChatMessage | null = null
  for (const ev of events) {
    if (ev.type === "compaction/summary" && closedCompactions.has(ev.compactionId)) {
      activeShadowedThroughSeq = Math.max(activeShadowedThroughSeq, ev.shadowedThroughSeq)
      latestCompactionMessage = {
        seq: ev.seq,
        role: "user",
        content: ev.renderedLedgerPrompt
      }
    }
  }

  const base: Array<QDerivedChatMessage> = []
  for (const ev of events) {
    if (ev.type === "system/message") {
      base.push({ seq: ev.seq, role: "system", content: ev.content })
      continue
    }
    if (ev.seq <= activeShadowedThroughSeq) {
      continue
    }
    if (latestCompactionMessage && ev.seq > latestCompactionMessage.seq) {
      base.push(latestCompactionMessage)
      latestCompactionMessage = null
    }
    switch (ev.type) {
      case "user/message":
        base.push({
          seq: ev.seq,
          role: "user",
          content: ev.content,
          ...(ev.source && ev.source.kind !== "compact-checkpoint"
            ? { attribution: ev.source }
            : {})
        })
        break
      case "assistant/message":
        base.push({
          seq: ev.seq,
          role: "assistant",
          content: ev.content,
          ...(ev.reasoningContent ? { reasoningContent: ev.reasoningContent } : {}),
          ...(ev.toolCalls ? { toolCalls: ev.toolCalls } : {})
        })
        break
      case "tool/result":
        base.push({
          seq: ev.seq,
          role: "tool",
          content: ev.content,
          toolCallId: ev.callId
        })
        break
      case "subagent/settled":
        base.push({
          seq: ev.seq,
          role: "user",
          content:
            ev.source.kind === "agent-message"
              ? ev.summary
              : `[Subagent Notice · ${ev.subagentId} · ${ev.status}] ${ev.summary}`,
          attribution: ev.source
        })
        break
      default:
        // `assistant/attempt`, `turn/*`, `step/*`, and unclosed `compaction/*` never enter LLM context.
        break
    }
  }

  if (latestCompactionMessage) {
    base.push(latestCompactionMessage)
  }

  let current: ReadonlyArray<QDerivedChatMessage> = base
  for (const proj of projections) {
    current = proj(current, events)
  }
  return current
}

/**
 * Checks whether an orphaned `compaction/start` without a matching `compaction/end` exists
 * in the durable log (crash-safe compaction lock audit).
 */
export const findOrphanedCompactionLocks = (
  events: ReadonlyArray<QSessionEvent>
): ReadonlyArray<string> => {
  const openIds = new Set<string>()
  for (const ev of events) {
    if (ev.type === "compaction/start") openIds.add(ev.compactionId)
    if (ev.type === "compaction/end") openIds.delete(ev.compactionId)
  }
  return [...openIds]
}

export type QWaterfallMiddleware<P> = (payload: P, next: (updated: P) => Promise<P>) => Promise<P>
export type QSerialListener<P> = (payload: P) => Promise<void> | void
export type QEmitObserver<P> = (snapshot: Readonly<P>) => void

export interface QTopicEnvelope<P = unknown> {
  readonly topic: string
  readonly payload: Readonly<P>
}

export class QEventBus {
  private readonly runtime = ManagedRuntime.make(Layer.empty)
  private readonly pubsub: PubSub.PubSub<QTopicEnvelope>
  private readonly emitObservers = new Map<string, Set<QEmitObserver<unknown>>>()
  private readonly waterfalls = new Map<string, Array<QWaterfallMiddleware<unknown>>>()
  private readonly serials = new Map<string, Array<QSerialListener<unknown>>>()

  constructor(pubsub?: PubSub.PubSub<QTopicEnvelope>) {
    this.pubsub = pubsub ?? this.runtime.runSync(PubSub.sliding<QTopicEnvelope>(256))
  }

  static readonly make: Effect.Effect<QEventBus> = Effect.map(
    PubSub.sliding<QTopicEnvelope>(256),
    (pubsub) => new QEventBus(pubsub)
  )

  /** Reactive Effect `Stream` of cloned topic payloads backed by `PubSub` (#14519). */
  eventStream<P = unknown>(topic?: string): Stream.Stream<QTopicEnvelope<P>> {
    const base = Stream.fromPubSub(this.pubsub) as Stream.Stream<QTopicEnvelope<P>>
    return topic === undefined ? base : Stream.filter(base, (ev) => ev.topic === topic)
  }

  onEmit<P>(topic: string, observer: QEmitObserver<P>): () => void {
    let set = this.emitObservers.get(topic)
    if (!set) {
      set = new Set()
      this.emitObservers.set(topic, set)
    }
    const castObs = observer as QEmitObserver<unknown>
    set.add(castObs)
    return () => {
      set?.delete(castObs)
    }
  }

  /**
   * Emits a defensively deep-cloned snapshot so observers can never mutate live state,
   * isolating observer exceptions so a broken HUD/telemetry hook never aborts a turn.
   */
  emit<P extends Record<string, unknown> | ReadonlyArray<unknown> | string | number | boolean | null>(
    topic: string,
    payload: P
  ): void {
    try {
      PubSub.publishUnsafe(this.pubsub, {
        topic,
        payload: structuredClone(payload) as Readonly<unknown>
      })
    } catch {
      // ignore uncloneable payloads on pubsub mirror
    }
    const set = this.emitObservers.get(topic)
    if (!set || set.size === 0) return
    for (const obs of set) {
      try {
        const snapshot = structuredClone(payload) as Readonly<unknown>
        obs(snapshot)
      } catch {
        // Observer fault isolated by contract (`MASTER_SPEC.md` §4.1).
      }
    }
  }

  /** Effectful emit publishing to `PubSub` and notifying isolated sync observers (#14519). */
  emitEffect<
    P extends Record<string, unknown> | ReadonlyArray<unknown> | string | number | boolean | null
  >(topic: string, payload: P): Effect.Effect<void> {
    const self = this
    return Effect.gen(function*() {
      const cloned = structuredClone(payload) as Readonly<unknown>
      yield* PubSub.publish(self.pubsub, { topic, payload: cloned })
      const set = self.emitObservers.get(topic)
      if (!set || set.size === 0) return
      for (const obs of set) {
        try {
          obs(structuredClone(payload) as Readonly<unknown>)
        } catch {
          // Observer fault isolated by contract (`MASTER_SPEC.md` §4.1).
        }
      }
    })
  }

  onWaterfall<P>(topic: string, mw: QWaterfallMiddleware<P>): () => void {
    let arr = this.waterfalls.get(topic)
    if (!arr) {
      arr = []
      this.waterfalls.set(topic, arr)
    }
    const castMw = mw as QWaterfallMiddleware<unknown>
    arr.push(castMw)
    return () => {
      const idx = arr ? arr.indexOf(castMw) : -1
      if (idx >= 0) arr!.splice(idx, 1)
    }
  }

  async runWaterfall<P>(topic: string, initialPayload: P): Promise<P> {
    const chain = [...(this.waterfalls.get(topic) ?? [])] as Array<QWaterfallMiddleware<P>>
    const dispatch = async (index: number, current: P): Promise<P> => {
      const fn = chain[index]
      if (!fn) return current
      return fn(current, (nextVal) => dispatch(index + 1, nextVal))
    }
    return dispatch(0, initialPayload)
  }

  runWaterfallEffect<P>(topic: string, initialPayload: P): Effect.Effect<P> {
    return Effect.promise(() => this.runWaterfall(topic, initialPayload))
  }

  onSerial<P>(topic: string, listener: QSerialListener<P>): () => void {
    let arr = this.serials.get(topic)
    if (!arr) {
      arr = []
      this.serials.set(topic, arr)
    }
    const castFn = listener as QSerialListener<unknown>
    arr.push(castFn)
    return () => {
      const idx = arr ? arr.indexOf(castFn) : -1
      if (idx >= 0) arr!.splice(idx, 1)
    }
  }

  async runSerial<P>(topic: string, payload: P): Promise<void> {
    const list = [...(this.serials.get(topic) ?? [])] as Array<QSerialListener<P>>
    for (const fn of list) {
      await fn(payload)
    }
  }

  runSerialEffect<P>(topic: string, payload: P): Effect.Effect<void> {
    return Effect.promise(() => this.runSerial(topic, payload))
  }
}

export class QEventBusService extends Context.Service<
  QEventBusService,
  QEventBus
>()("@openagentsinc/agent/QEventBusService") {
  static readonly layer: Layer.Layer<QEventBusService> = Layer.effect(
    QEventBusService,
    QEventBus.make
  )
}
