export interface GatewayBillingReceipt {
  readonly status: "settled"
  readonly billed_cost_usd: string
  readonly list_cost_usd: string
  readonly saved_usd: string
  readonly billed_cost_usd_micros: number
  readonly list_cost_usd_micros: number
  readonly saved_usd_micros: number
  readonly currency: "USD"
}

// ---------------------------------------------------------------------------
// Anthropic Messages <-> OpenAI Chat Completions Translators (`GW-01` / `#14705`)
// ---------------------------------------------------------------------------

export const estimateAnthropicInputTokens = (body: Readonly<Record<string, unknown>>): number => {
  const serialized = JSON.stringify({
    system: body["system"] ?? null,
    messages: body["messages"] ?? [],
    tools: body["tools"] ?? []
  })
  return Math.max(1, Math.ceil(serialized.length / 4))
}

const stringifyAnthropicContentBlock = (block: unknown): string => {
  if (typeof block === "string") return block
  if (typeof block !== "object" || block === null) return ""
  const b = block as Record<string, unknown>
  if (typeof b["text"] === "string") return b["text"]
  if (typeof b["thinking"] === "string") return b["thinking"]
  if (typeof b["content"] === "string") return b["content"]
  if (Array.isArray(b["content"])) {
    return b["content"].map(stringifyAnthropicContentBlock).filter(Boolean).join("\n")
  }
  return ""
}

export const translateAnthropicMessagesToChat = (
  body: Readonly<Record<string, unknown>>
): Record<string, unknown> => {
  const messages: Array<Record<string, unknown>> = []

  // System prompt (string or array of content blocks)
  const rawSystem = body["system"]
  if (typeof rawSystem === "string" && rawSystem.trim().length > 0) {
    messages.push({ role: "system", content: rawSystem })
  } else if (Array.isArray(rawSystem)) {
    const sysText = rawSystem.map(stringifyAnthropicContentBlock).filter(Boolean).join("\n\n")
    if (sysText.length > 0) {
      messages.push({ role: "system", content: sysText })
    }
  }

  // Conversation messages
  const rawMessages = Array.isArray(body["messages"]) ? body["messages"] : []
  for (const item of rawMessages) {
    if (typeof item !== "object" || item === null) continue
    const msg = item as Record<string, unknown>
    const role = msg["role"] === "assistant" ? "assistant" : "user"
    const content = msg["content"]

    if (typeof content === "string") {
      messages.push({ role, content })
      continue
    }
    if (!Array.isArray(content)) continue

    if (role === "assistant") {
      const textParts: Array<string> = []
      const toolCalls: Array<Record<string, unknown>> = []
      for (const block of content) {
        if (typeof block !== "object" || block === null) continue
        const b = block as Record<string, unknown>
        if (b["type"] === "text" && typeof b["text"] === "string") {
          textParts.push(b["text"])
        } else if (b["type"] === "tool_use") {
          toolCalls.push({
            id: typeof b["id"] === "string" ? b["id"] : `call_${toolCalls.length + 1}`,
            type: "function",
            function: {
              name: typeof b["name"] === "string" ? b["name"] : "tool",
              arguments: JSON.stringify(b["input"] ?? {})
            }
          })
        }
      }
      messages.push({
        role: "assistant",
        content: textParts.length > 0 ? textParts.join("\n") : null,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {})
      })
    } else {
      // User message may contain tool_result blocks (which map to OpenAI `role: "tool"`) and text/image blocks
      const userParts: Array<Record<string, unknown>> = []
      for (const block of content) {
        if (typeof block === "string") {
          userParts.push({ type: "text", text: block })
          continue
        }
        if (typeof block !== "object" || block === null) continue
        const b = block as Record<string, unknown>
        if (b["type"] === "tool_result") {
          messages.push({
            role: "tool",
            tool_call_id: typeof b["tool_use_id"] === "string" ? b["tool_use_id"] : "call_1",
            content: stringifyAnthropicContentBlock(b["content"])
          })
        } else if (b["type"] === "text" && typeof b["text"] === "string") {
          userParts.push({ type: "text", text: b["text"] })
        } else if (
          b["type"] === "image" &&
          typeof b["source"] === "object" &&
          b["source"] !== null
        ) {
          const src = b["source"] as Record<string, unknown>
          if (src["type"] === "base64" && typeof src["data"] === "string") {
            const mt = typeof src["media_type"] === "string" ? src["media_type"] : "image/png"
            userParts.push({
              type: "image_url",
              image_url: { url: `data:${mt};base64,${src["data"]}` }
            })
          } else if (src["type"] === "url" && typeof src["url"] === "string") {
            userParts.push({
              type: "image_url",
              image_url: { url: src["url"] }
            })
          }
        }
      }
      if (userParts.length === 1 && userParts[0]?.["type"] === "text") {
        messages.push({ role: "user", content: userParts[0]["text"] })
      } else if (userParts.length > 0) {
        messages.push({ role: "user", content: userParts })
      }
    }
  }

  // Tools
  const rawTools = Array.isArray(body["tools"]) ? body["tools"] : null
  const tools = rawTools
    ? rawTools
        .filter((t): t is Record<string, unknown> => typeof t === "object" && t !== null)
        .map((t) => ({
          type: "function",
          function: {
            name: typeof t["name"] === "string" ? t["name"] : "tool",
            ...(typeof t["description"] === "string" ? { description: t["description"] } : {}),
            parameters: t["input_schema"] ?? { type: "object", properties: {} }
          }
        }))
    : undefined

  // Tool choice
  let toolChoice: unknown = undefined
  if (typeof body["tool_choice"] === "object" && body["tool_choice"] !== null) {
    const tc = body["tool_choice"] as Record<string, unknown>
    if (tc["type"] === "auto") toolChoice = "auto"
    else if (tc["type"] === "any") toolChoice = "required"
    else if (tc["type"] === "none") toolChoice = "none"
    else if (tc["type"] === "tool" && typeof tc["name"] === "string") {
      toolChoice = { type: "function", function: { name: tc["name"] } }
    }
  }

  const stream = Boolean(body["stream"])
  const out: Record<string, unknown> = {
    model: typeof body["model"] === "string" ? body["model"] : "psionic-qwen4",
    messages,
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
    ...(typeof body["max_tokens"] === "number" ? { max_tokens: body["max_tokens"] } : {}),
    ...(typeof body["temperature"] === "number" ? { temperature: body["temperature"] } : {}),
    ...(typeof body["top_p"] === "number" ? { top_p: body["top_p"] } : {}),
    ...(Array.isArray(body["stop_sequences"]) ? { stop: body["stop_sequences"] } : {}),
    ...(tools && tools.length > 0 ? { tools } : {}),
    ...(toolChoice !== undefined ? { tool_choice: toolChoice } : {})
  }
  return out
}

