import * as Option from "effect/Option"
import type { ToolWireDefinition } from "../../tools/workspaceTools.ts"
import {
  ResponsesToolKind,
  decodeUnknownJsonString,
  asRecord,
  nonEmptyString,
  nonNegInt,
  wrapCustomToolInputAsArgumentsJson,
  extractCustomToolInput,
  extractUsageWithCacheTelemetry,
  extractPsionicTelemetry,
  collectPartsText,
  OUTPUT_TEXT_TYPES,
  extractReasoningItemText,
  parseStreamErrorRecord,
  type ProbedEndpointCapabilities,
  type ProbedServerInfoSummary,
  type ResponsesParsedToolCallDelta,
  type ResponsesParsedSseChunk,
  type ResponsesNonStreamingParsedResult
} from "./responsesCodec.ts"
interface TrackedResponsesToolCall {
  readonly slot: number
  itemId?: string | undefined
  outputIndex?: number | undefined
  callId: string
  name: string
  kind: ResponsesToolKind
  streamedRawArgs: string
  openedCustomJsonWrapper: boolean
  closed: boolean
}

export interface ResponsesSseStateMachine {
  push(rawData: string, sseEventType?: string): ResponsesParsedSseChunk | undefined
  parseJson(rawJson: unknown, sseEventType?: string): ResponsesParsedSseChunk | undefined
  hasCompletedItems(): boolean
  getResponseId(): string | undefined
}

