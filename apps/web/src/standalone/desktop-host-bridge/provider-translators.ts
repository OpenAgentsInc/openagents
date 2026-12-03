// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: provider-translators, #14322).
import { isObj, type UnknownRecord } from "./bridge-types.ts"
import { redactDesktopSecrets } from "./constants-and-env.ts"
import { asDesktopRec, stripDesktopModelPrefix } from "./provider-security-context.ts"

export type DesktopAnthropicContentBlock =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "tool_result"; readonly tool_use_id: string; readonly content: string }
  | { readonly type: "tool_use"; readonly id: string; readonly name: string; readonly input: UnknownRecord }
  | {
      readonly type: "image"
      readonly source: { readonly type: "base64"; readonly media_type: string; readonly data: string }
    }

export interface DesktopAnthropicMessage {
  readonly role: "user" | "assistant"
  readonly content: Array<DesktopAnthropicContentBlock>
}

export interface DesktopAnthropicTool {
  readonly name: string
  readonly description: string
  readonly input_schema: UnknownRecord
}

export type DesktopAnthropicRequest = {
  model: string
  max_tokens: number
  stream: boolean
  messages: Array<DesktopAnthropicMessage>
  system?: string
  tools?: Array<DesktopAnthropicTool>
  thinking?: { readonly type: "enabled"; readonly budget_tokens: number }
  temperature?: number
}

export type DesktopOpenAiFinishReason = "tool_calls" | "length" | "refusal" | "stop"

export interface DesktopOpenAiToolCall {
  readonly id: string
  readonly type: "function"
  readonly function: {
    readonly name: string
    readonly arguments: string
  }
}

export interface DesktopOpenAiAssistantMessage {
  readonly role: "assistant"
  readonly content: string | null
  readonly reasoning_content?: string
  readonly tool_calls?: Array<DesktopOpenAiToolCall>
}

export interface DesktopOpenAiChatCompletion {
  readonly id: string
  readonly object: "chat.completion"
  readonly created: number
  readonly model: string
  readonly choices: Array<{
    readonly index: number
    readonly message: DesktopOpenAiAssistantMessage
    readonly finish_reason: DesktopOpenAiFinishReason
  }>
  readonly usage: {
    readonly prompt_tokens: number
    readonly completion_tokens: number
    readonly total_tokens: number
    readonly prompt_tokens_details: {
      readonly cached_tokens: number
    }
  }
}

export type DesktopGeminiPart =
  | { readonly text: string }
  | { readonly inlineData: { readonly mimeType: string; readonly data: string } }
  | {
      readonly functionCall: {
        readonly id?: string
        readonly name: string
        readonly args: UnknownRecord
      }
    }
  | {
      readonly functionResponse: {
        readonly name: string
        readonly id?: string
        readonly response: { readonly output: string }
      }
    }

export interface DesktopGeminiContent {
  readonly role: "user" | "model"
  readonly parts: Array<DesktopGeminiPart>
}

export interface DesktopGeminiFunctionDeclaration {
  readonly name: string
  readonly description: string
  readonly parameters: UnknownRecord
}

export interface DesktopGeminiGenerationConfig {
  maxOutputTokens?: number
  temperature?: number
  thinkingConfig?:
    | { readonly includeThoughts: boolean; readonly thinkingBudget: number }
    | { readonly includeThoughts: true; readonly thinkingLevel: "LOW" | "MEDIUM" | "HIGH" }
}

export interface DesktopGeminiRequestPayload {
  contents: Array<DesktopGeminiContent>
  systemInstruction?: { readonly parts: Array<{ readonly text: string }> }
  tools?: Array<{ readonly functionDeclarations: Array<DesktopGeminiFunctionDeclaration> }>
  generationConfig?: DesktopGeminiGenerationConfig
}

const DESKTOP_SSE_ENCODER = new TextEncoder()

const desktopSseChunk = (payload: unknown): Uint8Array =>
  DESKTOP_SSE_ENCODER.encode(`data: ${JSON.stringify(payload)}\n\n`)

const DESKTOP_SSE_DONE_BYTES = DESKTOP_SSE_ENCODER.encode("data: [DONE]\n\n")

const desktopOpenAiContentToText = (content: unknown): string => {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  const parts: Array<string> = []
  for (const item of content) {
    const rec = asDesktopRec(item)
    if (rec && rec.type === "text" && typeof rec.text === "string") parts.push(rec.text)
    else if (typeof item === "string") parts.push(item)
  }
  return parts.join("\n")
}

