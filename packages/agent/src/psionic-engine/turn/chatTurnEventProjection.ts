/**
 * Lossless `ChatTurnEvent` <-> `EngineTurnEvent` and `ChatProviderError` <-> `EngineTurnError`
 * projection helpers for `ChatSession` turns executed through `TurnLoopService` (`TC-03` / `#14956`).
 */
import type { CapabilityProvenanceItem } from "@openagentsinc/shared/plugin-vnext.ts"
import {
  EngineTurnEvent,
  PsionicProviderStreamError,
  type EngineDrivenRoundStepResult,
  type EngineTurnError,
  type EngineTurnMetrics,
  type EngineUsage
} from "../index.ts"
import { makeToolCallId, type TurnId } from "../contracts.ts"
import {
  ChatProviderError,
  ChatTurnEvent,
  type ChatDecoderHarnessEvent,
  type ChatHarnessMetrics,
  type ChatTurnMetrics,
  type ChatUsage
} from "../providers/index.ts"
import {
  attachRichToolResultMetadata,
  extractRichToolCallResultMetadata,
  type RichToolCallResultMetadata
} from "./turnHelpers.ts"

export interface DraftEventSideMeta {
  readonly index: number
  readonly deltaChars: number
  readonly partialArgs?: Readonly<Record<string, unknown>> | undefined
}

export interface ResultEventSideMeta {
  readonly summary: string
  readonly durationMs: number
  readonly richMetadata?: RichToolCallResultMetadata | undefined
}

export interface PendingDoneMetadata {
  readonly turnNumber: number
  readonly round: number
  readonly forcedSynthesis: boolean
  readonly schedulePostTurnWork: boolean
  readonly thoughtSignatureModelId?: string | undefined
  readonly sawUsage: boolean
  readonly cachedTokensDetails?:
    | { readonly device: number; readonly host: number; readonly l3: number }
    | undefined
  readonly observedContextTokens: number
  readonly chatMetrics?: ChatTurnMetrics | undefined
}

const ORIGINAL_CHAT_ERRORS = new WeakMap<object, ChatProviderError>()

export function toEngineProviderError(
  err: ChatProviderError,
  fallbackProvider: string
): PsionicProviderStreamError {
  const engineErr = new PsionicProviderStreamError({
    provider: err.provider ?? fallbackProvider,
    ...(err.status !== undefined ? { status: err.status } : {}),
    retryable: err.status === 429 || err.status === 529 || (err.status ?? 0) >= 500,
    message: err.message
  })
  ORIGINAL_CHAT_ERRORS.set(engineErr, err)
  return engineErr
}

export function fromEngineTurnError(
  err: EngineTurnError,
  fallbackProvider: string
): ChatProviderError {
  const original = ORIGINAL_CHAT_ERRORS.get(err)
  if (original) {
    return original
  }
  if (err._tag === "PsionicEngine.ProviderStreamError") {
    return new ChatProviderError({
      message: err.message,
      provider: err.provider || fallbackProvider,
      ...(err.status !== undefined ? { status: err.status } : {})
    })
  }
  if (err._tag === "PsionicEngine.HookBlockedError") {
    return new ChatProviderError({
      message: err.message,
      provider: "hook"
    })
  }
  if (err._tag === "PsionicEngine.PolicyDeniedError") {
    return new ChatProviderError({
      message: err.message,
      provider: fallbackProvider,
      code: err.code
    })
  }
  return new ChatProviderError({
    message: err.message,
    provider: fallbackProvider
  })
}

export class TurnEventSideMetadataStore {
  private draftSeq = 0
  private readonly drafts = new Map<string, DraftEventSideMeta>()
  private readonly results = new Map<string, ResultEventSideMeta>()
  private pendingDone: PendingDoneMetadata | undefined

  recordDraft(meta: DraftEventSideMeta): ReturnType<typeof makeToolCallId> {
    this.draftSeq += 1
    const id = makeToolCallId(`draft_${this.draftSeq}`)
    this.drafts.set(id, meta)
    return id
  }

  consumeDraft(id: string): DraftEventSideMeta | undefined {
    const hit = this.drafts.get(id)
    if (hit !== undefined) {
      this.drafts.delete(id)
    }
    return hit
  }