const mapFinishReasonToAnthropicStop = (reason: unknown): string => {
  switch (reason) {
    case "length":
      return "max_tokens"
    case "tool_calls":
    case "function_call":
      return "tool_use"
    case "stop_sequence":
      return "stop_sequence"
    default:
      return "end_turn"
  }
}

export const translateChatResponseToAnthropicMessage = (input: {
  readonly chatJson: Readonly<Record<string, unknown>>
  readonly requestedModel: string
  readonly requestId: string
  readonly billing?: GatewayBillingReceipt | undefined
  readonly whiteLabel?: boolean | undefined
}): Record<string, unknown> => {
  const choices = Array.isArray(input.chatJson["choices"])
    ? (input.chatJson["choices"] as Array<Record<string, unknown>>)
    : []
  const first = choices[0] ?? {}
  const message =
    typeof first["message"] === "object" && first["message"] !== null
      ? (first["message"] as Record<string, unknown>)
      : {}

  const contentBlocks: Array<Record<string, unknown>> = []
  const reasoning =
    typeof message["reasoning_content"] === "string"
      ? message["reasoning_content"]
      : typeof message["reasoning"] === "string"
        ? message["reasoning"]
        : ""
  if (reasoning.length > 0) {
    contentBlocks.push({ type: "thinking", thinking: reasoning })
  }
  if (typeof message["content"] === "string" && message["content"].length > 0) {
    contentBlocks.push({ type: "text", text: message["content"] })
  }
  const toolCalls = Array.isArray(message["tool_calls"])
    ? (message["tool_calls"] as Array<Record<string, unknown>>)
    : []
  for (const tc of toolCalls) {
    const fn =
      typeof tc["function"] === "object" && tc["function"] !== null
        ? (tc["function"] as Record<string, unknown>)
        : {}
    let parsedInput: unknown = {}
    if (typeof fn["arguments"] === "string" && fn["arguments"].trim().length > 0) {
      try {
        parsedInput = JSON.parse(fn["arguments"])
      } catch {
        parsedInput = { raw: fn["arguments"] }
      }
    }
    contentBlocks.push({
      type: "tool_use",
      id: typeof tc["id"] === "string" ? tc["id"] : `toolu_${contentBlocks.length + 1}`,
      name: typeof fn["name"] === "string" ? fn["name"] : "tool",
      input: parsedInput
    })
  }
  if (contentBlocks.length === 0) {
    contentBlocks.push({ type: "text", text: "" })
  }

  const rawUsage =
    typeof input.chatJson["usage"] === "object" && input.chatJson["usage"] !== null
      ? (input.chatJson["usage"] as Record<string, unknown>)
      : {}
  const promptDetails =
    typeof rawUsage["prompt_tokens_details"] === "object" && rawUsage["prompt_tokens_details"] !== null
      ? (rawUsage["prompt_tokens_details"] as Record<string, unknown>)
      : {}
  const inputTokens = typeof rawUsage["prompt_tokens"] === "number" ? rawUsage["prompt_tokens"] : 0
  const outputTokens =
    typeof rawUsage["completion_tokens"] === "number" ? rawUsage["completion_tokens"] : 0
  const cacheRead =
    typeof promptDetails["cached_tokens"] === "number" ? promptDetails["cached_tokens"] : 0

  return {
    id: `msg_${input.requestId.replace(/^req_/, "")}`,
    type: "message",
    role: "assistant",
    model: input.requestedModel,
    content: contentBlocks,
    stop_reason: mapFinishReasonToAnthropicStop(first["finish_reason"]),
    stop_sequence: null,
    usage: {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      ...(cacheRead > 0 ? { cache_read_input_tokens: cacheRead } : {})
    },
    request_id: input.requestId,
    ...(!input.whiteLabel && input.billing ? { billing: input.billing } : {})
  }
}

