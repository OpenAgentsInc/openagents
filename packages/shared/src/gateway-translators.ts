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

const sanitizeAnthropicToolId = (rawId: unknown, fallback: string): string => {
  if (typeof rawId === "string" && rawId.trim().length > 0) {
    const cleaned = rawId.trim().replace(/[^a-zA-Z0-9_-]/g, "_")
    if (cleaned.length > 0) return cleaned
  }
  return fallback
}

const stringifyAnthropicContentBlock = (block: unknown): string => {
  if (typeof block === "string") return block
  if (Array.isArray(block)) {
    return block.map(stringifyAnthropicContentBlock).filter(Boolean).join("\n")
  }
  if (typeof block !== "object" || block === null) return ""
  const b = block as Record<string, unknown>
  if (typeof b["text"] === "string") return b["text"]
  if (typeof b["thinking"] === "string") return b["thinking"]
  if (b["type"] === "tool_reference" && typeof b["tool_name"] === "string") {
    return `[Loaded tool: ${b["tool_name"]}]`
  }
  if (b["type"] === "image") return "[image]"
  if (typeof b["content"] === "string") return b["content"]
  if (Array.isArray(b["content"])) {
    return b["content"].map(stringifyAnthropicContentBlock).filter(Boolean).join("\n")
  }
  return ""
}