  recordResult(id: string, meta: ResultEventSideMeta): void {
    this.results.set(id, meta)
  }

  consumeResult(id: string): ResultEventSideMeta | undefined {
    const hit = this.results.get(id)
    if (hit !== undefined) {
      this.results.delete(id)
    }
    return hit
  }

  setPendingDone(meta: PendingDoneMetadata): void {
    this.pendingDone = meta
  }

  consumePendingDone(): PendingDoneMetadata | undefined {
    const cur = this.pendingDone
    this.pendingDone = undefined
    return cur
  }
}

export function emitChatEventThroughEngine(
  emitEngineEvent: (event: EngineTurnEvent) => void,
  turnId: TurnId,
  sideStore: TurnEventSideMetadataStore,
  event: ChatTurnEvent
): void {
  switch (event._tag) {
    case "Delta":
      emitEngineEvent(
        EngineTurnEvent.cases.Delta.make({
          turnId,
          text: event.text
        })
      )
      return
    case "ReasoningDelta":
      emitEngineEvent(
        EngineTurnEvent.cases.ReasoningDelta.make({
          turnId,
          text: event.text
        })
      )
      return
    case "ToolCallDraft": {
      const draftId = sideStore.recordDraft({
        index: event.index,
        deltaChars: event.deltaChars,
        partialArgs: event.partialArgs
      })
      emitEngineEvent(
        EngineTurnEvent.cases.ToolCallDraft.make({
          id: draftId,
          turnId,
          name: event.name,
          argumentsLength: event.argChars
        })
      )
      return
    }
    case "ToolCallReady":
      emitEngineEvent(
        EngineTurnEvent.cases.ToolCallReady.make({
          turnId,
          call: {
            id: event.call.id,
            name: event.call.name,
            arguments: event.call.arguments,
            ...(event.call.thoughtSignature !== undefined
              ? { thoughtSignature: event.call.thoughtSignature }
              : {})
          }
        })
      )
      return
    case "ToolCallStart":
      emitEngineEvent(
        EngineTurnEvent.cases.ToolCallStart.make({
          id: event.id,
          turnId: event.turnId ?? turnId,
          name: event.name,
          summary: event.summary,
          ...(event.rawArgs !== undefined ? { rawArgs: event.rawArgs } : {})
        })
      )
      return
    case "ToolCallProgress":
      emitEngineEvent(
        EngineTurnEvent.cases.ToolCallProgress.make({
          id: event.id,
          turnId: event.turnId ?? turnId,
          name: event.name,
          detail: event.detail,
          ...(event.chunk !== undefined ? { chunk: event.chunk } : {}),
          ...(event.stream !== undefined ? { stream: event.stream } : {}),
          ...(event.elapsedMs !== undefined ? { elapsedMs: event.elapsedMs } : {}),
          ...(event.timeoutMs !== undefined ? { timeoutMs: event.timeoutMs } : {}),
          ...(event.totalBytes !== undefined ? { totalBytes: event.totalBytes } : {}),
          ...(event.totalLines !== undefined ? { totalLines: event.totalLines } : {}),
          ...(event.progressPercent !== undefined ? { progressPercent: event.progressPercent } : {}),
          ...(event.subagent !== undefined ? { subagent: event.subagent } : {})
        })
      )
      return
    case "ToolCallResult":
      sideStore.recordResult(event.id, {
        summary: event.summary,
        durationMs: event.durationMs,
        richMetadata: extractRichToolCallResultMetadata(event)
      })
      emitEngineEvent(
        EngineTurnEvent.cases.ToolCallResult.make({
          id: event.id,
          turnId: event.turnId ?? turnId,
          name: event.name,
          ok: event.ok,
          preview: event.preview,
          ...(event.mutated !== undefined ? { mutated: event.mutated } : {})
        })
      )
      return
    case "SystemOneNotice":
      emitEngineEvent(
        EngineTurnEvent.cases.SystemOneNotice.make({
          turnId,
          component: event.component,
          summary: event.summary,
          latencyMs: event.latencyMs,
          fallback: event.fallback
        })
      )
      return
    case "Done":
      return
  }
}