export function createResponsesSseStateMachine(
  options: {
    readonly customToolNames?: ReadonlySet<string> | undefined
  } = {}
): ResponsesSseStateMachine {
  const customToolNames = options.customToolNames ?? new Set<string>()
  let nextSlot = 0
  const callsBySlot = new Map<number, TrackedResponsesToolCall>()
  const slotByItemId = new Map<string, number>()
  const slotByOutputIndex = new Map<number, number>()
  const slotByCallId = new Map<string, number>()
  let sawTextDeltas = false
  let sawReasoningDeltas = false
  let completedItemCount = 0
  let latestResponseId: string | undefined
  let latestReasoningItemId: string | undefined
  let latestEncryptedContent: string | undefined

  const lookupOrCreateCall = (input: {
    readonly itemId?: string | undefined
    readonly outputIndex?: number | undefined
    readonly callId?: string | undefined
    readonly name?: string | undefined
    readonly kind?: ResponsesToolKind | undefined
  }): TrackedResponsesToolCall => {
    let slot: number | undefined
    if (input.itemId !== undefined) slot = slotByItemId.get(input.itemId)
    if (slot === undefined && input.callId !== undefined) slot = slotByCallId.get(input.callId)
    if (slot === undefined && input.outputIndex !== undefined) {
      slot = slotByOutputIndex.get(input.outputIndex)
    }

    const inferredKind: ResponsesToolKind =
      input.kind ?? (input.name && customToolNames.has(input.name) ? "custom" : "function")

    if (slot !== undefined) {
      const existing = callsBySlot.get(slot)!
      if (input.itemId) {
        existing.itemId = input.itemId
        slotByItemId.set(input.itemId, slot)
      }
      if (input.outputIndex !== undefined) {
        existing.outputIndex = input.outputIndex
        slotByOutputIndex.set(input.outputIndex, slot)
      }
      if (input.callId) {
        existing.callId = input.callId
        slotByCallId.set(input.callId, slot)
      }
      if (input.name) {
        existing.name = input.name
      }
      if (input.kind) {
        existing.kind = input.kind
      } else if (existing.name && customToolNames.has(existing.name)) {
        existing.kind = "custom"
      }
      return existing
    }

    const freshSlot = nextSlot
    nextSlot += 1
    const callId = input.callId ?? input.itemId ?? `call_${freshSlot}`
    const created: TrackedResponsesToolCall = {
      slot: freshSlot,
      itemId: input.itemId,
      outputIndex: input.outputIndex,
      callId,
      name: input.name ?? "",
      kind: inferredKind,
      streamedRawArgs: "",
      openedCustomJsonWrapper: false,
      closed: false
    }
    callsBySlot.set(freshSlot, created)
    if (input.itemId) slotByItemId.set(input.itemId, freshSlot)
    if (input.outputIndex !== undefined) slotByOutputIndex.set(input.outputIndex, freshSlot)
    slotByCallId.set(callId, freshSlot)
    return created
  }

  const finalizeFunctionCall = (
    call: TrackedResponsesToolCall,
    finalArgsRaw: string | undefined
  ): ResponsesParsedToolCallDelta => {
    const finalArgs =
      finalArgsRaw !== undefined
        ? finalArgsRaw
        : call.streamedRawArgs.length > 0
          ? call.streamedRawArgs
          : "{}"
    let argumentsDelta: string | undefined
    let argumentsReplace: string | undefined
    if (call.streamedRawArgs.length === 0) {
      const normalized = finalArgs.length > 0 ? finalArgs : "{}"
      call.streamedRawArgs = normalized
      argumentsDelta = normalized
    } else if (finalArgs.startsWith(call.streamedRawArgs)) {
      const rem = finalArgs.slice(call.streamedRawArgs.length)
      call.streamedRawArgs = finalArgs
      if (rem.length > 0) argumentsDelta = rem
    } else if (finalArgs.length > 0 && finalArgs !== call.streamedRawArgs) {
      call.streamedRawArgs = finalArgs
      argumentsReplace = finalArgs
    }
    call.closed = true
    return {
      index: call.slot,
      id: call.callId,
      ...(call.name ? { name: call.name } : {}),
      kind: "function",
      ...(argumentsDelta !== undefined ? { argumentsDelta } : {}),
      ...(argumentsReplace !== undefined ? { argumentsReplace } : {})
    }
  }

  const finalizeCustomCall = (
    call: TrackedResponsesToolCall,
    finalInputRaw: string | undefined
  ): ResponsesParsedToolCallDelta => {
    const finalInput = finalInputRaw !== undefined ? finalInputRaw : call.streamedRawArgs
    let argumentsDelta: string | undefined
    let argumentsReplace: string | undefined
    if (!call.openedCustomJsonWrapper) {
      call.openedCustomJsonWrapper = true
      call.streamedRawArgs = finalInput
      argumentsDelta = wrapCustomToolInputAsArgumentsJson(finalInput)
    } else if (finalInput.startsWith(call.streamedRawArgs)) {
      const rem = finalInput.slice(call.streamedRawArgs.length)
      call.streamedRawArgs = finalInput
      const escapedRem = JSON.stringify(rem).slice(1, -1)
      argumentsDelta = `${escapedRem}"}`
    } else {
      call.streamedRawArgs = finalInput
      argumentsReplace = wrapCustomToolInputAsArgumentsJson(finalInput)
    }
    call.closed = true
    return {
      index: call.slot,
      id: call.callId,
      ...(call.name ? { name: call.name } : {}),
      kind: "custom",
      ...(argumentsDelta !== undefined ? { argumentsDelta } : {}),
      ...(argumentsReplace !== undefined ? { argumentsReplace } : {})
    }
  }

  const parseJson = (
    rawJson: unknown,
    sseEventType?: string
  ): ResponsesParsedSseChunk | undefined => {
    const rec = asRecord(rawJson)
    if (!rec) return undefined

    const eventType = nonEmptyString(rec["type"]) ?? nonEmptyString(sseEventType)

    if (
      eventType === "error" ||
      (rec["error"] !== undefined &&
        rec["error"] !== null &&
        eventType !== "response.completed" &&
        eventType !== "response.incomplete" &&
        eventType !== "response.created" &&
        eventType !== "response.in_progress")
    ) {
      return {
        streamError: parseStreamErrorRecord(asRecord(rec["error"]), rec)
      }
    }

    if (eventType === "response.failed") {
      const resp = asRecord(rec["response"])
      const errObj = asRecord(resp?.["error"]) ?? asRecord(rec["error"])
      return {
        streamError: parseStreamErrorRecord(errObj, resp ?? rec),
        finishReason: "error",
        done: true
      }
    }

    if (
      eventType === "response.created" ||
      eventType === "response.in_progress" ||
      eventType === "response.queued"
    ) {
      const respObj = asRecord(rec["response"])
      const rid = nonEmptyString(respObj?.["id"]) ?? nonEmptyString(rec["response_id"])
      if (rid) latestResponseId = rid
      return undefined
    }

    if (eventType === "response.output_text.delta") {
      const delta = typeof rec["delta"] === "string" ? rec["delta"] : undefined
      if (!delta || delta.length === 0) return undefined
      sawTextDeltas = true
      return { delta }
    }

    if (eventType === "response.output_text.done") {
      completedItemCount += 1
      if (sawTextDeltas) return undefined
      const text = nonEmptyString(rec["text"])
      if (!text) return undefined
      sawTextDeltas = true
      return { delta: text }
    }

    if (
      eventType === "response.reasoning_summary_text.delta" ||
      eventType === "response.reasoning_text.delta"
    ) {
      const itemId = nonEmptyString(rec["item_id"])
      if (itemId) latestReasoningItemId = itemId
      const delta = typeof rec["delta"] === "string" ? rec["delta"] : undefined
      if (!delta || delta.length === 0) return undefined
      sawReasoningDeltas = true
      return {
        reasoningDelta: delta,
        ...(latestReasoningItemId ? { reasoningItemId: latestReasoningItemId } : {})
      }
    }

    if (
      eventType === "response.reasoning_summary_text.done" ||
      eventType === "response.reasoning_text.done"
    ) {
      const itemId = nonEmptyString(rec["item_id"])
      if (itemId) latestReasoningItemId = itemId
      if (sawReasoningDeltas) {
        return latestReasoningItemId ? { reasoningItemId: latestReasoningItemId } : undefined
      }
      const text = nonEmptyString(rec["text"])
      if (!text) return undefined
      sawReasoningDeltas = true
      return {
        reasoningDelta: text,
        ...(latestReasoningItemId ? { reasoningItemId: latestReasoningItemId } : {})
      }
    }

    if (eventType === "response.output_item.added") {
      const item = asRecord(rec["item"])
      if (!item) return undefined
      const outputIndex = nonNegInt(rec["output_index"])
      const itemType = nonEmptyString(item["type"])

      if (itemType === "reasoning") {
        const id = nonEmptyString(item["id"])
        const enc = nonEmptyString(item["encrypted_content"])
        if (id) latestReasoningItemId = id
        if (enc) latestEncryptedContent = enc
        if (!id && !enc) return undefined
        return {
          ...(id ? { reasoningItemId: id } : {}),
          ...(enc ? { reasoningEncryptedContent: enc } : {})
        }
      }

      if (itemType === "function_call" || itemType === "custom_tool_call") {
        const kind: ResponsesToolKind = itemType === "custom_tool_call" ? "custom" : "function"
        const call = lookupOrCreateCall({
          itemId: nonEmptyString(item["id"]),
          outputIndex,
          callId: nonEmptyString(item["call_id"]),
          name: nonEmptyString(item["name"]),
          kind
        })
        let argumentsDelta: string | undefined
        if (kind === "function") {
          const initArgs = nonEmptyString(item["arguments"])
          if (initArgs && call.streamedRawArgs.length === 0) {
            call.streamedRawArgs = initArgs
            argumentsDelta = initArgs
          }
        } else {
          const initInput = nonEmptyString(item["input"])
          if (initInput && !call.openedCustomJsonWrapper) {
            call.openedCustomJsonWrapper = true
            call.streamedRawArgs = initInput
            argumentsDelta = `{"input":${JSON.stringify(initInput).slice(0, -1)}`
          }
        }
        return {
          toolCallDeltas: [
            {
              index: call.slot,
              id: call.callId,
              ...(call.name ? { name: call.name } : {}),
              kind,
              ...(argumentsDelta !== undefined ? { argumentsDelta } : {})
            }
          ]
        }
      }
      return undefined
    }

    if (eventType === "response.function_call_arguments.delta") {
      const call = lookupOrCreateCall({
        itemId: nonEmptyString(rec["item_id"]),
        outputIndex: nonNegInt(rec["output_index"]),
        callId: nonEmptyString(rec["call_id"]),
        name: nonEmptyString(rec["name"]),
        kind: "function"
      })
      const deltaStr = typeof rec["delta"] === "string" ? rec["delta"] : ""
      if (deltaStr.length > 0) {
        call.streamedRawArgs += deltaStr
      }
      return {
        toolCallDeltas: [
          {
            index: call.slot,
            id: call.callId,
            ...(call.name ? { name: call.name } : {}),
            kind: "function",
            ...(deltaStr.length > 0 ? { argumentsDelta: deltaStr } : {})
          }
        ]
      }
    }

    if (eventType === "response.function_call_arguments.done") {
      completedItemCount += 1
      const call = lookupOrCreateCall({
        itemId: nonEmptyString(rec["item_id"]),
        outputIndex: nonNegInt(rec["output_index"]),
        callId: nonEmptyString(rec["call_id"]),
        name: nonEmptyString(rec["name"])
      })
      const wasClosed = call.closed
      if (wasClosed) return undefined
      const delta =
        call.kind === "custom"
          ? finalizeCustomCall(
              call,
              typeof rec["arguments"] === "string"
                ? extractCustomToolInput(rec["arguments"])
                : undefined
            )
          : finalizeFunctionCall(
              call,
              typeof rec["arguments"] === "string" ? rec["arguments"] : undefined
            )
      return {
        toolCallDeltas: [delta],
        toolCallBlockStoppedIndex: call.slot
      }
    }

    if (eventType === "response.custom_tool_call_input.delta") {
      const call = lookupOrCreateCall({
        itemId: nonEmptyString(rec["item_id"]),
        outputIndex: nonNegInt(rec["output_index"]),
        callId: nonEmptyString(rec["call_id"]),
        name: nonEmptyString(rec["name"]),
        kind: "custom"
      })
      const deltaStr = typeof rec["delta"] === "string" ? rec["delta"] : ""
      let argumentsDelta: string | undefined
      if (deltaStr.length > 0) {
        call.streamedRawArgs += deltaStr
        if (!call.openedCustomJsonWrapper) {
          call.openedCustomJsonWrapper = true
          argumentsDelta = `{"input":${JSON.stringify(deltaStr).slice(0, -1)}`
        } else {
          argumentsDelta = JSON.stringify(deltaStr).slice(1, -1)
        }
      }
      return {
        toolCallDeltas: [
          {
            index: call.slot,
            id: call.callId,
            ...(call.name ? { name: call.name } : {}),
            kind: "custom",
            ...(argumentsDelta !== undefined ? { argumentsDelta } : {})
          }
        ]
      }
    }

    if (eventType === "response.custom_tool_call_input.done") {
      completedItemCount += 1
      const call = lookupOrCreateCall({
        itemId: nonEmptyString(rec["item_id"]),
        outputIndex: nonNegInt(rec["output_index"]),
        callId: nonEmptyString(rec["call_id"]),
        name: nonEmptyString(rec["name"]),
        kind: "custom"
      })
      if (call.closed) return undefined
      const delta = finalizeCustomCall(
        call,
        typeof rec["input"] === "string" ? rec["input"] : undefined
      )
      return {
        toolCallDeltas: [delta],
        toolCallBlockStoppedIndex: call.slot
      }
    }

    if (eventType === "response.output_item.done") {
      completedItemCount += 1
      const item = asRecord(rec["item"])
      if (!item) return undefined
      const outputIndex = nonNegInt(rec["output_index"])
      const itemType = nonEmptyString(item["type"])

      if (itemType === "reasoning") {
        const id = nonEmptyString(item["id"])
        const enc = nonEmptyString(item["encrypted_content"])
        if (id) latestReasoningItemId = id
        if (enc) latestEncryptedContent = enc
        let reasoningDelta: string | undefined
        if (!sawReasoningDeltas) {
          const fullReasoning = extractReasoningItemText(item)
          if (fullReasoning.length > 0) {
            sawReasoningDeltas = true
            reasoningDelta = fullReasoning
          }
        }
        if (!id && !enc && !reasoningDelta) return undefined
        return {
          ...(reasoningDelta ? { reasoningDelta } : {}),
          ...(latestReasoningItemId ? { reasoningItemId: latestReasoningItemId } : {}),
          ...(latestEncryptedContent ? { reasoningEncryptedContent: latestEncryptedContent } : {})
        }
      }

      if (itemType === "message") {
        if (sawTextDeltas) return undefined
        const fullText = collectPartsText(item["content"], OUTPUT_TEXT_TYPES)
        if (fullText.length === 0) return undefined
        sawTextDeltas = true
        return { delta: fullText }
      }

      if (itemType === "function_call" || itemType === "custom_tool_call") {
        const kind: ResponsesToolKind = itemType === "custom_tool_call" ? "custom" : "function"
        const call = lookupOrCreateCall({
          itemId: nonEmptyString(item["id"]),
          outputIndex,
          callId: nonEmptyString(item["call_id"]),
          name: nonEmptyString(item["name"]),
          kind
        })
        if (call.closed) return undefined
        const delta =
          kind === "custom"
            ? finalizeCustomCall(
                call,
                typeof item["input"] === "string" ? item["input"] : undefined
              )
            : finalizeFunctionCall(
                call,
                typeof item["arguments"] === "string" ? item["arguments"] : undefined
              )
        return {
          toolCallDeltas: [delta],
          toolCallBlockStoppedIndex: call.slot
        }
      }

      return undefined
    }

    if (eventType === "response.completed" || eventType === "response.incomplete") {
      const resp = asRecord(rec["response"]) ?? rec
      const metaInfo = asRecord(resp["meta_info"]) ?? asRecord(rec["meta_info"])
      const usage = extractUsageWithCacheTelemetry(resp["usage"] ?? rec["usage"], metaInfo)
      const telemetry = extractPsionicTelemetry(rec, resp)

      let fallbackDelta = ""
      let fallbackReasoning = ""
      const pendingDeltas: Array<ResponsesParsedToolCallDelta> = []
      const stoppedSlots: Array<number> = []

      if (Array.isArray(resp["output"])) {
        for (let idx = 0; idx < resp["output"].length; idx += 1) {
          const item = asRecord(resp["output"][idx])
          if (!item) continue
          const itemType = nonEmptyString(item["type"])
          if (itemType === "reasoning") {
            const id = nonEmptyString(item["id"])
            const enc = nonEmptyString(item["encrypted_content"])
            if (id) latestReasoningItemId = id
            if (enc) latestEncryptedContent = enc
            if (!sawReasoningDeltas) {
              const rText = extractReasoningItemText(item)
              if (rText.length > 0) fallbackReasoning += rText
            }
          } else if (itemType === "message" && !sawTextDeltas) {
            const mText = collectPartsText(item["content"], OUTPUT_TEXT_TYPES)
            if (mText.length > 0) fallbackDelta += mText
          } else if (itemType === "function_call" || itemType === "custom_tool_call") {
            const kind: ResponsesToolKind = itemType === "custom_tool_call" ? "custom" : "function"
            const call = lookupOrCreateCall({
              itemId: nonEmptyString(item["id"]),
              outputIndex: idx,
              callId: nonEmptyString(item["call_id"]),
              name: nonEmptyString(item["name"]),
              kind
            })
            if (!call.closed) {
              const d =
                kind === "custom"
                  ? finalizeCustomCall(
                      call,
                      typeof item["input"] === "string" ? item["input"] : undefined
                    )
                  : finalizeFunctionCall(
                      call,
                      typeof item["arguments"] === "string" ? item["arguments"] : undefined
                    )
              pendingDeltas.push(d)
              stoppedSlots.push(call.slot)
            }
          }
        }
      }

      // Close any unclosed open calls before marking the stream done
      for (const call of callsBySlot.values()) {
        if (!call.closed) {
          const d =
            call.kind === "custom"
              ? finalizeCustomCall(call, undefined)
              : finalizeFunctionCall(call, undefined)
          pendingDeltas.push(d)
          stoppedSlots.push(call.slot)
        }
      }

      if (fallbackReasoning.length > 0) sawReasoningDeltas = true
      if (fallbackDelta.length > 0) sawTextDeltas = true

      const respId = nonEmptyString(resp["id"])
      if (respId) latestResponseId = respId
      const respStatus = nonEmptyString(resp["status"])
      const stopDetail = nonEmptyString(resp["stop_detail"]) ?? nonEmptyString(rec["stop_detail"])
      const finishReason =
        eventType === "response.incomplete" || respStatus === "incomplete"
          ? "length"
          : callsBySlot.size > 0
            ? "tool_calls"
            : "stop"

      return {
        ...(latestResponseId ? { responseId: latestResponseId } : {}),
        ...(fallbackDelta.length > 0 ? { delta: fallbackDelta } : {}),
        ...(fallbackReasoning.length > 0 ? { reasoningDelta: fallbackReasoning } : {}),
        ...(latestReasoningItemId ? { reasoningItemId: latestReasoningItemId } : {}),
        ...(latestEncryptedContent ? { reasoningEncryptedContent: latestEncryptedContent } : {}),
        ...(pendingDeltas.length > 0 ? { toolCallDeltas: pendingDeltas } : {}),
        ...(stoppedSlots.length > 0
          ? {
              toolCallBlockStoppedIndex: stoppedSlots[0],
              ...(stoppedSlots.length > 1
                ? { additionalStoppedToolIndices: stoppedSlots.slice(1) }
                : {})
            }
          : {}),
        ...(usage !== undefined ? { usage } : {}),
        ...telemetry,
        finishReason,
        ...(stopDetail !== undefined ? { stopDetail } : {}),
        done: true
      }
    }

    return undefined
  }

  return {
    push(rawData: string, sseEventType?: string): ResponsesParsedSseChunk | undefined {
      const trimmed = rawData.trim()
      if (trimmed.length === 0) return undefined
      if (trimmed === "[DONE]") return { done: true }
      const decoded = decodeUnknownJsonString(trimmed)
      if (Option.isNone(decoded)) return undefined
      return parseJson(decoded.value, sseEventType)
    },
    parseJson,
    hasCompletedItems(): boolean {
      return completedItemCount > 0
    },
    getResponseId(): string | undefined {
      return latestResponseId
    }
  }
}

