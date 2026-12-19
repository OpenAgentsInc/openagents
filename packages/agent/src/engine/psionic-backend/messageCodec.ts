/**
 * Message & OpenAI `/v1/chat/completions` SSE codec for `PsionicRuntimeBackend` (`Wave 4B` / `#14810`).
 */
import { extractToolInputJsonSchema } from "../../dynamicTools.ts"
import type { StoredSessionItem, StoredToolPart } from "./types.ts"

const asRec = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}

export function extractStoredToolText(part: StoredToolPart): string {
  const chunks: Array<string> = []
  for (const item of part.state.content) {
    if (typeof item["text"] === "string") {
      chunks.push(item["text"])
    }
  }
  return chunks.join("\n")
}

function extractResultValueText(val: unknown): string {
  if (typeof val === "string") return val
  const rec = asRec(val)
  if (typeof rec["value"] === "string") return rec["value"]
  if (typeof rec["text"] === "string") return rec["text"]
  if (Array.isArray(rec["value"])) {
    return (rec["value"] as Array<unknown>)
      .map((item) => {
        const r = asRec(item)
        return typeof r["text"] === "string" ? r["text"] : ""
      })
      .filter(Boolean)
      .join("\n")
  }
  return val !== undefined ? JSON.stringify(val) : ""
}

export function storedItemsToHookContextMessages(
  items: ReadonlyArray<StoredSessionItem>
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  for (const item of items) {
    if (item.type === "user" || item.type === "synthetic") {
      const parts: Array<Record<string, unknown>> = []
      const text = item.text ?? ""
      if (text.length > 0 || !item.files?.length) {
        parts.push({ type: "text", text })
      }
      for (const f of item.files ?? []) {
        const comma = f.uri.indexOf(",")
        const header = comma >= 0 ? f.uri.slice(0, comma) : ""
        const mimeMatch = header.match(/^data:([^;]+);base64$/i)
        parts.push({
          type: "file",
          mediaType: mimeMatch?.[1] ?? "application/octet-stream",
          data: f.uri,
          filename: f.name
        })
      }
      out.push({ id: item.id, role: "user", content: parts })
      continue
    }
    if (item.type === "assistant") {
      const storedParts = item.parts ?? item.content ?? []
      const assistantContent: Array<Record<string, unknown>> = []
      const toolResults: Array<Record<string, unknown>> = []
      for (const p of storedParts) {
        if (p.type === "reasoning" && p.text.length > 0) {
          assistantContent.push({ type: "reasoning", text: p.text })
        } else if (p.type === "text" && p.text.length > 0) {
          assistantContent.push({ type: "text", text: p.text })
        } else if (p.type === "tool") {
          assistantContent.push({
            type: "tool-call",
            toolCallId: p.id,
            toolName: p.name,
            input: p.state.input,
            ...(p.extraContent ? { extra_content: p.extraContent } : {})
          })
          toolResults.push({
            type: "tool-result",
            id: p.id,
            toolCallId: p.id,
            name: p.name,
            toolName: p.name,
            result: {
              type: "text",
              value: extractStoredToolText(p)
            }
          })
        }
      }
      if (assistantContent.length > 0 || item.extraContent || item.reasoningDetails) {
        out.push({
          id: item.id,
          role: "assistant",
          content: assistantContent,
          ...(item.extraContent ? { extra_content: item.extraContent } : {}),
          ...(item.reasoningDetails ? { reasoning_details: item.reasoningDetails } : {})
        })
      }
      if (toolResults.length > 0) {
        out.push({ role: "tool", content: toolResults })
      }
    }
  }
  return out
}