export function buildEngineDoneStepFromChatState(input: {
  readonly sideStore: TurnEventSideMetadataStore
  readonly turnNumber: number
  readonly round: number
  readonly finalText: string
  readonly reasoning: string
  readonly reasoningEncryptedContent?: string | undefined
  readonly reasoningItemId?: string | undefined
  readonly thoughtSignature?: string | undefined
  readonly thoughtSignatureModelId?: string | undefined
  readonly forcedSynthesis: boolean
  readonly schedulePostTurnWork: boolean
  readonly sawUsage: boolean
  readonly totalInput: number
  readonly totalOutput: number
  readonly sawCachedInput: boolean
  readonly totalCachedInput: number
  readonly sawCachedDetails: boolean
  readonly totalCachedDevice: number
  readonly totalCachedHost: number
  readonly totalCachedL3: number
  readonly sawRetractions: boolean
  readonly totalRetractions: number
  readonly observedContextTokens: number
  readonly latestMetrics?: ChatTurnMetrics | undefined
  readonly capabilityProvenance?: ReadonlyArray<CapabilityProvenanceItem> | undefined
}): Extract<EngineDrivenRoundStepResult, { readonly kind: "done" }> {
  input.sideStore.setPendingDone({
    turnNumber: input.turnNumber,
    round: input.round,
    forcedSynthesis: input.forcedSynthesis,
    schedulePostTurnWork: input.schedulePostTurnWork,
    thoughtSignatureModelId: input.thoughtSignatureModelId,
    sawUsage: input.sawUsage,
    cachedTokensDetails: input.sawCachedDetails
      ? {
          device: input.totalCachedDevice,
          host: input.totalCachedHost,
          l3: input.totalCachedL3
        }
      : undefined,
    observedContextTokens: input.observedContextTokens,
    chatMetrics: input.latestMetrics
  })

  const engineUsage: EngineUsage | undefined = input.sawUsage
    ? {
        inputTokens: input.totalInput,
        outputTokens: input.totalOutput,
        ...(input.sawCachedInput ? { cachedInputTokens: input.totalCachedInput } : {}),
        ...(input.sawCachedDetails
          ? {
              cachedTokensDetails: {
                device: input.totalCachedDevice,
                host: input.totalCachedHost,
                l3: input.totalCachedL3
              }
            }
          : {}),
        ...(input.sawRetractions ? { numRetractions: input.totalRetractions } : {})
      }
    : undefined

  const m = input.latestMetrics
  const engineMetrics: EngineTurnMetrics | undefined =
    m !== undefined
      ? {
          totalMs: m.elapsedMs,
          outputTokPerSec: m.tokensPerSecond,
          ...(m.ttftMs !== undefined ? { ttftMs: m.ttftMs } : {}),
          ...(m.wireVersion !== undefined ? { wireVersion: m.wireVersion } : {}),
          ...(m.stopDetail !== undefined ? { stopDetail: m.stopDetail } : {}),
          ...(m.numRetractions !== undefined ? { numRetractions: m.numRetractions } : {}),
          ...(m.retractedTokens !== undefined ? { retractedTokens: m.retractedTokens } : {}),
          ...(m.jumpForwardTokens !== undefined ? { jumpForwardTokens: m.jumpForwardTokens } : {}),
          ...(m.eosFallback !== undefined ? { eosFallback: m.eosFallback } : {}),
          ...(m.execVmReceipts !== undefined ? { execVmReceipts: m.execVmReceipts } : {})
        }
      : undefined

  return {
    kind: "done",
    finalText: input.finalText,
    reasoning: input.reasoning,
    ...(input.reasoningItemId ? { reasoningItemId: input.reasoningItemId } : {}),
    ...(input.reasoningEncryptedContent
      ? { reasoningEncryptedContent: input.reasoningEncryptedContent }
      : {}),
    ...(input.thoughtSignature ? { thoughtSignature: input.thoughtSignature } : {}),
    ...(engineUsage ? { usage: engineUsage } : {}),
    ...(engineMetrics ? { metrics: engineMetrics } : {}),
    roundsExecuted: input.round + 1,
    ...(input.capabilityProvenance ? { capabilityProvenance: input.capabilityProvenance } : {})
  }
}