export function parseResponsesSsePayload(
  rawJson: unknown,
  sseEventType?: string
): ResponsesParsedSseChunk | undefined {
  return createResponsesSseStateMachine().parseJson(rawJson, sseEventType)
}

export function parseResponsesNonStreamingPayload(
  rec: Record<string, unknown>,
  tools?: ReadonlyArray<ToolWireDefinition> | undefined
): ResponsesNonStreamingParsedResult | undefined {
  const resp = asRecord(rec["response"]) ?? rec
  if (resp["object"] !== "response" && !Array.isArray(resp["output"])) {
    return undefined
  }

  const customToolNames = new Set<string>()
  for (const tool of tools ?? []) {
    if ((tool as { readonly kind?: string | undefined }).kind === "custom")
      customToolNames.add(tool.name)
  }

  let text = ""
  let reasoning = ""
  let reasoningItemId: string | undefined
  let reasoningEncryptedContent: string | undefined
  const toolCalls: Array<{
    readonly id: string
    readonly name: string
    readonly arguments: string
    readonly kind?: ResponsesToolKind | undefined
  }> = []

  if (Array.isArray(resp["output"])) {
    for (let i = 0; i < resp["output"].length; i += 1) {
      const item = asRecord(resp["output"][i])
      if (!item) continue
      const itemType = nonEmptyString(item["type"])
      if (itemType === "reasoning") {
        const id = nonEmptyString(item["id"])
        const enc = nonEmptyString(item["encrypted_content"])
        if (id) reasoningItemId = id
        if (enc) reasoningEncryptedContent = enc
        const rText = extractReasoningItemText(item)
        if (rText.length > 0) {
          reasoning = reasoning.length > 0 ? `${reasoning}\n${rText}` : rText
        }
      } else if (itemType === "message") {
        const mText = collectPartsText(item["content"], OUTPUT_TEXT_TYPES)
        if (mText.length > 0) {
          text = text.length > 0 ? `${text}\n\n${mText}` : mText
        }
      } else if (itemType === "function_call") {
        const name = nonEmptyString(item["name"])
        if (!name) continue
        const callId =
          nonEmptyString(item["call_id"]) ??
          nonEmptyString(item["id"]) ??
          `call_${toolCalls.length}`
        const args = nonEmptyString(item["arguments"]) ?? "{}"
        const isCustom = customToolNames.has(name)
        toolCalls.push({
          id: callId,
          name,
          arguments: isCustom
            ? wrapCustomToolInputAsArgumentsJson(extractCustomToolInput(args))
            : args,
          kind: isCustom ? "custom" : "function"
        })
      } else if (itemType === "custom_tool_call") {
        const name = nonEmptyString(item["name"])
        if (!name) continue
        const callId =
          nonEmptyString(item["call_id"]) ??
          nonEmptyString(item["id"]) ??
          `call_${toolCalls.length}`
        const rawInput = typeof item["input"] === "string" ? item["input"] : ""
        toolCalls.push({
          id: callId,
          name,
          arguments: wrapCustomToolInputAsArgumentsJson(rawInput),
          kind: "custom"
        })
      }
    }
  }

  if (
    text.length === 0 &&
    typeof resp["output_text"] === "string" &&
    resp["output_text"].length > 0
  ) {
    text = resp["output_text"]
  }

  // `qwen4-serve.c` non-streaming `/v1/responses` emits top-level `tool_calls` array
  if (toolCalls.length === 0 && Array.isArray(resp["tool_calls"])) {
    for (let i = 0; i < resp["tool_calls"].length; i += 1) {
      const tc = asRecord(resp["tool_calls"][i])
      if (!tc) continue
      const fn = asRecord(tc["function"])
      const name = nonEmptyString(fn?.["name"]) ?? nonEmptyString(tc["name"])
      if (!name) continue
      const id = nonEmptyString(tc["id"]) ?? nonEmptyString(tc["call_id"]) ?? `call_${i}`
      const args = nonEmptyString(fn?.["arguments"]) ?? nonEmptyString(tc["arguments"]) ?? "{}"
      const isCustom = customToolNames.has(name)
      toolCalls.push({
        id,
        name,
        arguments: isCustom
          ? wrapCustomToolInputAsArgumentsJson(extractCustomToolInput(args))
          : args,
        kind: isCustom ? "custom" : "function"
      })
    }
  }

  const responseId = nonEmptyString(resp["id"])
  const metaInfo = asRecord(resp["meta_info"]) ?? asRecord(rec["meta_info"])
  const usage = extractUsageWithCacheTelemetry(resp["usage"] ?? rec["usage"], metaInfo)
  const telemetry = extractPsionicTelemetry(rec, resp)
  const status = nonEmptyString(resp["status"])
  const stopDetail = nonEmptyString(resp["stop_detail"]) ?? nonEmptyString(rec["stop_detail"])
  const finishReason =
    status === "incomplete"
      ? "length"
      : status === "failed"
        ? "error"
        : toolCalls.length > 0
          ? "tool_calls"
          : "stop"

  return {
    ...(responseId !== undefined ? { responseId } : {}),
    text,
    reasoning,
    ...(reasoningEncryptedContent !== undefined ? { reasoningEncryptedContent } : {}),
    ...(reasoningItemId !== undefined ? { reasoningItemId } : {}),
    toolCalls,
    ...(usage !== undefined ? { usage } : {}),
    ...telemetry,
    finishReason,
    ...(stopDetail !== undefined ? { stopDetail } : {})
  }
}