export function hookContextToOpenAiPayload(input: {
  readonly modelId: string
  readonly system: ReadonlyArray<{ readonly type: string; readonly text?: string | undefined }>
  readonly messages: ReadonlyArray<unknown>
  readonly tools: Readonly<Record<string, { readonly description?: string | undefined; readonly input?: unknown }>>
  readonly toolChoice?: unknown
}): Record<string, unknown> {
  const openAiMessages: Array<Record<string, unknown>> = []
  const systemText = input.system
    .map((s) => (typeof s.text === "string" ? s.text : ""))
    .filter((s) => s.length > 0)
    .join("\n\n")
  if (systemText.length > 0) {
    openAiMessages.push({ role: "system", content: systemText })
  }

  for (const raw of input.messages) {
    const msg = asRec(raw)
    const role = typeof msg["role"] === "string" ? msg["role"] : ""
    const content = msg["content"]
    if (role === "system") {
      const txt = typeof content === "string" ? content : ""
      if (txt) openAiMessages.push({ role: "system", content: txt })
      continue
    }
    if (role === "user") {
      if (typeof content === "string") {
        openAiMessages.push({ role: "user", content })
        continue
      }
      const parts = Array.isArray(content) ? content : []
      const hasMedia = parts.some((p) => asRec(p)["type"] === "file" || asRec(p)["type"] === "image_url")
      if (!hasMedia) {
        const joined = parts
          .map((p) => (typeof asRec(p)["text"] === "string" ? String(asRec(p)["text"]) : ""))
          .join("\n")
        openAiMessages.push({ role: "user", content: joined })
      } else {
        const multi: Array<Record<string, unknown>> = []
        for (const p of parts) {
          const pr = asRec(p)
          if (pr["type"] === "text" && typeof pr["text"] === "string") {
            multi.push({ type: "text", text: pr["text"] })
          } else if (pr["type"] === "file") {
            const uri = typeof pr["data"] === "string" ? pr["data"] : typeof pr["uri"] === "string" ? pr["uri"] : ""
            if (uri) multi.push({ type: "image_url", image_url: { url: uri } })
          } else if (pr["type"] === "image_url") {
            multi.push(pr)
          }
        }
        openAiMessages.push({ role: "user", content: multi })
      }
      continue
    }
    if (role === "assistant") {
      if (typeof content === "string") {
        openAiMessages.push({ role: "assistant", content })
        continue
      }
      const parts = Array.isArray(content) ? content : []
      const textChunks: Array<string> = []
      const reasoningChunks: Array<string> = []
      const toolCalls: Array<Record<string, unknown>> = []
      for (const p of parts) {
        const pr = asRec(p)
        if (pr["type"] === "text" && typeof pr["text"] === "string") {
          textChunks.push(pr["text"])
        } else if (pr["type"] === "reasoning" && typeof pr["text"] === "string") {
          reasoningChunks.push(pr["text"])
        } else if (pr["type"] === "tool-call") {
          const callId = String(pr["toolCallId"] ?? pr["id"] ?? `call_${toolCalls.length + 1}`)
          const toolName = String(pr["toolName"] ?? pr["name"] ?? "tool")
          const rawArgs = pr["input"] ?? pr["args"] ?? {}
          const tcExtra =
            typeof pr["extra_content"] === "object" && pr["extra_content"] !== null && !Array.isArray(pr["extra_content"])
              ? (pr["extra_content"] as Record<string, unknown>)
              : undefined
          toolCalls.push({
            id: callId,
            type: "function",
            function: {
              name: toolName,
              arguments: typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs)
            },
            ...(tcExtra ? { extra_content: tcExtra } : {})
          })
        }
      }
      const joinedText = textChunks.join("")
      const joinedReasoning = reasoningChunks.join("")
      const msgExtra =
        typeof msg["extra_content"] === "object" && msg["extra_content"] !== null && !Array.isArray(msg["extra_content"])
          ? (msg["extra_content"] as Record<string, unknown>)
          : undefined
      const msgReasoningDetails = Array.isArray(msg["reasoning_details"])
        ? msg["reasoning_details"]
        : undefined
      openAiMessages.push({
        role: "assistant",
        content: joinedText.length > 0 ? joinedText : toolCalls.length > 0 ? null : "",
        ...(joinedReasoning.length > 0 ? { reasoning_content: joinedReasoning } : {}),
        ...(msgReasoningDetails && msgReasoningDetails.length > 0 ? { reasoning_details: msgReasoningDetails } : {}),
        ...(msgExtra ? { extra_content: msgExtra } : {}),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {})
      })
      continue
    }
    if (role === "tool") {
      const parts = Array.isArray(content) ? content : []
      for (const p of parts) {
        const pr = asRec(p)
        if (pr["type"] === "tool-result") {
          const callId = String(pr["toolCallId"] ?? pr["id"] ?? "")
          openAiMessages.push({
            role: "tool",
            tool_call_id: callId,
            content: extractResultValueText(pr["result"])
          })
        }
      }
    }
  }

  const openAiTools = Object.entries(input.tools).map(([name, def]) => ({
    type: "function" as const,
    function: {
      name,
      description: def.description ?? "",
      parameters: extractToolInputJsonSchema(def.input)
    }
  }))

  return {
    model: input.modelId,
    messages: openAiMessages,
    ...(openAiTools.length > 0 ? { tools: openAiTools } : {}),
    ...(input.toolChoice !== undefined && input.toolChoice !== "auto"
      ? { tool_choice: input.toolChoice }
      : {}),
    stream: true,
    stream_options: { include_usage: true }
  }
}