export function reconstructChatUsageAndMetricsFromEngineDone(
  ev: Extract<EngineTurnEvent, { readonly _tag: "Done" }>,
  pendingMeta: PendingDoneMetadata | undefined
): {
  readonly usage: ChatUsage | undefined
  readonly metrics: ChatTurnMetrics | undefined
  readonly harness: ChatHarnessMetrics | undefined
} {
  const hasEngineUsage = ev.usage !== undefined
  const shouldEmitUsage =
    hasEngineUsage &&
    (pendingMeta === undefined ||
      pendingMeta.sawUsage ||
      ev.usage!.inputTokens > 0 ||
      ev.usage!.outputTokens > 0 ||
      ev.usage!.cachedInputTokens !== undefined)

  const cachedDetails = ev.usage?.cachedTokensDetails
    ? {
        device: ev.usage.cachedTokensDetails.device ?? 0,
        host: ev.usage.cachedTokensDetails.host ?? 0,
        l3: ev.usage.cachedTokensDetails.l3 ?? 0
      }
    : pendingMeta?.cachedTokensDetails

  const observedContext =
    pendingMeta && pendingMeta.observedContextTokens > 0
      ? pendingMeta.observedContextTokens
      : undefined

  const usage: ChatUsage | undefined =
    shouldEmitUsage && ev.usage
      ? {
          inputTokens: ev.usage.inputTokens,
          outputTokens: ev.usage.outputTokens,
          ...(ev.usage.cachedInputTokens !== undefined
            ? { cachedInputTokens: ev.usage.cachedInputTokens }
            : {}),
          ...(cachedDetails !== undefined ? { cachedTokensDetails: cachedDetails } : {}),
          ...(ev.usage.numRetractions !== undefined
            ? { numRetractions: ev.usage.numRetractions }
            : {}),
          ...(observedContext !== undefined ? { contextTokens: observedContext } : {})
        }
      : undefined

  const baseChatMetrics = pendingMeta?.chatMetrics
  const decoderHarnessEvents: ReadonlyArray<ChatDecoderHarnessEvent> | undefined =
    baseChatMetrics?.decoderHarnessEvents
  const harness = baseChatMetrics?.harness

  const metrics: ChatTurnMetrics | undefined =
    ev.metrics !== undefined
      ? {
          tokensPerSecond: ev.metrics.outputTokPerSec ?? baseChatMetrics?.tokensPerSecond ?? 0,
          outputTokens: baseChatMetrics?.outputTokens ?? ev.usage?.outputTokens ?? 0,
          elapsedMs: ev.metrics.totalMs,
          ...(ev.metrics.ttftMs !== undefined
            ? { ttftMs: ev.metrics.ttftMs }
            : baseChatMetrics?.ttftMs !== undefined
              ? { ttftMs: baseChatMetrics.ttftMs }
              : {}),
          ...(baseChatMetrics?.avgAccept !== undefined
            ? { avgAccept: baseChatMetrics.avgAccept }
            : {}),
          estimated: baseChatMetrics?.estimated ?? false,
          ...(harness !== undefined ? { harness } : {}),
          ...(ev.metrics.wireVersion !== undefined
            ? { wireVersion: ev.metrics.wireVersion }
            : baseChatMetrics?.wireVersion !== undefined
              ? { wireVersion: baseChatMetrics.wireVersion }
              : {}),
          ...(ev.metrics.stopDetail !== undefined
            ? { stopDetail: ev.metrics.stopDetail }
            : baseChatMetrics?.stopDetail !== undefined
              ? { stopDetail: baseChatMetrics.stopDetail }
              : {}),
          ...(ev.metrics.numRetractions !== undefined
            ? { numRetractions: ev.metrics.numRetractions }
            : baseChatMetrics?.numRetractions !== undefined
              ? { numRetractions: baseChatMetrics.numRetractions }
              : {}),
          ...(ev.metrics.retractedTokens !== undefined
            ? { retractedTokens: ev.metrics.retractedTokens }
            : baseChatMetrics?.retractedTokens !== undefined
              ? { retractedTokens: baseChatMetrics.retractedTokens }
              : {}),
          ...(ev.metrics.jumpForwardTokens !== undefined
            ? { jumpForwardTokens: ev.metrics.jumpForwardTokens }
            : baseChatMetrics?.jumpForwardTokens !== undefined
              ? { jumpForwardTokens: baseChatMetrics.jumpForwardTokens }
              : {}),
          ...(ev.metrics.eosFallback !== undefined
            ? { eosFallback: ev.metrics.eosFallback }
            : baseChatMetrics?.eosFallback !== undefined
              ? { eosFallback: baseChatMetrics.eosFallback }
              : {}),
          ...(ev.metrics.execVmReceipts !== undefined
            ? { execVmReceipts: ev.metrics.execVmReceipts }
            : baseChatMetrics?.execVmReceipts !== undefined
              ? { execVmReceipts: baseChatMetrics.execVmReceipts }
              : {}),
          ...(decoderHarnessEvents !== undefined ? { decoderHarnessEvents } : {})
        }
      : baseChatMetrics

  return { usage, metrics, harness }
}