const desktopParseToolArgs = (raw: unknown): UnknownRecord => {
  if (isObj(raw)) return raw
  if (typeof raw === "string") {
    const t = raw.trim()
    if (!t) return {}
    try {
      const parsed: unknown = JSON.parse(t)
      if (isObj(parsed)) return parsed
      return { value: parsed }
    } catch {
      return { raw: t }
    }
  }
  return {}
}

const desktopExtractDataUrlImage = (url: unknown): { mediaType: string; data: string } | null => {
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(url || "").trim())
  if (!m || !m[1] || !m[2]) return null
  return { mediaType: m[1].toLowerCase(), data: m[2].replace(/\s+/g, "") }
}

export const normalizeDesktopOpenAiChatRequest = (body: UnknownRecord): UnknownRecord => {
  const out: UnknownRecord = { ...body }
  const cleanModel = stripDesktopModelPrefix(typeof out.model === "string" ? out.model : "")
  if (cleanModel) out.model = cleanModel
  if (/^(?:o[134]|gpt-5|gpt-6)/i.test(cleanModel)) {
    if (typeof out.max_tokens === "number" && out.max_completion_tokens === undefined) {
      out.max_completion_tokens = out.max_tokens
    }
    delete out.max_tokens
    delete out.temperature
  } else if (/^gpt-4/i.test(cleanModel)) {
    delete out.reasoning_effort
  }
  return out
}

export const desktopOpenAiToAnthropicRequest = (body: UnknownRecord): DesktopAnthropicRequest => {
  const cleanModel = stripDesktopModelPrefix(body.model) || "claude-sonnet-4-6"
  const rawMessages = Array.isArray(body.messages) ? body.messages : []
  const systemParts: Array<string> = []
  const converted: Array<DesktopAnthropicMessage> = []

  const pushRole = (role: "user" | "assistant", blocks: ReadonlyArray<DesktopAnthropicContentBlock>): void => {
    if (blocks.length === 0) return
    const prev = converted[converted.length - 1]
    if (prev && prev.role === role) prev.content.push(...blocks)
    else converted.push({ role, content: [...blocks] })
  }

  for (const item of rawMessages) {
    const msg = asDesktopRec(item)
    if (!msg) continue
    const role = typeof msg.role === "string" ? msg.role : ""
    if (role === "system" || role === "developer") {
      const txt = desktopOpenAiContentToText(msg.content).trim()
      if (txt) systemParts.push(txt)
      continue
    }
    if (role === "tool") {
      const callId = typeof msg.tool_call_id === "string" && msg.tool_call_id ? msg.tool_call_id : "tool_call"
      pushRole("user", [
        { type: "tool_result", tool_use_id: callId, content: desktopOpenAiContentToText(msg.content) }
      ])
      continue
    }
    if (role === "assistant") {
      const blocks: Array<DesktopAnthropicContentBlock> = []
      const text = desktopOpenAiContentToText(msg.content)
      if (text) blocks.push({ type: "text", text })
      const tcs = Array.isArray(msg.tool_calls) ? msg.tool_calls : []
      for (const rawTc of tcs) {
        const tc = asDesktopRec(rawTc)
        const fn = asDesktopRec(tc?.function)
        if (!tc || !fn) continue
        blocks.push({
          type: "tool_use",
          id: typeof tc.id === "string" && tc.id ? tc.id : `call_${blocks.length}`,
          name: typeof fn.name === "string" && fn.name ? fn.name : "tool",
          input: desktopParseToolArgs(fn.arguments)
        })
      }
      pushRole("assistant", blocks)
      continue
    }
    if (role === "user") {
      const blocks: Array<DesktopAnthropicContentBlock> = []
      if (typeof msg.content === "string") {
        if (msg.content) blocks.push({ type: "text", text: msg.content })
      } else if (Array.isArray(msg.content)) {
        for (const p of msg.content) {
          const pr = asDesktopRec(p)
          if (!pr) continue
          if (pr.type === "text" && typeof pr.text === "string" && pr.text) {
            blocks.push({ type: "text", text: pr.text })
          } else if (pr.type === "image_url") {
            const img = desktopExtractDataUrlImage(asDesktopRec(pr.image_url)?.url)
            if (img) {
              blocks.push({
                type: "image",
                source: { type: "base64", media_type: img.mediaType, data: img.data }
              })
            }
          }
        }
      }
      pushRole("user", blocks)
    }
  }

  const tools: Array<DesktopAnthropicTool> = []
  if (Array.isArray(body.tools)) {
    for (const rawTool of body.tools) {
      const t = asDesktopRec(rawTool)
      const fn = asDesktopRec(t?.function)
      if (!fn || typeof fn.name !== "string" || !fn.name) continue
      tools.push({
        name: fn.name,
        description: typeof fn.description === "string" ? fn.description : "",
        input_schema: asDesktopRec(fn.parameters) || { type: "object", properties: {} }
      })
    }
  }

  let budgetTokens: number | undefined
  if (typeof body.reasoning_effort === "string") {
    const e = body.reasoning_effort.trim().toLowerCase()
    if (e === "low") budgetTokens = 4096
    else if (e === "medium") budgetTokens = 10240
    else if (e === "high" || e === "xhigh" || e === "max") budgetTokens = 24576
  }
  const reqMax =
    typeof body.max_tokens === "number" && Number.isFinite(body.max_tokens)
      ? Math.floor(body.max_tokens)
      : typeof body.max_completion_tokens === "number" && Number.isFinite(body.max_completion_tokens)
        ? Math.floor(body.max_completion_tokens)
        : 8192
  const cappedMax = Math.min(64_000, Math.max(1024, reqMax))
  const effectiveMax =
    budgetTokens !== undefined ? Math.min(64_000, Math.max(cappedMax, budgetTokens + 4096)) : cappedMax

  const out: DesktopAnthropicRequest = {
    model: cleanModel,
    max_tokens: effectiveMax,
    stream: body.stream !== false,
    messages: converted
  }
  if (systemParts.length > 0) out.system = systemParts.join("\n\n")
  if (tools.length > 0) out.tools = tools
  if (budgetTokens !== undefined) out.thinking = { type: "enabled", budget_tokens: budgetTokens }
  else if (typeof body.temperature === "number" && Number.isFinite(body.temperature)) {
    out.temperature = body.temperature
  }
  return out
}