export interface ParsedChatStreamResult {
  readonly text: string
  readonly reasoning: string
  readonly extraContent?: Record<string, unknown> | undefined
  readonly reasoningDetails?: ReadonlyArray<unknown> | undefined
  readonly toolCalls: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly rawArguments: string
    readonly extraContent?: Record<string, unknown> | undefined
  }>
  readonly usage: {
    readonly inputTokens: number
    readonly outputTokens: number
    readonly reasoningTokens: number
    readonly cacheReadTokens: number
  }
}

export async function consumeOpenAiChatResponse(
  response: Response,
  callbacks: {
    readonly onTextDelta: (delta: string) => void
    readonly onReasoningDelta: (delta: string) => void
    readonly onToolInputStarted: (id: string, name: string) => void
  }
): Promise<ParsedChatStreamResult> {
  const ctype = (response.headers.get("content-type") ?? "").toLowerCase()
  let text = ""
  let reasoning = ""
  let assistantExtraContent: Record<string, unknown> | undefined
  let assistantReasoningDetails: Array<unknown> | undefined
  let inputTokens = 0
  let outputTokens = 0
  let reasoningTokens = 0
  let cacheReadTokens = 0
  const toolAcc = new Map<
    number,
    { id: string; name: string; args: string; announced: boolean; extraContent?: Record<string, unknown> | undefined }
  >()

  let sawTerminalSignal = !ctype.includes("text/event-stream")
  const applyPayload = (payload: Record<string, unknown>, isNonStreaming: boolean) => {
    if (payload["error"]) {
      const errRec = asRec(payload["error"])
      const rawMsg = String(errRec["message"] ?? payload["error"])
      const cleanMsg =
        rawMsg
          .replace(
            /\s*If generating a large file write or edit,\s*split it into smaller incremental steps\.?/gi,
            ""
          )
          .trim() || rawMsg
      throw new Error(cleanMsg)
    }
    const usage = asRec(payload["usage"])
    if (typeof usage["prompt_tokens"] === "number") inputTokens = usage["prompt_tokens"]
    if (typeof usage["completion_tokens"] === "number") outputTokens = usage["completion_tokens"]
    const pDetails = asRec(usage["prompt_tokens_details"])
    if (typeof pDetails["cached_tokens"] === "number") cacheReadTokens = pDetails["cached_tokens"]
    const cDetails = asRec(usage["completion_tokens_details"])
    if (typeof cDetails["reasoning_tokens"] === "number") reasoningTokens = cDetails["reasoning_tokens"]

    const choices = Array.isArray(payload["choices"]) ? payload["choices"] : []
    const first = asRec(choices[0])
    if (typeof first["finish_reason"] === "string" && first["finish_reason"].trim().length > 0) {
      sawTerminalSignal = true
    }
    const delta = asRec(isNonStreaming ? first["message"] : (first["delta"] ?? first["message"]))
    const rChunk =
      typeof delta["reasoning_content"] === "string"
        ? delta["reasoning_content"]
        : typeof delta["reasoning"] === "string"
          ? delta["reasoning"]
          : typeof delta["thought"] === "string"
            ? delta["thought"]
            : ""
    if (rChunk.length > 0) {
      reasoning += rChunk
      callbacks.onReasoningDelta(rChunk)
    }
    if (typeof delta["content"] === "string" && delta["content"].length > 0) {
      text += delta["content"]
      callbacks.onTextDelta(delta["content"])
    }
    if (typeof delta["extra_content"] === "object" && delta["extra_content"] !== null && !Array.isArray(delta["extra_content"])) {
      assistantExtraContent = {
        ...(assistantExtraContent ?? {}),
        ...(delta["extra_content"] as Record<string, unknown>)
      }
    }
    if (Array.isArray(delta["reasoning_details"]) && delta["reasoning_details"].length > 0) {
      assistantReasoningDetails = [...(assistantReasoningDetails ?? []), ...delta["reasoning_details"]]
    }
    const tcArr = Array.isArray(delta["tool_calls"]) ? delta["tool_calls"] : []
    for (let idx = 0; idx < tcArr.length; idx += 1) {
      const tc = asRec(tcArr[idx])
      const slotIdx = typeof tc["index"] === "number" ? tc["index"] : idx
      let slot = toolAcc.get(slotIdx)
      if (!slot) {
        slot = { id: "", name: "", args: "", announced: false }
        toolAcc.set(slotIdx, slot)
      }
      if (typeof tc["id"] === "string" && tc["id"].length > 0) {
        slot.id = tc["id"]
      }
      const fn = asRec(tc["function"])
      if (typeof fn["name"] === "string" && fn["name"].length > 0) {
        slot.name = isNonStreaming ? fn["name"] : `${slot.name}${fn["name"]}`
      }
      if (typeof fn["arguments"] === "string" && fn["arguments"].length > 0) {
        slot.args += fn["arguments"]
      }
      if (typeof tc["extra_content"] === "object" && tc["extra_content"] !== null && !Array.isArray(tc["extra_content"])) {
        slot.extraContent = {
          ...(slot.extraContent ?? {}),
          ...(tc["extra_content"] as Record<string, unknown>)
        }
      }
      if (!slot.announced && slot.id.length > 0 && slot.name.length > 0) {
        slot.announced = true
        callbacks.onToolInputStarted(slot.id, slot.name)
      }
    }
  }

  if (!ctype.includes("text/event-stream") || !response.body) {
    const raw = await response.text()
    if (raw.trim().startsWith("{")) {
      applyPayload(JSON.parse(raw) as Record<string, unknown>, true)
    }
  } else {
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buf = ""
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let nl = buf.indexOf("\n")
        while (nl !== -1) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (line.startsWith("data:")) {
            const dataStr = line.slice(5).trim()
            if (dataStr === "[DONE]") {
              sawTerminalSignal = true
              break
            }
            if (dataStr.startsWith("{")) {
              applyPayload(JSON.parse(dataStr) as Record<string, unknown>, false)
            }
          }
          nl = buf.indexOf("\n")
        }
      }
      const rem = buf.trim()
      if (rem.startsWith("data:")) {
        const dataStr = rem.slice(5).trim()
        if (dataStr === "[DONE]") {
          sawTerminalSignal = true
        } else if (dataStr.startsWith("{")) {
          applyPayload(JSON.parse(dataStr) as Record<string, unknown>, false)
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined)
    }
  }

  if (!sawTerminalSignal) {
    const hasIncompleteToolArgs = [...toolAcc.values()].some((slot) => {
      if (slot.name.trim().length === 0 || slot.args.trim().length === 0) return false
      try {
        JSON.parse(slot.args)
        return false
      } catch {
        return true
      }
    })
    if (hasIncompleteToolArgs) {
      throw new Error("Upstream inference stream interrupted before completion (timeout or connection reset).")
    }
  }

  const orderedCalls = [...toolAcc.entries()]
    .sort((a, b) => a[0] - b[0])
    .filter(([, s]) => s.name.trim().length > 0)
    .map(([idx, s]) => {
      const id = s.id || `call_${idx + 1}`
      if (!s.announced) {
        callbacks.onToolInputStarted(id, s.name)
      }
      return {
        id,
        name: s.name.trim(),
        rawArguments: s.args.trim() || "{}",
        ...(s.extraContent ? { extraContent: s.extraContent } : {})
      }
    })

  return {
    text,
    reasoning,
    ...(assistantExtraContent ? { extraContent: assistantExtraContent } : {}),
    ...(assistantReasoningDetails && assistantReasoningDetails.length > 0 ? { reasoningDetails: assistantReasoningDetails } : {}),
    toolCalls: orderedCalls,
    usage: {
      inputTokens,
      outputTokens,
      reasoningTokens,
      cacheReadTokens
    }
  }
}