export interface TranslatedSseController {
  readonly pushChatSseLine: (line: string) => ReadonlyArray<string>
  readonly finish: (billing?: GatewayBillingReceipt) => ReadonlyArray<string>
  readonly getUsage: () => {
    readonly inputTokens: number
    readonly outputTokens: number
    readonly cachedInputTokens: number
  }
}

const formatSseEvent = (event: string, data: unknown): string =>
  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`

/** Stateful translator: OpenAI Chat Completions SSE -> Anthropic Messages SSE. */
export const createAnthropicSseTranslator = (input: {
  readonly requestedModel: string
  readonly requestId: string
  readonly whiteLabel?: boolean | undefined
}): TranslatedSseController => {
  const msgId = `msg_${input.requestId.replace(/^req_/, "")}`
  let started = false
  let closed = false
  let textBlockOpen = false
  let textBlockIndex = -1
  let nextBlockIndex = 0
  let stopReason = "end_turn"
  let inputTokens = 0
  let outputTokens = 0
  let cachedInputTokens = 0

  const ensureStart = (out: Array<string>) => {
    if (started) return
    started = true
    out.push(
      formatSseEvent("message_start", {
        type: "message_start",
        message: {
          id: msgId,
          type: "message",
          role: "assistant",
          model: input.requestedModel,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: inputTokens, output_tokens: 0 }
        }
      })
    )
  }

  const pushChatSseLine = (line: string): ReadonlyArray<string> => {
    const trimmed = line.trim()
    if (!trimmed.startsWith("data:")) return []
    const payload = trimmed.slice(5).trim()
    if (payload.length === 0 || payload === "[DONE]") return []

    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(payload) as Record<string, unknown>
    } catch {
      return []
    }

    const out: Array<string> = []
    const usage =
      typeof parsed["usage"] === "object" && parsed["usage"] !== null
        ? (parsed["usage"] as Record<string, unknown>)
        : null
    if (usage) {
      if (typeof usage["prompt_tokens"] === "number") inputTokens = usage["prompt_tokens"]
      if (typeof usage["completion_tokens"] === "number") outputTokens = usage["completion_tokens"]
      const details =
        typeof usage["prompt_tokens_details"] === "object" && usage["prompt_tokens_details"] !== null
          ? (usage["prompt_tokens_details"] as Record<string, unknown>)
          : null
      if (details && typeof details["cached_tokens"] === "number") {
        cachedInputTokens = details["cached_tokens"]
      }
    }

    const choices = Array.isArray(parsed["choices"])
      ? (parsed["choices"] as Array<Record<string, unknown>>)
      : []
    const first = choices[0]
    if (!first) return out

    ensureStart(out)

    const delta =
      typeof first["delta"] === "object" && first["delta"] !== null
        ? (first["delta"] as Record<string, unknown>)
        : {}

    const contentDelta = typeof delta["content"] === "string" ? delta["content"] : ""
    if (contentDelta.length > 0) {
      if (!textBlockOpen) {
        textBlockOpen = true
        textBlockIndex = nextBlockIndex++
        out.push(
          formatSseEvent("content_block_start", {
            type: "content_block_start",
            index: textBlockIndex,
            content_block: { type: "text", text: "" }
          })
        )
      }
      out.push(
        formatSseEvent("content_block_delta", {
          type: "content_block_delta",
          index: textBlockIndex,
          delta: { type: "text_delta", text: contentDelta }
        })
      )
    }

    if (first["finish_reason"] !== null && first["finish_reason"] !== undefined) {
      stopReason = mapFinishReasonToAnthropicStop(first["finish_reason"])
    }

    return out
  }

  const finish = (billing?: GatewayBillingReceipt): ReadonlyArray<string> => {
    if (closed) return []
    closed = true
    const out: Array<string> = []
    ensureStart(out)
    if (textBlockOpen) {
      out.push(
        formatSseEvent("content_block_stop", {
          type: "content_block_stop",
          index: textBlockIndex
        })
      )
      textBlockOpen = false
    }
    out.push(
      formatSseEvent("message_delta", {
        type: "message_delta",
        delta: { stop_reason: stopReason, stop_sequence: null },
        usage: {
          input_tokens: inputTokens,
          output_tokens: outputTokens,
          ...(cachedInputTokens > 0 ? { cache_read_input_tokens: cachedInputTokens } : {})
        },
        request_id: input.requestId,
        ...(!input.whiteLabel && billing ? { billing } : {})
      })
    )
    out.push(formatSseEvent("message_stop", { type: "message_stop" }))
    return out
  }

  return {
    pushChatSseLine,
    finish,
    getUsage: () => ({ inputTokens, outputTokens, cachedInputTokens })
  }
}

// ---------------------------------------------------------------------------
// OpenAI Responses <-> OpenAI Chat Completions Translators (`GW-01` / `#14705`)
// ---------------------------------------------------------------------------