export function extractServerInfoSummary(rawJson: unknown): ProbedServerInfoSummary | undefined {
  const rec = asRecord(rawJson)
  if (!rec) return undefined

  const defaultGen = asRecord(rec["default_generation_settings"])
  const capacities = asRecord(rec["capacities"])
  const rawCaps = asRecord(rec["capabilities"])
  const modelLoad = asRecord(rec["model_load"])

  const candidateCtxValues = [
    rec["max_ctx"],
    rec["maxCtx"],
    rec["max_ctx_tokens"],
    rec["context_length"],
    rec["max_context_length"],
    rec["max_model_len"],
    rec["n_ctx"],
    rec["max_seq"],
    rec["max_total_tokens"],
    capacities?.["max_ctx"],
    defaultGen?.["max_ctx"],
    defaultGen?.["n_ctx"],
    modelLoad?.["context_length"]
  ]

  let contextLimit: number | undefined
  for (const val of candidateCtxValues) {
    if (typeof val === "number" && Number.isFinite(val) && val >= 2_048) {
      contextLimit = Math.floor(val)
      break
    }
  }

  const rawSlots =
    rec["max_slots"] ?? rec["total_slots"] ?? rec["maxSlots"] ?? capacities?.["max_slots"]
  const maxSlots =
    typeof rawSlots === "number" && Number.isFinite(rawSlots) && rawSlots >= 1
      ? Math.floor(rawSlots)
      : undefined

  const modelId = nonEmptyString(rec["model_id"]) ?? nonEmptyString(rec["model"])
  const activeBackend = nonEmptyString(rec["active_backend"]) ?? nonEmptyString(rec["backend"])
  const zdr = typeof rec["zdr"] === "boolean" ? rec["zdr"] : undefined
  const rawWireVersions = Array.isArray(rec["psionic_wire_versions"])
    ? rec["psionic_wire_versions"].filter(
        (v): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1
      )
    : undefined
  const psionicWireVersions =
    rawWireVersions && rawWireVersions.length > 0 ? rawWireVersions : undefined
  const psionicWireV2 =
    psionicWireVersions !== undefined
      ? psionicWireVersions.includes(2)
      : typeof rawCaps?.["psionic_wire_v2"] === "boolean"
        ? rawCaps["psionic_wire_v2"]
        : undefined

  const strictTools =
    typeof rawCaps?.["strict_tools"] === "boolean" ? rawCaps["strict_tools"] : undefined
  const structuralTag =
    typeof rawCaps?.["structural_tag"] === "boolean" ? rawCaps["structural_tag"] : undefined
  const externalCorpus =
    typeof rawCaps?.["external_corpus"] === "boolean" ? rawCaps["external_corpus"] : undefined
  const maxNewTokensZero =
    typeof rawCaps?.["max_new_tokens_zero"] === "boolean"
      ? rawCaps["max_new_tokens_zero"]
      : undefined
  const responsesApi =
    typeof rawCaps?.["responses_api"] === "boolean" ? rawCaps["responses_api"] : undefined
  const rawResponsesStore =
    typeof rawCaps?.["responses_store"] === "boolean"
      ? rawCaps["responses_store"]
      : typeof rec["responses_store"] === "boolean"
        ? rec["responses_store"]
        : undefined
  const responsesStore =
    rawResponsesStore !== undefined ? (zdr === true ? false : rawResponsesStore) : undefined
  const rawResponsesCompact =
    typeof rawCaps?.["responses_compact"] === "boolean"
      ? rawCaps["responses_compact"]
      : typeof rec["responses_compact"] === "boolean"
        ? rec["responses_compact"]
        : undefined
  const responsesCompact =
    rawResponsesCompact !== undefined ? (zdr === true ? false : rawResponsesCompact) : undefined
  const healthGenerate =
    typeof rawCaps?.["health_generate"] === "boolean" ? rawCaps["health_generate"] : undefined
  const tieredCacheTelemetry =
    typeof rawCaps?.["tiered_cache_telemetry"] === "boolean"
      ? rawCaps["tiered_cache_telemetry"]
      : undefined
  const vision =
    typeof rawCaps?.["vision"] === "boolean"
      ? rawCaps["vision"]
      : typeof rec["vision_ready"] === "boolean"
        ? rec["vision_ready"]
        : undefined
  const speculativeDecoding =
    typeof rawCaps?.["speculative_decoding"] === "boolean"
      ? rawCaps["speculative_decoding"]
      : typeof rec["dflash_ready"] === "boolean" || typeof rec["mtp_ready"] === "boolean"
        ? rec["dflash_ready"] === true || rec["mtp_ready"] === true
        : undefined

  const hasAnyCapability =
    strictTools !== undefined ||
    structuralTag !== undefined ||
    externalCorpus !== undefined ||
    maxNewTokensZero !== undefined ||
    responsesApi !== undefined ||
    responsesStore !== undefined ||
    responsesCompact !== undefined ||
    healthGenerate !== undefined ||
    tieredCacheTelemetry !== undefined ||
    vision !== undefined ||
    speculativeDecoding !== undefined ||
    psionicWireV2 !== undefined

  const capabilities: ProbedEndpointCapabilities | undefined = hasAnyCapability
    ? {
        ...(strictTools !== undefined ? { strictTools } : {}),
        ...(structuralTag !== undefined ? { structuralTag } : {}),
        ...(externalCorpus !== undefined ? { externalCorpus } : {}),
        ...(maxNewTokensZero !== undefined ? { maxNewTokensZero } : {}),
        ...(responsesApi !== undefined ? { responsesApi } : {}),
        ...(responsesStore !== undefined ? { responsesStore } : {}),
        ...(responsesCompact !== undefined ? { responsesCompact } : {}),
        ...(healthGenerate !== undefined ? { healthGenerate } : {}),
        ...(tieredCacheTelemetry !== undefined ? { tieredCacheTelemetry } : {}),
        ...(vision !== undefined ? { vision } : {}),
        ...(speculativeDecoding !== undefined ? { speculativeDecoding } : {}),
        ...(psionicWireV2 !== undefined ? { psionicWireV2 } : {})
      }
    : undefined

  if (
    modelId === undefined &&
    contextLimit === undefined &&
    maxSlots === undefined &&
    activeBackend === undefined &&
    zdr === undefined &&
    psionicWireVersions === undefined &&
    capabilities === undefined
  ) {
    return undefined
  }

  return {
    ...(modelId !== undefined ? { modelId } : {}),
    ...(contextLimit !== undefined ? { contextLimit } : {}),
    ...(maxSlots !== undefined ? { maxSlots } : {}),
    ...(activeBackend !== undefined ? { activeBackend } : {}),
    ...(zdr !== undefined ? { zdr } : {}),
    ...(psionicWireVersions !== undefined ? { psionicWireVersions } : {}),
    ...(capabilities !== undefined ? { capabilities } : {})
  }
}