export function projectEngineEventToChatEvent(
  ev: EngineTurnEvent,
  sideStore: TurnEventSideMetadataStore,
  commitDone: (doneEv: Extract<EngineTurnEvent, { readonly _tag: "Done" }>) => ChatTurnEvent
): ChatTurnEvent | undefined {
  switch (ev._tag) {
    case "Delta":
      return ChatTurnEvent.cases.Delta.make({ text: ev.text })
    case "ReasoningDelta":
      return ChatTurnEvent.cases.ReasoningDelta.make({ text: ev.text })
    case "ToolCallDraft": {
      const draftMeta = sideStore.consumeDraft(ev.id)
      return ChatTurnEvent.cases.ToolCallDraft.make({
        index: draftMeta?.index ?? 0,
        name: ev.name,
        argChars: ev.argumentsLength,
        deltaChars: draftMeta?.deltaChars ?? 0,
        ...(draftMeta?.partialArgs !== undefined ? { partialArgs: draftMeta.partialArgs } : {})
      })
    }
    case "ToolCallReady":
      // `ChatSession.streamTurn` executes ready tools speculatively and emits `ToolCallStart` /
      // `ToolCallProgress` / `ToolCallResult` rather than raw `ToolCallReady` wire frames.
      return undefined
    case "ToolCallStart":
      return ChatTurnEvent.cases.ToolCallStart.make({
        id: ev.id,
        ...(ev.turnId !== undefined ? { turnId: ev.turnId } : {}),
        name: ev.name,
        summary: ev.summary,
        ...(ev.rawArgs !== undefined ? { rawArgs: ev.rawArgs } : {})
      })
    case "ToolCallProgress":
      return ChatTurnEvent.cases.ToolCallProgress.make({
        id: ev.id,
        ...(ev.turnId !== undefined ? { turnId: ev.turnId } : {}),
        name: ev.name,
        detail: ev.detail,
        ...(ev.chunk !== undefined ? { chunk: ev.chunk } : {}),
        ...(ev.stream !== undefined ? { stream: ev.stream } : {}),
        ...(ev.elapsedMs !== undefined ? { elapsedMs: ev.elapsedMs } : {}),
        ...(ev.timeoutMs !== undefined ? { timeoutMs: ev.timeoutMs } : {}),
        ...(ev.totalBytes !== undefined ? { totalBytes: ev.totalBytes } : {}),
        ...(ev.totalLines !== undefined ? { totalLines: ev.totalLines } : {}),
        ...(ev.progressPercent !== undefined ? { progressPercent: ev.progressPercent } : {}),
        ...(ev.subagent !== undefined ? { subagent: ev.subagent } : {})
      })
    case "ToolCallResult": {
      const resMeta = sideStore.consumeResult(ev.id)
      return attachRichToolResultMetadata(
        ChatTurnEvent.cases.ToolCallResult.make({
          id: ev.id,
          ...(ev.turnId !== undefined ? { turnId: ev.turnId } : {}),
          name: ev.name,
          summary: resMeta?.summary ?? "",
          preview: ev.preview,
          ok: ev.ok,
          durationMs: resMeta?.durationMs ?? 0,
          ...(ev.mutated !== undefined ? { mutated: ev.mutated } : {})
        }),
        resMeta?.richMetadata
      )
    }
    case "SystemOneNotice":
      return ChatTurnEvent.cases.SystemOneNotice.make({
        component: ev.component,
        summary: ev.summary,
        latencyMs: ev.latencyMs,
        fallback: ev.fallback
      })
    case "TurnCompleted":
      return undefined
    case "Done":
      return commitDone(ev)
  }
}
