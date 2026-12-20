/**
 * Pure OpenAI `/v1/chat/completions` & `/v1/responses` wire serializers, `<think>` tag
 * splitter, and usage extractor for `LocalPsionicProviderLayer`.
 *
 * Pure local core — zero cloud URLs, hosted auth, or third-party provider literals.
 */
import type {
  EngineCachedTokensDetails,
  EngineChatMessage,
  EngineUsage
} from "../contracts.ts"
import type { EngineInferenceStreamRequest } from "../SessionRunner.ts"

export interface ThinkSplitter {
  readonly push: (chunk: string) => { readonly reasoning: string; readonly content: string }
  readonly flush: () => { readonly reasoning: string; readonly content: string }
}

export function makeLocalThinkTagSplitter(): ThinkSplitter {
  let inThink = false
  let pending = ""
  const OPEN = "<think>"
  const CLOSE = "</think>"

  const drain = (finalFlush: boolean): { readonly reasoning: string; readonly content: string } => {
    let reasoning = ""
    let content = ""
    while (pending.length > 0) {
      if (!inThink) {
        const openIdx = pending.indexOf(OPEN)
        if (openIdx >= 0) {
          content += pending.slice(0, openIdx)
          pending = pending.slice(openIdx + OPEN.length)
          inThink = true
          continue
        }
        if (!finalFlush) {
          let hold = 0
          for (let k = Math.min(OPEN.length - 1, pending.length); k >= 1; k -= 1) {
            if (OPEN.startsWith(pending.slice(-k))) {
              hold = k
              break
            }
          }
          if (hold > 0) {
            content += pending.slice(0, pending.length - hold)
            pending = pending.slice(pending.length - hold)
            break
          }
        }
        content += pending
        pending = ""
      } else {
        const closeIdx = pending.indexOf(CLOSE)
        if (closeIdx >= 0) {
          reasoning += pending.slice(0, closeIdx)
          pending = pending.slice(closeIdx + CLOSE.length)
          inThink = false
          continue
        }
        if (!finalFlush) {
          let hold = 0
          for (let k = Math.min(CLOSE.length - 1, pending.length); k >= 1; k -= 1) {
            if (CLOSE.startsWith(pending.slice(-k))) {
              hold = k
              break
            }
          }
          if (hold > 0) {
            reasoning += pending.slice(0, pending.length - hold)
            pending = pending.slice(pending.length - hold)
            break
          }
        }
        reasoning += pending
        pending = ""
      }
    }
    return { reasoning, content }
  }

  return {
    push: (chunk: string) => {
      if (chunk.length === 0) return { reasoning: "", content: "" }
      pending += chunk
      return drain(false)
    },
    flush: () => drain(true)
  }
}

export function serializeLocalOpenAiWireTools(
  rawTools: ReadonlyArray<unknown> | undefined,
  strictTools?: boolean
): ReadonlyArray<Record<string, unknown>> | undefined {
  if (!rawTools || rawTools.length === 0) return undefined
  return rawTools.map((tool) => {
    if (typeof tool !== "object" || tool === null) return {}
    const rec = tool as Record<string, unknown>
    if (rec["type"] === "function" && typeof rec["function"] === "object" && rec["function"] !== null) {
      const fn = rec["function"] as Record<string, unknown>
      return {
        type: "function",
        function: {
          ...fn,
          ...(strictTools === true && fn["strict"] === undefined ? { strict: true } : {})
        }
      }
    }
    const name = typeof rec["name"] === "string" ? rec["name"] : "tool"
    const description = typeof rec["description"] === "string" ? rec["description"] : ""
    const parameters =
      typeof rec["parameters"] === "object" && rec["parameters"] !== null
        ? rec["parameters"]
        : { type: "object", properties: {} }
    return {
      type: "function",
      function: {
        name,
        description,
        parameters,
        ...(strictTools === true ? { strict: true } : {})
      }
    }
  })
}

export function serializeLocalChatMessages(
  messages: ReadonlyArray<EngineChatMessage>,
  systemPrompt?: string
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  const hasLeadingSystem = messages.length > 0 && messages[0]?.role === "system"
  if (systemPrompt && systemPrompt.trim().length > 0 && !hasLeadingSystem) {
    out.push({ role: "system", content: systemPrompt })
  }

  for (const msg of messages) {
    if (msg.role === "assistant") {
      const wire: Record<string, unknown> = {
        role: "assistant",
        content: msg.content
      }
      if (msg.reasoningContent !== undefined && msg.reasoningContent.length > 0) {
        wire["reasoning_content"] = msg.reasoningContent
      }
      if (msg.extraContent !== undefined) {
        wire["extra_content"] = msg.extraContent
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        wire["tool_calls"] = msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: tc.arguments
          },
          ...(tc.extraContent !== undefined ? { extra_content: tc.extraContent } : {})
        }))
      }
      out.push(wire)
      continue
    }

    if (msg.role === "tool") {
      out.push({
        role: "tool",
        tool_call_id: msg.toolCallId ?? "call_0",
        ...(msg.toolName ? { name: msg.toolName } : {}),
        content: msg.content
      })
      continue
    }

    if (msg.role === "user" && msg.images && msg.images.length > 0) {
      const contentParts: Array<Record<string, unknown>> = [
        { type: "text", text: msg.content }
      ]
      for (const img of msg.images) {
        contentParts.push({
          type: "image_url",
          image_url: {
            url: `data:${img.mediaType};base64,${img.base64Data}`
          }
        })
      }
      out.push({ role: "user", content: contentParts })
      continue
    }

    out.push({
      role: msg.role,
      content: msg.content
    })
  }
  return out
}