const mapDesktopAnthropicStopReason = (sr: string): DesktopOpenAiFinishReason =>
  sr === "tool_use" ? "tool_calls" : sr === "max_tokens" ? "length" : sr === "refusal" ? "refusal" : "stop"

export const desktopAnthropicJsonToOpenAiJson = (
  raw: UnknownRecord | null | undefined,
  fallbackModel: string
): DesktopOpenAiChatCompletion => {
  const id = typeof raw?.id === "string" && raw.id.trim() ? raw.id.trim() : "chatcmpl-oa-anthropic"
  const model = typeof raw?.model === "string" && raw.model.trim() ? raw.model.trim() : fallbackModel
  const blocks = Array.isArray(raw?.content) ? raw.content : []
  const texts: Array<string> = []
  const reasonings: Array<string> = []
  const toolCalls: Array<DesktopOpenAiToolCall> = []
  for (const b of blocks) {
    const rec = asDesktopRec(b)
    if (!rec) continue
    if (rec.type === "thinking" && typeof rec.thinking === "string" && rec.thinking) {
      reasonings.push(rec.thinking)
    } else if (rec.type === "text" && typeof rec.text === "string" && rec.text) {
      texts.push(rec.text)
    } else if (rec.type === "tool_use") {
      toolCalls.push({
        id: typeof rec.id === "string" && rec.id ? rec.id : `call_${toolCalls.length}`,
        type: "function",
        function: {
          name: typeof rec.name === "string" && rec.name ? rec.name : "tool",
          arguments: JSON.stringify(rec.input ?? {})
        }
      })
    }
  }
  const stopReason = typeof raw?.stop_reason === "string" ? raw.stop_reason : ""
  const finishReason: DesktopOpenAiFinishReason = stopReason
    ? mapDesktopAnthropicStopReason(stopReason)
    : toolCalls.length > 0
      ? "tool_calls"
      : "stop"
  const usage = asDesktopRec(raw?.usage)
  const inputTokens = typeof usage?.input_tokens === "number" ? usage.input_tokens : 0
  const outputTokens = typeof usage?.output_tokens === "number" ? usage.output_tokens : 0
  const cacheRead = typeof usage?.cache_read_input_tokens === "number" ? usage.cache_read_input_tokens : 0
  const message: DesktopOpenAiAssistantMessage = {
    role: "assistant",
    content: texts.length > 0 ? texts.join("") : null,
    ...(reasonings.length > 0 ? { reasoning_content: reasonings.join("") } : {}),
    ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {})
  }
  return {
    id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message, finish_reason: finishReason }],
    usage: {
      prompt_tokens: inputTokens,
      completion_tokens: outputTokens,
      total_tokens: inputTokens + outputTokens,
      prompt_tokens_details: { cached_tokens: cacheRead }
    }
  }
}