export const translateResponsesToChat = (
  body: Readonly<Record<string, unknown>>
): Record<string, unknown> => {
  const messages: Array<Record<string, unknown>> = []

  if (typeof body["instructions"] === "string" && body["instructions"].trim().length > 0) {
    messages.push({ role: "system", content: body["instructions"] })
  }

  const rawInput = body["input"]
  if (typeof rawInput === "string") {
    messages.push({ role: "user", content: rawInput })
  } else if (Array.isArray(rawInput)) {
    for (const item of rawInput) {
      if (typeof item === "string") {
        messages.push({ role: "user", content: item })
        continue
      }
      if (typeof item !== "object" || item === null) continue
      const obj = item as Record<string, unknown>
      if (obj["type"] === "function_call_output") {
        messages.push({
          role: "tool",
          tool_call_id: typeof obj["call_id"] === "string" ? obj["call_id"] : "call_1",
          content: typeof obj["output"] === "string" ? obj["output"] : JSON.stringify(obj["output"] ?? "")
        })
        continue
      }
      const role =
        obj["role"] === "system" || obj["role"] === "developer"
          ? "system"
          : obj["role"] === "assistant"
            ? "assistant"
            : "user"
      const content = obj["content"]
      if (typeof content === "string") {
        messages.push({ role, content })
      } else if (Array.isArray(content)) {
        const text = content
          .map((part) => {
            if (typeof part === "string") return part
            if (typeof part !== "object" || part === null) return ""
            const p = part as Record<string, unknown>
            return typeof p["text"] === "string" ? p["text"] : ""
          })
          .filter(Boolean)
          .join("\n")
        messages.push({ role, content: text })
      }
    }
  }

  const rawTools = Array.isArray(body["tools"]) ? body["tools"] : null
  const tools = rawTools
    ? rawTools
        .filter((t): t is Record<string, unknown> => typeof t === "object" && t !== null)
        .map((t) => {
          if (t["type"] === "function" && typeof t["function"] === "object") return t
          return {
            type: "function",
            function: {
              name: typeof t["name"] === "string" ? t["name"] : "tool",
              ...(typeof t["description"] === "string" ? { description: t["description"] } : {}),
              parameters: t["parameters"] ?? { type: "object", properties: {} }
            }
          }
        })
    : undefined

  const stream = Boolean(body["stream"])
  return {
    model: typeof body["model"] === "string" ? body["model"] : "psionic-qwen4",
    messages,
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
    ...(typeof body["max_output_tokens"] === "number"
      ? { max_tokens: body["max_output_tokens"] }
      : {}),
    ...(typeof body["temperature"] === "number" ? { temperature: body["temperature"] } : {}),
    ...(typeof body["top_p"] === "number" ? { top_p: body["top_p"] } : {}),
    ...(tools && tools.length > 0 ? { tools } : {}),
    ...(body["tool_choice"] !== undefined ? { tool_choice: body["tool_choice"] } : {})
  }
}