export function serializeLocalResponsesPayload(
  request: EngineInferenceStreamRequest,
  messages: ReadonlyArray<EngineChatMessage>
): Record<string, unknown> {
  const instructionsParts: Array<string> = []
  if (request.systemPrompt && request.systemPrompt.trim().length > 0) {
    instructionsParts.push(request.systemPrompt.trim())
  }
  const inputItems: Array<Record<string, unknown>> = []
  for (const msg of messages) {
    if (msg.role === "system") {
      if (msg.content.trim().length > 0) instructionsParts.push(msg.content.trim())
      continue
    }
    if (msg.role === "user") {
      inputItems.push({
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: msg.content }]
      })
      continue
    }
    if (msg.role === "assistant") {
      if (msg.reasoningEncryptedContent) {
        inputItems.push({
          type: "reasoning",
          ...(msg.reasoningId ? { id: msg.reasoningId } : {}),
          summary: msg.reasoningContent ? [{ type: "summary_text", text: msg.reasoningContent }] : [],
          encrypted_content: msg.reasoningEncryptedContent
        })
      }
      if (msg.content.length > 0) {
        inputItems.push({
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: msg.content }]
        })
      }
      if (msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          if (tc.callType === "custom") {
            inputItems.push({
              type: "custom_tool_call",
              call_id: tc.id,
              name: tc.name,
              input: tc.arguments
            })
          } else {
            inputItems.push({
              type: "function_call",
              call_id: tc.id,
              name: tc.name,
              arguments: tc.arguments
            })
          }
        }
      }
      continue
    }
    if (msg.role === "tool") {
      inputItems.push({
        type: "function_call_output",
        call_id: msg.toolCallId ?? "call_0",
        output: msg.content
      })
    }
  }

  const tools = request.tools?.map((raw) => {
    const rec = raw as Record<string, unknown>
    const fn =
      rec["type"] === "function" && typeof rec["function"] === "object" && rec["function"] !== null
        ? (rec["function"] as Record<string, unknown>)
        : rec
    return {
      type: "function",
      name: fn["name"],
      description: fn["description"] ?? "",
      parameters: fn["parameters"] ?? { type: "object", properties: {} },
      ...(request.strictTools === true ? { strict: true } : {})
    }
  })

  return {
    model: request.model,
    stream: true,
    store: false,
    include: ["reasoning.encrypted_content"],
    ...(instructionsParts.length > 0 ? { instructions: instructionsParts.join("\n\n") } : {}),
    input: inputItems,
    ...(tools && tools.length > 0 ? { tools, parallel_tool_calls: true } : {}),
    ...(request.reasoningEffort
      ? { reasoning: { effort: request.reasoningEffort } }
      : {}),
    ...(request.maxTokens !== undefined ? { max_output_tokens: request.maxTokens } : {})
  }
}

export function extractUsageFromOpenAiPayload(raw: Record<string, unknown>): EngineUsage | undefined {
  const usageObj =
    typeof raw["usage"] === "object" && raw["usage"] !== null
      ? (raw["usage"] as Record<string, unknown>)
      : undefined
  if (!usageObj) return undefined
  const inputTokens = Number(usageObj["prompt_tokens"] ?? usageObj["input_tokens"] ?? 0)
  const outputTokens = Number(usageObj["completion_tokens"] ?? usageObj["output_tokens"] ?? 0)
  const promptDetails =
    (usageObj["prompt_tokens_details"] as Record<string, unknown> | undefined) ??
    (usageObj["input_tokens_details"] as Record<string, unknown> | undefined)
  const cachedInputTokens =
    promptDetails && typeof promptDetails["cached_tokens"] === "number"
      ? promptDetails["cached_tokens"]
      : typeof usageObj["cached_tokens"] === "number"
        ? usageObj["cached_tokens"]
        : undefined
  const rawTiered =
    (promptDetails?.["cached_tokens_details"] as Record<string, unknown> | undefined) ??
    (usageObj["cached_tokens_details"] as Record<string, unknown> | undefined)
  const cachedTokensDetails: EngineCachedTokensDetails | undefined = rawTiered
    ? {
        ...(typeof rawTiered["device"] === "number" ? { device: rawTiered["device"] } : {}),
        ...(typeof rawTiered["host"] === "number" ? { host: rawTiered["host"] } : {}),
        ...(typeof rawTiered["l3"] === "number" ? { l3: rawTiered["l3"] } : {})
      }
    : undefined
  const metaInfo =
    typeof raw["meta_info"] === "object" && raw["meta_info"] !== null
      ? (raw["meta_info"] as Record<string, unknown>)
      : undefined
  const numRetractions =
    metaInfo && typeof metaInfo["num_retractions"] === "number"
      ? metaInfo["num_retractions"]
      : undefined

  return {
    inputTokens: Number.isFinite(inputTokens) ? Math.max(0, Math.floor(inputTokens)) : 0,
    outputTokens: Number.isFinite(outputTokens) ? Math.max(0, Math.floor(outputTokens)) : 0,
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cachedTokensDetails !== undefined ? { cachedTokensDetails } : {}),
    ...(numRetractions !== undefined ? { numRetractions } : {})
  }
}