export const desktopAnthropicJsonToOpenAiSse = (
  raw: UnknownRecord | null | undefined,
  fallbackModel: string
): ReadableStream<Uint8Array> => {
  const completion = desktopAnthropicJsonToOpenAiJson(raw, fallbackModel)
  const msg = completion.choices[0]?.message
  const finishReason = completion.choices[0]?.finish_reason || "stop"
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (typeof msg?.reasoning_content === "string" && msg.reasoning_content) {
        controller.enqueue(desktopSseChunk({ choices: [{ index: 0, delta: { reasoning_content: msg.reasoning_content } }] }))
      }
      if (typeof msg?.content === "string" && msg.content) {
        controller.enqueue(desktopSseChunk({ choices: [{ index: 0, delta: { content: msg.content } }] }))
      }
      if (Array.isArray(msg?.tool_calls)) {
        for (let i = 0; i < msg.tool_calls.length; i += 1) {
          const tc = msg.tool_calls[i]
          if (!tc) continue
          controller.enqueue(
            desktopSseChunk({
              choices: [{ index: 0, delta: { tool_calls: [{ index: i, id: tc.id, type: "function", function: tc.function }] } }]
            })
          )
        }
      }
      controller.enqueue(desktopSseChunk({ choices: [{ index: 0, delta: {}, finish_reason: finishReason }] }))
      controller.enqueue(
        desktopSseChunk({
          id: completion.id,
          object: "chat.completion.chunk",
          model: completion.model,
          choices: [],
          usage: completion.usage
        })
      )
      controller.enqueue(DESKTOP_SSE_DONE_BYTES)
      controller.close()
    }
  })
}