export const translateChatResponseToOpenAiResponse = (input: {
  readonly chatJson: Readonly<Record<string, unknown>>
  readonly requestedModel: string
  readonly requestId: string
  readonly billing?: GatewayBillingReceipt | undefined
  readonly whiteLabel?: boolean | undefined
}): Record<string, unknown> => {
  const choices = Array.isArray(input.chatJson["choices"])
    ? (input.chatJson["choices"] as Array<Record<string, unknown>>)
    : []
  const first = choices[0] ?? {}
  const message =
    typeof first["message"] === "object" && first["message"] !== null
      ? (first["message"] as Record<string, unknown>)
      : {}
  const text = typeof message["content"] === "string" ? message["content"] : ""

  const outputItems: Array<Record<string, unknown>> = [
    {
      id: `msg_${input.requestId.replace(/^req_/, "")}`,
      type: "message",
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text, annotations: [] }]
    }
  ]

  const toolCalls = Array.isArray(message["tool_calls"])
    ? (message["tool_calls"] as Array<Record<string, unknown>>)
    : []
  for (const tc of toolCalls) {
    const fn =
      typeof tc["function"] === "object" && tc["function"] !== null
        ? (tc["function"] as Record<string, unknown>)
        : {}
    outputItems.push({
      id: `fc_${typeof tc["id"] === "string" ? tc["id"] : outputItems.length}`,
      type: "function_call",
      status: "completed",
      call_id: typeof tc["id"] === "string" ? tc["id"] : `call_${outputItems.length}`,
      name: typeof fn["name"] === "string" ? fn["name"] : "tool",
      arguments: typeof fn["arguments"] === "string" ? fn["arguments"] : "{}"
    })
  }

  const rawUsage =
    typeof input.chatJson["usage"] === "object" && input.chatJson["usage"] !== null
      ? (input.chatJson["usage"] as Record<string, unknown>)
      : {}
  const inputTokens = typeof rawUsage["prompt_tokens"] === "number" ? rawUsage["prompt_tokens"] : 0
  const outputTokens =
    typeof rawUsage["completion_tokens"] === "number" ? rawUsage["completion_tokens"] : 0

  return {
    id: `resp_${input.requestId.replace(/^req_/, "")}`,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    status: first["finish_reason"] === "length" ? "incomplete" : "completed",
    model: input.requestedModel,
    output: outputItems,
    output_text: text,
    usage: {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      total_tokens: inputTokens + outputTokens
    },
    request_id: input.requestId,
    ...(!input.whiteLabel && input.billing ? { billing: input.billing } : {})
  }
}