export const translateAnthropicMessagesToChat = (
  body: Readonly<Record<string, unknown>>
): Record<string, unknown> => {
  const systemParts: Array<string> = []

  // System prompt (string or array of content blocks)
  const rawSystem = body["system"]
  if (typeof rawSystem === "string" && rawSystem.trim().length > 0) {
    systemParts.push(rawSystem)
  } else if (Array.isArray(rawSystem)) {
    const sysText = rawSystem.map(stringifyAnthropicContentBlock).filter(Boolean).join("\n\n")
    if (sysText.length > 0) {
      systemParts.push(sysText)
    }
  }

  // Conversation messages
  // Note: Claude Code sends initial environment/skills blocks as `role: "system"` entries
  // inside `messages` (often after the first user turn). Hoisting any pre-assistant `system`
  // entries into the leading OpenAI `role: "system"` message keeps the user's prompt last
  // and preserves KV prefix cache stability across turns.
  const conversationMessages: Array<Record<string, unknown>> = []
  let seenAssistant = false
  const rawMessages = Array.isArray(body["messages"]) ? body["messages"] : []
  for (const item of rawMessages) {
    if (typeof item !== "object" || item === null) continue
    const msg = item as Record<string, unknown>
    const rawRole = typeof msg["role"] === "string" ? msg["role"] : "user"
    const content = msg["content"]

    if (rawRole === "system" || rawRole === "developer") {
      const sysChunk =
        typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content.map(stringifyAnthropicContentBlock).filter(Boolean).join("\n\n")
            : ""
      if (sysChunk.trim().length > 0) {
        if (!seenAssistant) {
          systemParts.push(sysChunk)
        } else {
          conversationMessages.push({
            role: "user",
            content: `<system-reminder>\n${sysChunk}\n</system-reminder>`
          })
        }
      }
      continue
    }

    const role = rawRole === "assistant" ? "assistant" : "user"
    if (role === "assistant") seenAssistant = true

    if (typeof content === "string") {
      conversationMessages.push({ role, content })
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
          const rawInput = b["input"]
          const serializedArgs =
            typeof rawInput === "string" ? rawInput : JSON.stringify(rawInput ?? {})
          toolCalls.push({
            id: sanitizeAnthropicToolId(b["id"], `call_${toolCalls.length + 1}`),
            type: "function",
            function: {
              name: typeof b["name"] === "string" ? b["name"] : "tool",
              arguments: serializedArgs
            }
          })
        }
      }
      conversationMessages.push({
        role: "assistant",
        content: textParts.length > 0 ? textParts.join("\n") : toolCalls.length > 0 ? null : "",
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
          const rawToolContent = stringifyAnthropicContentBlock(b["content"])
          const isError = b["is_error"] === true
          const toolContent =
            isError && rawToolContent.trim().length === 0
              ? "Tool execution failed."
              : isError && !/^(error|<tool_use_error>)/i.test(rawToolContent.trim())
                ? `Error: ${rawToolContent}`
                : rawToolContent
          conversationMessages.push({
            role: "tool",
            tool_call_id: sanitizeAnthropicToolId(b["tool_use_id"], "call_1"),
            content: toolContent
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
      const allTextParts =
        userParts.length > 0 &&
        userParts.every((p) => p["type"] === "text" && typeof p["text"] === "string")
      if (allTextParts) {
        conversationMessages.push({
          role: "user",
          content: userParts.map((p) => String(p["text"])).join("\n\n")
        })
      } else if (userParts.length > 0) {
        conversationMessages.push({ role: "user", content: userParts })
      }
    }
  }

  const messages: Array<Record<string, unknown>> = [
    ...(systemParts.length > 0 ? [{ role: "system", content: systemParts.join("\n\n") }] : []),
    ...conversationMessages
  ]

  // Tools (skip Anthropic server-only built-in declarations that have a non-custom type and no input_schema)
  const rawTools = Array.isArray(body["tools"]) ? body["tools"] : null
  const tools = rawTools
    ? rawTools
        .filter((t): t is Record<string, unknown> => {
          if (typeof t !== "object" || t === null) return false
          const rec = t as Record<string, unknown>
          const hasSchema =
            typeof rec["input_schema"] === "object" && rec["input_schema"] !== null
          const rawType = typeof rec["type"] === "string" ? rec["type"] : ""
          if (!hasSchema && rawType.length > 0 && rawType !== "custom" && rawType !== "function") {
            return false
          }
          return typeof rec["name"] === "string" && rec["name"].trim().length > 0
        })
        .map((t) => ({
          type: "function",
          function: {
            name: String(t["name"]),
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

const extractChatUsageMetrics = (rawUsage: Readonly<Record<string, unknown>>): {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens: number
} => {
  const promptDetails =
    typeof rawUsage["prompt_tokens_details"] === "object" &&
    rawUsage["prompt_tokens_details"] !== null &&
    !Array.isArray(rawUsage["prompt_tokens_details"])
      ? (rawUsage["prompt_tokens_details"] as Record<string, unknown>)
      : null
  const completionDetails =
    typeof rawUsage["completion_tokens_details"] === "object" &&
    rawUsage["completion_tokens_details"] !== null &&
    !Array.isArray(rawUsage["completion_tokens_details"])
      ? (rawUsage["completion_tokens_details"] as Record<string, unknown>)
      : null
  const inputTokens =
    typeof rawUsage["prompt_tokens"] === "number" && Number.isFinite(rawUsage["prompt_tokens"])
      ? Math.max(0, Math.trunc(rawUsage["prompt_tokens"]))
      : 0
  const rawCompletionTokens =
    typeof rawUsage["completion_tokens"] === "number" && Number.isFinite(rawUsage["completion_tokens"])
      ? Math.max(0, Math.trunc(rawUsage["completion_tokens"]))
      : 0
  const totalTokens =
    typeof rawUsage["total_tokens"] === "number" && Number.isFinite(rawUsage["total_tokens"])
      ? Math.max(0, Math.trunc(rawUsage["total_tokens"]))
      : 0
  const rawReasoning =
    completionDetails &&
    typeof completionDetails["reasoning_tokens"] === "number" &&
    Number.isFinite(completionDetails["reasoning_tokens"])
      ? Math.max(0, Math.trunc(completionDetails["reasoning_tokens"]))
      : 0
  const reasoningExcludedFromCompletion =
    rawReasoning > 0 &&
    (totalTokens >= inputTokens + rawCompletionTokens + rawReasoning ||
      rawCompletionTokens === 0)
  const outputTokens = reasoningExcludedFromCompletion
    ? rawCompletionTokens + rawReasoning
    : rawCompletionTokens
  const cachedInputTokens =
    promptDetails &&
    typeof promptDetails["cached_tokens"] === "number" &&
    Number.isFinite(promptDetails["cached_tokens"])
      ? Math.max(0, Math.trunc(promptDetails["cached_tokens"]))
      : 0
  return { inputTokens, outputTokens, cachedInputTokens }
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
      id: sanitizeAnthropicToolId(tc["id"], `toolu_${contentBlocks.length + 1}`),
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
  const { inputTokens, outputTokens, cachedInputTokens: cacheRead } =
    extractChatUsageMetrics(rawUsage)

  const mappedStop = mapFinishReasonToAnthropicStop(first["finish_reason"])
  const effectiveStopReason =
    toolCalls.length > 0 && mappedStop === "end_turn" ? "tool_use" : mappedStop

  return {
    id: `msg_${input.requestId.replace(/^req_/, "")}`,
    type: "message",
    role: "assistant",
    model: input.requestedModel,
    content: contentBlocks,
    stop_reason: effectiveStopReason,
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

interface AnthropicSseToolState {
  readonly openaiIndex: number
  id: string
  name: string
  blockIndex: number
  started: boolean
  closed: boolean
  bufferedArgs: string
  emittedAnyArgs: boolean
}

type AnthropicActiveBlock =
  | { readonly kind: "thinking"; readonly index: number }
  | { readonly kind: "text"; readonly index: number }
  | { readonly kind: "tool"; readonly openaiIndex: number; readonly index: number }

/** Stateful translator: OpenAI Chat Completions SSE -> Anthropic Messages SSE. */
export const createAnthropicSseTranslator = (input: {
  readonly requestedModel: string
  readonly requestId: string
  readonly whiteLabel?: boolean | undefined
}): TranslatedSseController => {
  const msgId = `msg_${input.requestId.replace(/^req_/, "")}`
  const toolIdPrefix = msgId.replace(/^msg_/, "").slice(0, 12) || "oa"
  let started = false
  let closed = false
  let activeBlock: AnthropicActiveBlock | null = null
  let nextBlockIndex = 0
  let stopReason = "end_turn"
  let inputTokens = 0
  let outputTokens = 0
  let cachedInputTokens = 0
  const toolStates = new Map<number, AnthropicSseToolState>()
  let syntheticToolSeq = 0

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

  const closeActiveBlock = (out: Array<string>) => {
    if (activeBlock === null) return
    if (activeBlock.kind === "tool") {
      const state = toolStates.get(activeBlock.openaiIndex)
      if (state) {
        if (!state.emittedAnyArgs) {
          out.push(
            formatSseEvent("content_block_delta", {
              type: "content_block_delta",
              index: activeBlock.index,
              delta: { type: "input_json_delta", partial_json: "{}" }
            })
          )
          state.emittedAnyArgs = true
        }
        state.closed = true
      }
    }
    out.push(
      formatSseEvent("content_block_stop", {
        type: "content_block_stop",
        index: activeBlock.index
      })
    )
    activeBlock = null
  }

  const startToolBlock = (state: AnthropicSseToolState, out: Array<string>) => {
    closeActiveBlock(out)
    state.blockIndex = nextBlockIndex++
    state.started = true
    const toolId = sanitizeAnthropicToolId(
      state.id,
      `toolu_${toolIdPrefix}_${state.blockIndex}`
    )
    state.id = toolId
    const toolName = state.name.trim().length > 0 ? state.name.trim() : "tool"
    state.name = toolName
    out.push(
      formatSseEvent("content_block_start", {
        type: "content_block_start",
        index: state.blockIndex,
        content_block: {
          type: "tool_use",
          id: toolId,
          name: toolName,
          input: {}
        }
      })
    )
    activeBlock = { kind: "tool", openaiIndex: state.openaiIndex, index: state.blockIndex }
    if (state.bufferedArgs.length > 0) {
      out.push(
        formatSseEvent("content_block_delta", {
          type: "content_block_delta",
          index: state.blockIndex,
          delta: { type: "input_json_delta", partial_json: state.bufferedArgs }
        })
      )
      state.emittedAnyArgs = true
      state.bufferedArgs = ""
    }
  }

  const flushPendingToolBlocks = (out: Array<string>) => {
    const pending = [...toolStates.values()]
      .filter((s) => !s.started)
      .sort((a, b) => a.openaiIndex - b.openaiIndex)
    for (const state of pending) {
      startToolBlock(state, out)
      closeActiveBlock(out)
    }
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
      const extracted = extractChatUsageMetrics(usage)
      if (typeof usage["prompt_tokens"] === "number") inputTokens = extracted.inputTokens
      if (
        typeof usage["completion_tokens"] === "number" ||
        extracted.outputTokens > 0
      ) {
        outputTokens = extracted.outputTokens
      }
      if (extracted.cachedInputTokens > 0) {
        cachedInputTokens = extracted.cachedInputTokens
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

    const reasoningDelta =
      typeof delta["reasoning_content"] === "string"
        ? delta["reasoning_content"]
        : typeof delta["reasoning"] === "string"
          ? delta["reasoning"]
          : ""
    if (reasoningDelta.length > 0) {
      if (activeBlock?.kind !== "thinking") {
        closeActiveBlock(out)
        const idx = nextBlockIndex++
        activeBlock = { kind: "thinking", index: idx }
        out.push(
          formatSseEvent("content_block_start", {
            type: "content_block_start",
            index: idx,
            content_block: { type: "thinking", thinking: "" }
          })
        )
      }
      out.push(
        formatSseEvent("content_block_delta", {
          type: "content_block_delta",
          index: activeBlock.index,
          delta: { type: "thinking_delta", thinking: reasoningDelta }
        })
      )
    }

    const contentDelta = typeof delta["content"] === "string" ? delta["content"] : ""
    if (contentDelta.length > 0) {
      if (activeBlock?.kind !== "text") {
        closeActiveBlock(out)
        const idx = nextBlockIndex++
        activeBlock = { kind: "text", index: idx }
        out.push(
          formatSseEvent("content_block_start", {
            type: "content_block_start",
            index: idx,
            content_block: { type: "text", text: "" }
          })
        )
      }
      out.push(
        formatSseEvent("content_block_delta", {
          type: "content_block_delta",
          index: activeBlock.index,
          delta: { type: "text_delta", text: contentDelta }
        })
      )
    }

    const rawToolCalls = Array.isArray(delta["tool_calls"]) ? delta["tool_calls"] : []
    for (const rawTc of rawToolCalls) {
      if (typeof rawTc !== "object" || rawTc === null) continue
      const tc = rawTc as Record<string, unknown>
      const openaiIndex =
        typeof tc["index"] === "number" && Number.isInteger(tc["index"]) && tc["index"] >= 0
          ? tc["index"]
          : syntheticToolSeq++
      let state = toolStates.get(openaiIndex)
      if (!state) {
        state = {
          openaiIndex,
          id: "",
          name: "",
          blockIndex: -1,
          started: false,
          closed: false,
          bufferedArgs: "",
          emittedAnyArgs: false
        }
        toolStates.set(openaiIndex, state)
      }
      if (typeof tc["id"] === "string" && tc["id"].trim().length > 0) {
        state.id = tc["id"].trim()
      }
      const fn =
        typeof tc["function"] === "object" && tc["function"] !== null
          ? (tc["function"] as Record<string, unknown>)
          : null
      if (fn) {
        if (typeof fn["name"] === "string" && fn["name"].length > 0 && !state.started) {
          state.name = state.name.length === 0 ? fn["name"] : state.name + fn["name"]
        }
        const argDelta = typeof fn["arguments"] === "string" ? fn["arguments"] : ""
        if (
          state.started &&
          !state.closed &&
          activeBlock?.kind === "tool" &&
          activeBlock.openaiIndex === openaiIndex
        ) {
          if (argDelta.length > 0) {
            out.push(
              formatSseEvent("content_block_delta", {
                type: "content_block_delta",
                index: state.blockIndex,
                delta: { type: "input_json_delta", partial_json: argDelta }
              })
            )
            state.emittedAnyArgs = true
          }
        } else if (argDelta.length > 0) {
          state.bufferedArgs += argDelta
        }
      }

      if (
        !state.started &&
        state.name.trim().length > 0 &&
        (activeBlock === null || activeBlock.kind !== "tool")
      ) {
        startToolBlock(state, out)
      }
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
    closeActiveBlock(out)
    flushPendingToolBlocks(out)
    const effectiveStopReason =
      toolStates.size > 0 && stopReason === "end_turn" ? "tool_use" : stopReason
    out.push(
      formatSseEvent("message_delta", {
        type: "message_delta",
        delta: { stop_reason: effectiveStopReason, stop_sequence: null },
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
        if (role !== "system" || content.trim().length > 0) {
          messages.push({ role, content })
        }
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
        if (role !== "system" || text.trim().length > 0) {
          messages.push({ role, content: text })
        }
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
  const { inputTokens, outputTokens } = extractChatUsageMetrics(rawUsage)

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
      const extracted = extractChatUsageMetrics(usage)
      if (typeof usage["prompt_tokens"] === "number") inputTokens = extracted.inputTokens
      if (
        typeof usage["completion_tokens"] === "number" ||
        extracted.outputTokens > 0
      ) {
        outputTokens = extracted.outputTokens
      }
      if (extracted.cachedInputTokens > 0) {
        cachedInputTokens = extracted.cachedInputTokens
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