export const desktopAnthropicSseToOpenAiSse = (
  upstream: ReadableStream<Uint8Array>,
  model: string
): ReadableStream<Uint8Array> => {
  const decoder = new TextDecoder()
  let buffer = ""
  let inputTokens = 0
  let cacheReadTokens = 0
  let outputTokens = 0
  let nextToolIndex = 0
  const blockIndexToToolIndex = new Map<number, number>()
  let doneSent = false

  const emitDone = (controller: ReadableStreamDefaultController<Uint8Array>): void => {
    if (doneSent) return
    doneSent = true
    controller.enqueue(
      desktopSseChunk({
        id: "chatcmpl-oa-anthropic",
        object: "chat.completion.chunk",
        model,
        choices: [],
        usage: {
          prompt_tokens: inputTokens,
          completion_tokens: outputTokens,
          prompt_tokens_details: { cached_tokens: cacheReadTokens }
        }
      })
    )
    controller.enqueue(DESKTOP_SSE_DONE_BYTES)
  }

  const handleData = (dataStr: string, controller: ReadableStreamDefaultController<Uint8Array>): void => {
    let parsed: UnknownRecord | null
    try {
      parsed = asDesktopRec(JSON.parse(dataStr))
    } catch {
      return
    }
    if (!parsed) return
    const evType = typeof parsed.type === "string" ? parsed.type : ""
    if (evType === "message_start") {
      const usage = asDesktopRec(asDesktopRec(parsed.message)?.usage)
      if (usage) {
        if (typeof usage.input_tokens === "number") inputTokens = usage.input_tokens
        if (typeof usage.cache_read_input_tokens === "number") cacheReadTokens = usage.cache_read_input_tokens
      }
      return
    }
    if (evType === "content_block_start") {
      const idx = typeof parsed.index === "number" ? parsed.index : -1
      const block = asDesktopRec(parsed.content_block)
      if (block && block.type === "tool_use") {
        const toolIdx = nextToolIndex++
        if (idx >= 0) blockIndexToToolIndex.set(idx, toolIdx)
        controller.enqueue(
          desktopSseChunk({
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: toolIdx,
                      id: typeof block.id === "string" ? block.id : `call_${toolIdx}`,
                      type: "function",
                      function: {
                        name: typeof block.name === "string" ? block.name : "tool",
                        arguments: ""
                      }
                    }
                  ]
                }
              }
            ]
          })
        )
      }
      return
    }
    if (evType === "content_block_delta") {
      const idx = typeof parsed.index === "number" ? parsed.index : -1
      const delta = asDesktopRec(parsed.delta)
      if (!delta) return
      if (delta.type === "thinking_delta" && typeof delta.thinking === "string" && delta.thinking) {
        controller.enqueue(desktopSseChunk({ choices: [{ index: 0, delta: { reasoning_content: delta.thinking } }] }))
      } else if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text) {
        controller.enqueue(desktopSseChunk({ choices: [{ index: 0, delta: { content: delta.text } }] }))
      } else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string" && delta.partial_json) {
        const toolIdx = blockIndexToToolIndex.get(idx) ?? Math.max(0, nextToolIndex - 1)
        controller.enqueue(
          desktopSseChunk({
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [{ index: toolIdx, function: { arguments: delta.partial_json } }]
                }
              }
            ]
          })
        )
      }
      return
    }
    if (evType === "message_delta") {
      const usage = asDesktopRec(parsed.usage)
      if (usage && typeof usage.output_tokens === "number") outputTokens = usage.output_tokens
      const deltaRec = asDesktopRec(parsed.delta)
      const sr = typeof deltaRec?.stop_reason === "string" ? deltaRec.stop_reason : ""
      if (sr) {
        controller.enqueue(
          desktopSseChunk({
            choices: [{ index: 0, delta: {}, finish_reason: mapDesktopAnthropicStopReason(sr) }]
          })
        )
      }
      return
    }
    if (evType === "message_stop") {
      emitDone(controller)
      return
    }
    if (evType === "error") {
      const errRec = asDesktopRec(parsed.error)
      const msg = redactDesktopSecrets(
        typeof errRec?.message === "string" ? errRec.message : "Anthropic stream error"
      )
      controller.enqueue(desktopSseChunk({ error: { message: msg } }))
      emitDone(controller)
    }
  }

  const flushLine = (rawLine: string, controller: ReadableStreamDefaultController<Uint8Array>): void => {
    const line = rawLine.replace(/\r$/, "")
    if (line.startsWith("data:")) {
      const payload = line.slice(5).trim()
      if (payload && payload !== "[DONE]") handleData(payload, controller)
    }
  }

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = upstream.getReader()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let nl = buffer.indexOf("\n")
          while (nl !== -1) {
            flushLine(buffer.slice(0, nl), controller)
            buffer = buffer.slice(nl + 1)
            nl = buffer.indexOf("\n")
          }
        }
        buffer += decoder.decode()
        let nl = buffer.indexOf("\n")
        while (nl !== -1) {
          flushLine(buffer.slice(0, nl), controller)
          buffer = buffer.slice(nl + 1)
          nl = buffer.indexOf("\n")
        }
        if (buffer.trim().length > 0) {
          flushLine(buffer, controller)
          buffer = ""
        }
        emitDone(controller)
        controller.close()
      } catch (err) {
        controller.enqueue(
          desktopSseChunk({ error: { message: redactDesktopSecrets(err instanceof Error ? err.message : String(err)) } })
        )
        emitDone(controller)
        controller.close()
      } finally {
        reader.releaseLock()
      }
    }
  })
}