export function buildServerInfoCandidateUrls(baseUrl: string): ReadonlyArray<string> {
  const clean = baseUrl.trim().replace(/\/+$/, "")
  const strippedV1 = clean.replace(/\/v1$/i, "")
  let origin: string | undefined
  try {
    origin = new URL(clean).origin
  } catch {
    origin = undefined
  }
  const roots = Array.from(
    new Set([strippedV1, ...(origin ? [origin] : [])].filter((u) => u.length > 0))
  )
  const candidates: Array<string> = []
  for (const root of roots) {
    candidates.push(`${root}/server_info`)
  }
  for (const root of roots) {
    candidates.push(`${root}/props`)
  }
  return candidates
}

const MAX_RESPONSES_SERVER_INFO_CACHE = 64
const cachedResponsesServerInfoByKey = new Map<string, ProbedServerInfoSummary>()

function normalizeResponsesServerInfoKey(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, "").replace(/\/v1$/i, "")
  try {
    return new URL(clean).origin.toLowerCase()
  } catch {
    return clean.toLowerCase()
  }
}

export function getCachedResponsesServerInfoSummary(
  baseUrl: string
): ProbedServerInfoSummary | undefined {
  return cachedResponsesServerInfoByKey.get(normalizeResponsesServerInfoKey(baseUrl))
}

export function clearResponsesServerInfoCache(): void {
  cachedResponsesServerInfoByKey.clear()
}

export function isResponsesPreviousNotFoundError(status: number, bodyText: string): boolean {
  if (status !== 404) return false
  const trimmed = bodyText.trim()
  if (trimmed.length === 0) return true
  if (/unknown route/i.test(trimmed)) return false
  return /response_not_found|previous_response_id|not[_\s-]?found|no such response|unknown response/i.test(
    trimmed
  )
}

export function recordCachedResponsesServerInfoSummary(
  baseUrl: string,
  parsed: ProbedServerInfoSummary
): void {
  const cacheKey = normalizeResponsesServerInfoKey(baseUrl)
  if (cachedResponsesServerInfoByKey.has(cacheKey)) cachedResponsesServerInfoByKey.delete(cacheKey)
  cachedResponsesServerInfoByKey.set(cacheKey, parsed)
  while (cachedResponsesServerInfoByKey.size > MAX_RESPONSES_SERVER_INFO_CACHE) {
    const oldest = cachedResponsesServerInfoByKey.keys().next().value
    if (oldest === undefined) break
    cachedResponsesServerInfoByKey.delete(oldest)
  }
}