/** Stateful translator: OpenAI Chat Completions SSE -> OpenAI Responses SSE. */
export const createResponsesSseTranslator = (input: {
  readonly requestedModel: string
  readonly requestId: string
  readonly whiteLabel?: boolean | undefined
}): TranslatedSseController => {
  const respId = `resp_${input.requestId.replace(/^req_/, "")}`
  const itemId = `msg_${input.requestId.replace(/^req_/, "")}`
  const createdAt = Math.floor(Date.now() / 1000)
  let started = false
  let closed = false
  let fullText = ""
  let inputTokens = 0
  let outputTokens = 0
  let cachedInputTokens = 0

  const ensureStart = (out: Array<string>) => {
    if (started) return
    started = true
    out.push(
      formatSseEvent("response.created", {
        type: "response.created",
        response: {
          id: respId,
          object: "response",
          created_at: createdAt,
          status: "in_progress",
          model: input.requestedModel,
          output: []
        }
      })
    )
    out.push(
      formatSseEvent("response.output_item.added", {
        type: "response.output_item.added",
        output_index: 0,
        item: {
          id: itemId,
          type: "message",
          status: "in_progress",
          role: "assistant",
          content: []
        }
      })
    )
  }

  const pushChatSseLine = (line: string): ReadonlyArray<string> => {
    const trimmed = line.trim()
    if (!trimmed.startsWith("data:")) return []
    const payload = trimmed.slice(5).trim()
    if (payload.length === 0 || payload === "[DONE]") return []

    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(payload) as Record<string, unknown>
    } catch {
      return []
    }

    const out: Array<string> = []
    const usage =
      typeof parsed["usage"] === "object" && parsed["usage"] !== null
        ? (parsed["usage"] as Record<string, unknown>)
        : null
    if (usage) {
      if (typeof usage["prompt_tokens"] === "number") inputTokens = usage["prompt_tokens"]
      if (typeof usage["completion_tokens"] === "number") outputTokens = usage["completion_tokens"]
      const details =
        typeof usage["prompt_tokens_details"] === "object" && usage["prompt_tokens_details"] !== null
          ? (usage["prompt_tokens_details"] as Record<string, unknown>)
          : null
      if (details && typeof details["cached_tokens"] === "number") {
        cachedInputTokens = details["cached_tokens"]
      }
    }

    const choices = Array.isArray(parsed["choices"])
      ? (parsed["choices"] as Array<Record<string, unknown>>)
      : []
    const first = choices[0]
    if (!first) return out

    ensureStart(out)

    const delta =
      typeof first["delta"] === "object" && first["delta"] !== null
        ? (first["delta"] as Record<string, unknown>)
        : {}
    const contentDelta = typeof delta["content"] === "string" ? delta["content"] : ""
    if (contentDelta.length > 0) {
      fullText += contentDelta
      out.push(
        formatSseEvent("response.output_text.delta", {
          type: "response.output_text.delta",
          item_id: itemId,
          output_index: 0,
          content_index: 0,
          delta: contentDelta
        })
      )
    }
    return out
  }

  const finish = (billing?: GatewayBillingReceipt): ReadonlyArray<string> => {
    if (closed) return []
    closed = true
    const out: Array<string> = []
    ensureStart(out)
    out.push(
      formatSseEvent("response.output_text.done", {
        type: "response.output_text.done",
        item_id: itemId,
        output_index: 0,
        content_index: 0,
        text: fullText
      })
    )
    out.push(
      formatSseEvent("response.completed", {
        type: "response.completed",
        response: {
          id: respId,
          object: "response",
          created_at: createdAt,
          status: "completed",
          model: input.requestedModel,
          output: [
            {
              id: itemId,
              type: "message",
              status: "completed",
              role: "assistant",
              content: [{ type: "output_text", text: fullText, annotations: [] }]
            }
          ],
          output_text: fullText,
          usage: {
            input_tokens: inputTokens,
            output_tokens: outputTokens,
            total_tokens: inputTokens + outputTokens
          },
          request_id: input.requestId,
          ...(!input.whiteLabel && billing ? { billing } : {})
        }
      })
    )
    return out
  }

  return {
    pushChatSseLine,
    finish,
    getUsage: () => ({ inputTokens, outputTokens, cachedInputTokens })
  }
}