export const desktopOpenAiToGeminiRequest = (
  body: UnknownRecord
): { model: string; payload: DesktopGeminiRequestPayload } => {
  const cleanModel = stripDesktopModelPrefix(body.model) || "gemini-2.5-pro"
  const rawMessages = Array.isArray(body.messages) ? body.messages : []
  const toolNameByCallId = new Map<string, string>()
  for (const item of rawMessages) {
    const msg = asDesktopRec(item)
    if (!msg || msg.role !== "assistant" || !Array.isArray(msg.tool_calls)) continue
    for (const rawTc of msg.tool_calls) {
      const tc = asDesktopRec(rawTc)
      const fn = asDesktopRec(tc?.function)
      if (tc && typeof tc.id === "string" && tc.id && fn && typeof fn.name === "string" && fn.name) {
        toolNameByCallId.set(tc.id, fn.name)
      }
    }
  }
  const systemParts: Array<{ readonly text: string }> = []
  const contents: Array<DesktopGeminiContent> = []
  const pushContent = (role: "user" | "model", parts: ReadonlyArray<DesktopGeminiPart>): void => {
    if (parts.length === 0) return
    const prev = contents[contents.length - 1]
    if (prev && prev.role === role) prev.parts.push(...parts)
    else contents.push({ role, parts: [...parts] })
  }

  for (const item of rawMessages) {
    const msg = asDesktopRec(item)
    if (!msg) continue
    const role = typeof msg.role === "string" ? msg.role : ""
    if (role === "system" || role === "developer") {
      const txt = desktopOpenAiContentToText(msg.content).trim()
      if (txt) systemParts.push({ text: txt })
      continue
    }
    if (role === "tool") {
      const callId = typeof msg.tool_call_id === "string" ? msg.tool_call_id : ""
      const explicitName = typeof msg.name === "string" ? msg.name.trim() : ""
      const fnName = explicitName || toolNameByCallId.get(callId) || "tool"
      const outputText = desktopOpenAiContentToText(msg.content)
      pushContent("user", [
        {
          functionResponse: {
            name: fnName,
            ...(callId ? { id: callId } : {}),
            response: { output: outputText }
          }
        }
      ])
      continue
    }
    if (role === "assistant") {
      const parts: Array<DesktopGeminiPart> = []
      const text = desktopOpenAiContentToText(msg.content)
      if (text) parts.push({ text })
      const tcs = Array.isArray(msg.tool_calls) ? msg.tool_calls : []
      for (const rawTc of tcs) {
        const tc = asDesktopRec(rawTc)
        const fn = asDesktopRec(tc?.function)
        if (!tc || !fn || typeof fn.name !== "string" || !fn.name) continue
        parts.push({
          functionCall: {
            ...(typeof tc.id === "string" && tc.id ? { id: tc.id } : {}),
            name: fn.name,
            args: desktopParseToolArgs(fn.arguments)
          }
        })
      }
      pushContent("model", parts)
      continue
    }
    if (role === "user") {
      const parts: Array<DesktopGeminiPart> = []
      if (typeof msg.content === "string") {
        if (msg.content) parts.push({ text: msg.content })
      } else if (Array.isArray(msg.content)) {
        for (const p of msg.content) {
          const pr = asDesktopRec(p)
          if (!pr) continue
          if (pr.type === "text" && typeof pr.text === "string" && pr.text) {
            parts.push({ text: pr.text })
          } else if (pr.type === "image_url") {
            const img = desktopExtractDataUrlImage(asDesktopRec(pr.image_url)?.url)
            if (img) parts.push({ inlineData: { mimeType: img.mediaType, data: img.data } })
          }
        }
      }
      pushContent("user", parts)
    }
  }

  const functionDeclarations: Array<DesktopGeminiFunctionDeclaration> = []
  if (Array.isArray(body.tools)) {
    for (const rawTool of body.tools) {
      const fn = asDesktopRec(asDesktopRec(rawTool)?.function)
      if (!fn || typeof fn.name !== "string" || !fn.name) continue
      functionDeclarations.push({
        name: fn.name,
        description: typeof fn.description === "string" ? fn.description : "",
        parameters: asDesktopRec(fn.parameters) || { type: "object", properties: {} }
      })
    }
  }

  const generationConfig: DesktopGeminiGenerationConfig = {}
  const maxOut =
    typeof body.max_tokens === "number" && Number.isFinite(body.max_tokens)
      ? Math.floor(body.max_tokens)
      : typeof body.max_completion_tokens === "number" && Number.isFinite(body.max_completion_tokens)
        ? Math.floor(body.max_completion_tokens)
        : undefined
  if (maxOut !== undefined && maxOut > 0) generationConfig.maxOutputTokens = maxOut
  if (typeof body.temperature === "number" && Number.isFinite(body.temperature)) {
    generationConfig.temperature = body.temperature
  }
  if (typeof body.reasoning_effort === "string" && body.reasoning_effort.trim().length > 0) {
    const level = body.reasoning_effort.trim().toLowerCase()
    if (/^gemini-2\.5(?:-|$)/i.test(cleanModel)) {
      const thinkingBudget =
        level === "none" || level === "off"
          ? 0
          : level === "low"
            ? 2048
            : level === "medium"
              ? 8192
              : 24576
      generationConfig.thinkingConfig = {
        includeThoughts: thinkingBudget > 0,
        thinkingBudget
      }
    } else {
      generationConfig.thinkingConfig = {
        includeThoughts: true,
        thinkingLevel: level === "low" ? "LOW" : level === "medium" ? "MEDIUM" : "HIGH"
      }
    }
  }

  const payload: DesktopGeminiRequestPayload = { contents }
  if (systemParts.length > 0) payload.systemInstruction = { parts: systemParts }
  if (functionDeclarations.length > 0) payload.tools = [{ functionDeclarations }]
  if (Object.keys(generationConfig).length > 0) payload.generationConfig = generationConfig
  return { model: cleanModel, payload }
}

export const desktopGeminiSseToOpenAiSse = (
  upstream: ReadableStream<Uint8Array>,
  model: string
): ReadableStream<Uint8Array> => {
  const decoder = new TextDecoder()
  let buffer = ""
  let toolIndex = 0
  let emittedToolCall = false
  let promptTokens = 0
  let completionTokens = 0
  let cachedTokens = 0
  let doneSent = false

  const emitDone = (controller: ReadableStreamDefaultController<Uint8Array>): void => {
    if (doneSent) return
    doneSent = true
    controller.enqueue(
      desktopSseChunk({
        id: "chatcmpl-oa-google",
        object: "chat.completion.chunk",
        model,
        choices: [],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          prompt_tokens_details: { cached_tokens: cachedTokens }
        }
      })
    )
    controller.enqueue(DESKTOP_SSE_DONE_BYTES)
  }

  const handleData = (dataStr: string, controller: ReadableStreamDefaultController<Uint8Array>): void => {
    let parsed: UnknownRecord | null
    try {
      parsed = asDesktopRec(JSON.parse(dataStr))
    } catch {
      return
    }
    if (!parsed) return
    const errRec = asDesktopRec(parsed.error)
    if (errRec) {
      controller.enqueue(
        desktopSseChunk({
          error: {
            message: redactDesktopSecrets(
              typeof errRec.message === "string" ? errRec.message : "Google stream error"
            )
          }
        })
      )
      return
    }
    const usageMeta = asDesktopRec(parsed.usageMetadata)
    if (usageMeta) {
      if (typeof usageMeta.promptTokenCount === "number") promptTokens = usageMeta.promptTokenCount
      const cand = typeof usageMeta.candidatesTokenCount === "number" ? usageMeta.candidatesTokenCount : 0
      const thoughts = typeof usageMeta.thoughtsTokenCount === "number" ? usageMeta.thoughtsTokenCount : 0
      if (cand + thoughts > 0) completionTokens = cand + thoughts
      if (typeof usageMeta.cachedContentTokenCount === "number") cachedTokens = usageMeta.cachedContentTokenCount
    }
    const first = Array.isArray(parsed.candidates) ? asDesktopRec(parsed.candidates[0]) : null
    if (!first) return
    const firstContent = asDesktopRec(first.content)
    const parts = Array.isArray(firstContent?.parts) ? firstContent.parts : []
    for (const rawPart of parts) {
      const part = asDesktopRec(rawPart)
      if (!part) continue
      if (part.thought === true && typeof part.text === "string" && part.text) {
        controller.enqueue(desktopSseChunk({ choices: [{ index: 0, delta: { reasoning_content: part.text } }] }))
      } else if (typeof part.text === "string" && part.text) {
        controller.enqueue(desktopSseChunk({ choices: [{ index: 0, delta: { content: part.text } }] }))
      } else {
        const fc = asDesktopRec(part.functionCall)
        if (fc && typeof fc.name === "string" && fc.name) {
          const idx = toolIndex++
          emittedToolCall = true
          controller.enqueue(
            desktopSseChunk({
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: idx,
                        id: typeof fc.id === "string" && fc.id ? fc.id : `call_gemini_${idx}`,
                        type: "function",
                        function: { name: fc.name, arguments: JSON.stringify(fc.args ?? {}) }
                      }
                    ]
                  }
                }
              ]
            })
          )
        }
      }
    }
    const fr = typeof first.finishReason === "string" ? first.finishReason : ""
    if (fr) {
      const mapped: DesktopOpenAiFinishReason =
        emittedToolCall && fr === "STOP"
          ? "tool_calls"
          : fr === "MAX_TOKENS"
            ? "length"
            : fr === "SAFETY" || fr === "RECITATION"
              ? "refusal"
              : "stop"
      controller.enqueue(desktopSseChunk({ choices: [{ index: 0, delta: {}, finish_reason: mapped }] }))
    }
  }

  const flushLine = (rawLine: string, controller: ReadableStreamDefaultController<Uint8Array>): void => {
    const line = rawLine.replace(/\r$/, "")
    if (line.startsWith("data:")) {
      const payload = line.slice(5).trim()
      if (payload && payload !== "[DONE]") handleData(payload, controller)
    }
  }

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = upstream.getReader()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let nl = buffer.indexOf("\n")
          while (nl !== -1) {
            flushLine(buffer.slice(0, nl), controller)
            buffer = buffer.slice(nl + 1)
            nl = buffer.indexOf("\n")
          }
        }
        buffer += decoder.decode()
        let nl = buffer.indexOf("\n")
        while (nl !== -1) {
          flushLine(buffer.slice(0, nl), controller)
          buffer = buffer.slice(nl + 1)
          nl = buffer.indexOf("\n")
        }
        if (buffer.trim().length > 0) {
          flushLine(buffer, controller)
          buffer = ""
        }
        emitDone(controller)
        controller.close()
      } catch (err) {
        controller.enqueue(
          desktopSseChunk({ error: { message: redactDesktopSecrets(err instanceof Error ? err.message : String(err)) } })
        )
        emitDone(controller)
        controller.close()
      } finally {
        reader.releaseLock()
      }
    }
  })
}

export const desktopGeminiJsonToOpenAiJson = (
  raw: UnknownRecord | null | undefined,
  fallbackModel: string
): DesktopOpenAiChatCompletion => {
  const first = Array.isArray(raw?.candidates) ? asDesktopRec(raw.candidates[0]) : null
  const firstContent = asDesktopRec(first?.content)
  const parts = Array.isArray(firstContent?.parts) ? firstContent.parts : []
  const texts: Array<string> = []
  const reasonings: Array<string> = []
  const toolCalls: Array<DesktopOpenAiToolCall> = []
  for (const rawPart of parts) {
    const part = asDesktopRec(rawPart)
    if (!part) continue
    if (part.thought === true && typeof part.text === "string" && part.text) {
      reasonings.push(part.text)
    } else if (typeof part.text === "string" && part.text) {
      texts.push(part.text)
    } else {
      const fc = asDesktopRec(part.functionCall)
      if (fc && typeof fc.name === "string" && fc.name) {
        const idx = toolCalls.length
        toolCalls.push({
          id: typeof fc.id === "string" && fc.id ? fc.id : `call_gemini_${idx}`,
          type: "function",
          function: { name: fc.name, arguments: JSON.stringify(fc.args ?? {}) }
        })
      }
    }
  }
  const fr = typeof first?.finishReason === "string" ? first.finishReason : ""
  const finishReason: DesktopOpenAiFinishReason =
    toolCalls.length > 0 && (fr === "STOP" || !fr)
      ? "tool_calls"
      : fr === "MAX_TOKENS"
        ? "length"
        : fr === "SAFETY" || fr === "RECITATION"
          ? "refusal"
          : "stop"
  const usageMeta = asDesktopRec(raw?.usageMetadata)
  const promptTokens = typeof usageMeta?.promptTokenCount === "number" ? usageMeta.promptTokenCount : 0
  const completionTokens =
    (typeof usageMeta?.candidatesTokenCount === "number" ? usageMeta.candidatesTokenCount : 0) +
    (typeof usageMeta?.thoughtsTokenCount === "number" ? usageMeta.thoughtsTokenCount : 0)
  const cachedTokens =
    typeof usageMeta?.cachedContentTokenCount === "number" ? usageMeta.cachedContentTokenCount : 0
  const message: DesktopOpenAiAssistantMessage = {
    role: "assistant",
    content: texts.length > 0 ? texts.join("") : null,
    ...(reasonings.length > 0 ? { reasoning_content: reasonings.join("") } : {}),
    ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {})
  }
  return {
    id: "chatcmpl-oa-google",
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: fallbackModel,
    choices: [{ index: 0, message, finish_reason: finishReason }],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
      prompt_tokens_details: { cached_tokens: cachedTokens }
    }
  }
}
