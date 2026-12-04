// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14338)
/**
 * Defense-in-depth Qwen4 `<tool_call>` XML / JSON response & SSE stream normalizer (`#14338`).
 *
 * `psionic-qwen4-serve` emits structured OpenAI `tool_calls` deltas natively, and this module
 * ensures any raw `<tool_call>\n<function=NAME>\n<parameter=KEY>\nVAL\n</parameter>\n</function>\n</tool_call>`
 * blocks emitted inside `content` (across non-streaming JSON or arbitrary chunk-split SSE frames)
 * are cleanly normalized into structured OpenAI `tool_calls` with JSON-Schema-aware argument typing.
 */

export type Qwen4ParamPrimitiveType =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "object"
  | "array"

export type Qwen4ToolParamSchemaMap = ReadonlyMap<string, ReadonlyMap<string, Qwen4ParamPrimitiveType>>

export interface ParsedQwen4XmlToolCall {
  readonly id: string
  readonly name: string
  readonly argumentsJson: string
}

export interface ParseQwen4XmlToolCallsResult {
  readonly toolCalls: ReadonlyArray<ParsedQwen4XmlToolCall>
  readonly cleanedContent: string
  readonly mutated: boolean
}

const TOOL_CALL_OPEN_TAG = "<tool_call>"
const TOOL_CALL_CLOSE_TAG = "</tool_call>"

const normalizeSchemaType = (rawType: unknown): Qwen4ParamPrimitiveType | undefined => {
  if (typeof rawType === "string") {
    const lower = rawType.trim().toLowerCase()
    if (
      lower === "string" ||
      lower === "number" ||
      lower === "integer" ||
      lower === "boolean" ||
      lower === "object" ||
      lower === "array"
    ) {
      return lower
    }
    return undefined
  }
  if (Array.isArray(rawType)) {
    for (const entry of rawType) {
      if (entry === "null") continue
      const resolved = normalizeSchemaType(entry)
      if (resolved !== undefined) return resolved
    }
  }
  return undefined
}

/**
 * Extracts a `toolName -> paramName -> jsonSchemaType` lookup table from an outbound
 * OpenAI Chat Completions `tools` array so XML parameter values keep exact string vs scalar types.
 */
export const extractQwen4ToolParamTypes = (rawTools: unknown): Qwen4ToolParamSchemaMap => {
  const outer = new Map<string, ReadonlyMap<string, Qwen4ParamPrimitiveType>>()
  if (!Array.isArray(rawTools)) return outer

  for (const item of rawTools) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    const fnObj =
      typeof rec["function"] === "object" && rec["function"] !== null && !Array.isArray(rec["function"])
        ? (rec["function"] as Record<string, unknown>)
        : rec
    const name = typeof fnObj["name"] === "string" ? fnObj["name"].trim() : ""
    if (name.length === 0) continue

    const params = fnObj["parameters"]
    if (typeof params !== "object" || params === null || Array.isArray(params)) continue
    const props = (params as Record<string, unknown>)["properties"]
    if (typeof props !== "object" || props === null || Array.isArray(props)) continue

    const inner = new Map<string, Qwen4ParamPrimitiveType>()
    for (const [propName, propSpec] of Object.entries(props as Record<string, unknown>)) {
      if (typeof propSpec !== "object" || propSpec === null || Array.isArray(propSpec)) continue
      const schemaType = normalizeSchemaType((propSpec as Record<string, unknown>)["type"])
      if (schemaType !== undefined) {
        inner.set(propName, schemaType)
      }
    }
    outer.set(name, inner)
  }
  return outer
}

export const coerceQwen4XmlParameterValue = (
  rawValue: string,
  expectedType?: Qwen4ParamPrimitiveType | undefined
): unknown => {
  // Qwen4 Jinja templates wrap parameter values with a single newline after `<parameter=KEY>`
  // and before `</parameter>`. Strip at most one framing newline on each side to preserve multiline code indentation.
  const unframed = rawValue.replace(/^\r?\n/, "").replace(/\r?\n$/, "")
  if (expectedType === "string") {
    return unframed
  }
  const trimmed = unframed.trim()
  if (expectedType === "boolean") {
    if (trimmed === "true") return true
    if (trimmed === "false") return false
    return unframed
  }
  if (expectedType === "number" || expectedType === "integer") {
    if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(trimmed)) {
      const parsedNum = Number(trimmed)
      if (Number.isFinite(parsedNum)) {
        return expectedType === "integer" ? Math.trunc(parsedNum) : parsedNum
      }
    }
    return unframed
  }
  if (expectedType === "object" || expectedType === "array") {
    try {
      return JSON.parse(trimmed) as unknown
    } catch {
      return unframed
    }
  }

  // Schema-free fallback coercion:
  if (trimmed === "true") return true
  if (trimmed === "false") return false
  if (trimmed === "null") return null
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) {
    const parsedNum = Number(trimmed)
    if (Number.isFinite(parsedNum) && (Number.isSafeInteger(parsedNum) || trimmed.includes("."))) {
      return parsedNum
    }
  }
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return JSON.parse(trimmed) as unknown
    } catch {
      return unframed
    }
  }
  return unframed
}

const parseSingleToolCallInner = (
  inner: string,
  id: string,
  toolParamTypes?: Qwen4ToolParamSchemaMap | undefined
): ParsedQwen4XmlToolCall | null => {
  const fnMatch =
    /<function\s*=\s*"?([^">\s]+)"?\s*>([\s\S]*?)<\/function>/.exec(inner) ??
    /<function\s*=\s*"?([^">\s]+)"?\s*>([\s\S]*)$/.exec(inner)
  if (fnMatch) {
    const fnName = (fnMatch[1] ?? "").trim()
    if (fnName.length === 0) return null
    const fnBody = fnMatch[2] ?? ""
    const paramSchema = toolParamTypes?.get(fnName)
    const args: Record<string, unknown> = {}
    const paramRegex = /<parameter\s*=\s*"?([^">\s]+)"?\s*>([\s\S]*?)<\/parameter>/g
    let pMatch: RegExpExecArray | null
    while ((pMatch = paramRegex.exec(fnBody)) !== null) {
      const key = (pMatch[1] ?? "").trim()
      if (key.length === 0) continue
      const val = pMatch[2] ?? ""
      args[key] = coerceQwen4XmlParameterValue(val, paramSchema?.get(key))
    }
    return {
      id,
      name: fnName,
      argumentsJson: JSON.stringify(args)
    }
  }

  const trimmed = inner.trim()
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>
        const fnName = typeof rec["name"] === "string" ? rec["name"].trim() : ""
        if (fnName.length > 0) {
          const rawArgs = rec["arguments"] ?? rec["parameters"] ?? {}
          const argumentsJson =
            typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs ?? {})
          return {
            id,
            name: fnName,
            argumentsJson
          }
        }
      }
    } catch {
      // Not valid JSON tool_call payload.
    }
  }

  return null
}

/**
 * Parses all Qwen4 `<tool_call>...</tool_call>` blocks in `rawContent` and strips only valid
 * tool-call blocks from the visible assistant content.
 */
export const parsePsionicQwen4XmlToolCalls = (
  rawContent: string,
  toolParamTypes?: Qwen4ToolParamSchemaMap | undefined,
  startIndex = 0
): ParseQwen4XmlToolCallsResult => {
  if (!rawContent.includes(TOOL_CALL_OPEN_TAG)) {
    return { toolCalls: [], cleanedContent: rawContent, mutated: false }
  }

  const toolCalls: Array<ParsedQwen4XmlToolCall> = []
  let keptParts = ""
  let cursor = 0

  while (cursor < rawContent.length) {
    const openIdx = rawContent.indexOf(TOOL_CALL_OPEN_TAG, cursor)
    if (openIdx === -1) {
      keptParts += rawContent.slice(cursor)
      break
    }
    const closeIdx = rawContent.indexOf(TOOL_CALL_CLOSE_TAG, openIdx + TOOL_CALL_OPEN_TAG.length)
    if (closeIdx === -1) {
      keptParts += rawContent.slice(cursor)
      break
    }

    const prefix = rawContent.slice(cursor, openIdx)
    const inner = rawContent.slice(openIdx + TOOL_CALL_OPEN_TAG.length, closeIdx)
    const parsedCall = parseSingleToolCallInner(
      inner,
      `call_qwen4_${startIndex + toolCalls.length + 1}`,
      toolParamTypes
    )
    if (parsedCall !== null) {
      keptParts += prefix
      toolCalls.push(parsedCall)
    } else {
      keptParts += rawContent.slice(cursor, closeIdx + TOOL_CALL_CLOSE_TAG.length)
    }
    cursor = closeIdx + TOOL_CALL_CLOSE_TAG.length
  }

  if (toolCalls.length === 0) {
    return { toolCalls: [], cleanedContent: rawContent, mutated: false }
  }

  const cleanedContent = keptParts.trim().length === 0 ? "" : keptParts.replace(/\s+$/, "")
  return {
    toolCalls,
    cleanedContent,
    mutated: true
  }
}

/**
 * Normalizes a non-streaming OpenAI Chat Completion JSON payload if `choices[i].message.content`
 * contains raw Qwen4 `<tool_call>` XML blocks and `message.tool_calls` is absent/empty.
 */
export const normalizePsionicQwen4ChatCompletionPayload = (
  payload: Record<string, unknown>,
  toolParamTypes?: Qwen4ToolParamSchemaMap | undefined
): { readonly payload: Record<string, unknown>; readonly mutated: boolean } => {
  const rawChoices = payload["choices"]
  if (!Array.isArray(rawChoices) || rawChoices.length === 0) {
    return { payload, mutated: false }
  }

  let anyMutated = false
  let callOffset = 0
  const nextChoices = rawChoices.map((choice) => {
    if (typeof choice !== "object" || choice === null || Array.isArray(choice)) {
      return choice
    }
    const choiceRec = choice as Record<string, unknown>
    const msg = choiceRec["message"]
    if (typeof msg !== "object" || msg === null || Array.isArray(msg)) {
      return choice
    }
    const msgRec = msg as Record<string, unknown>
    if (Array.isArray(msgRec["tool_calls"]) && msgRec["tool_calls"].length > 0) {
      return choice
    }
    const content = msgRec["content"]
    if (typeof content !== "string" || !content.includes(TOOL_CALL_OPEN_TAG)) {
      return choice
    }
    const parsed = parsePsionicQwen4XmlToolCalls(content, toolParamTypes, callOffset)
    if (!parsed.mutated) {
      return choice
    }
    anyMutated = true
    callOffset += parsed.toolCalls.length
    const finish = choiceRec["finish_reason"]
    const nextFinish =
      finish === "stop" || finish === "eos" || finish === null || finish === undefined
        ? "tool_calls"
        : finish
    return {
      ...choiceRec,
      finish_reason: nextFinish,
      message: {
        ...msgRec,
        content: parsed.cleanedContent.length > 0 ? parsed.cleanedContent : null,
        tool_calls: parsed.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: tc.argumentsJson
          }
        }))
      }
    }
  })

  if (!anyMutated) {
    return { payload, mutated: false }
  }
  return {
    payload: {
      ...payload,
      choices: nextChoices
    },
    mutated: true
  }
}

const findPartialOpenTagSuffixLength = (text: string): number => {
  const maxCheck = Math.min(text.length, TOOL_CALL_OPEN_TAG.length - 1)
  for (let len = maxCheck; len >= 1; len--) {
    if (text.endsWith(TOOL_CALL_OPEN_TAG.slice(0, len))) {
      return len
    }
  }
  return 0
}

export interface PsionicQwen4SseStatus {
  readonly phase: string
  readonly detail?: string | undefined
  readonly promptTokens?: number | undefined
  readonly cachedTokens?: number | undefined
  readonly prefillDone?: number | undefined
  readonly prefillTotal?: number | undefined
  readonly prefillTps?: number | undefined
}

const OA_STATUS_COMMENT_PREFIX = ": oa-status "

export const parsePsionicQwen4SseStatusLine = (line: string): PsionicQwen4SseStatus | null => {
  if (!line.startsWith(OA_STATUS_COMMENT_PREFIX)) return null
  const jsonPart = line.slice(OA_STATUS_COMMENT_PREFIX.length).trim()
  if (!jsonPart.startsWith("{")) return null
  try {
    const raw = JSON.parse(jsonPart) as unknown
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
    const rec = raw as Record<string, unknown>
    const phase = typeof rec["phase"] === "string" ? rec["phase"].trim() : ""
    if (phase.length === 0) return null
    const detail = typeof rec["detail"] === "string" && rec["detail"].trim().length > 0
      ? rec["detail"].trim()
      : undefined
    const asPosNum = (key: string): number | undefined => {
      const v = rec[key]
      return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined
    }
    const promptTokens = asPosNum("prompt_tokens")
    const cachedTokens = asPosNum("cached_tokens")
    const prefillDone = asPosNum("prefill_done")
    const prefillTotal = asPosNum("prefill_total")
    const prefillTps = asPosNum("prefill_tps")
    return {
      phase,
      ...(detail !== undefined ? { detail } : {}),
      ...(promptTokens !== undefined ? { promptTokens } : {}),
      ...(cachedTokens !== undefined ? { cachedTokens } : {}),
      ...(prefillDone !== undefined ? { prefillDone } : {}),
      ...(prefillTotal !== undefined ? { prefillTotal } : {}),
      ...(prefillTps !== undefined ? { prefillTps } : {})
    }
  } catch {
    return null
  }
}

/**
 * Wraps a Qwen4 HTTP `Response` (SSE `text/event-stream` or `application/json`) so raw `<tool_call>`
 * XML blocks inside `content` are converted into structured OpenAI `tool_calls` deltas on the fly,
 * while passing native structured `tool_calls`, `reasoning_content`, `usage`, and `psionic_metrics`
 * straight through with zero overhead. Also parses `: oa-status {...}` SSE progress comments.
 */
export const wrapPsionicQwen4ResponseForToolCalls = (
  response: Response,
  opts?: {
    readonly toolParamTypes?: Qwen4ToolParamSchemaMap | undefined
    readonly onStatus?: ((status: PsionicQwen4SseStatus) => void) | undefined
  }
): Response => {
  if (!response.ok || !response.body) return response
  const contentType = (response.headers.get("content-type") ?? "").toLowerCase()
  const isSse = contentType.includes("text/event-stream")
  const isJson = !isSse && contentType.includes("application/json")
  if (!isSse && !isJson) return response

  const encoder = new TextEncoder()
  const decoder = new TextDecoder("utf-8")
  const reader = response.body.getReader()
  const toolParamTypes = opts?.toolParamTypes

  const nextHeaders = new Headers(response.headers)
  nextHeaders.delete("content-length")

  if (isJson) {
    let jsonBuf = ""
    const jsonStream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = await reader.read()
        if (done) {
          jsonBuf += decoder.decode()
          if (jsonBuf.length > 0) {
            let outText = jsonBuf
            try {
              const parsed = JSON.parse(jsonBuf) as unknown
              if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
                const normalized = normalizePsionicQwen4ChatCompletionPayload(
                  parsed as Record<string, unknown>,
                  toolParamTypes
                )
                if (normalized.mutated) {
                  outText = JSON.stringify(normalized.payload)
                }
              }
            } catch {
              // Forward non-JSON body unchanged.
            }
            controller.enqueue(encoder.encode(outText))
          }
          controller.close()
          return
        }
        if (value) {
          jsonBuf += decoder.decode(value, { stream: true })
        }
      },
      cancel(reason) {
        return reader.cancel(reason)
      }
    })
    return new Response(jsonStream, {
      status: response.status,
      statusText: response.statusText,
      headers: nextHeaders
    })
  }

  let lineBuf = ""
  let pendingContent = ""
  let inXmlToolCall = false
  let sawNativeToolCalls = false
  let sawAssistantRole = false
  let emittedXmlToolCallsCount = 0
  let lastChunkId = "chatcmpl-qwen4"
  let lastChunkModel = "qwen4-35b-a3b"
  let lastChunkCreated = 1

  const drainPendingContent = (forceFlushAll: boolean): {
    readonly safeText: string
    readonly extractedCalls: Array<ParsedQwen4XmlToolCall>
  } => {
    let safeText = ""
    const extractedCalls: Array<ParsedQwen4XmlToolCall> = []

    while (pendingContent.length > 0) {
      if (!inXmlToolCall) {
        const openIdx = pendingContent.indexOf(TOOL_CALL_OPEN_TAG)
        if (openIdx !== -1) {
          safeText += pendingContent.slice(0, openIdx)
          pendingContent = pendingContent.slice(openIdx)
          inXmlToolCall = true
          continue
        }
        if (forceFlushAll) {
          safeText += pendingContent
          pendingContent = ""
          break
        }
        const holdLen = findPartialOpenTagSuffixLength(pendingContent)
        if (holdLen > 0) {
          safeText += pendingContent.slice(0, pendingContent.length - holdLen)
          pendingContent = pendingContent.slice(pendingContent.length - holdLen)
        } else {
          safeText += pendingContent
          pendingContent = ""
        }
        break
      }

      const closeIdx = pendingContent.indexOf(TOOL_CALL_CLOSE_TAG)
      if (closeIdx !== -1) {
        const block = pendingContent.slice(0, closeIdx + TOOL_CALL_CLOSE_TAG.length)
        pendingContent = pendingContent.slice(closeIdx + TOOL_CALL_CLOSE_TAG.length)
        inXmlToolCall = false
        const parsed = parsePsionicQwen4XmlToolCalls(
          block,
          toolParamTypes,
          emittedXmlToolCallsCount + extractedCalls.length
        )
        if (parsed.mutated) {
          extractedCalls.push(...parsed.toolCalls)
          if (parsed.cleanedContent.length > 0) {
            safeText += parsed.cleanedContent
          }
        } else {
          safeText += block
        }
        continue
      }

      if (forceFlushAll) {
        const parsed = parsePsionicQwen4XmlToolCalls(
          pendingContent,
          toolParamTypes,
          emittedXmlToolCallsCount + extractedCalls.length
        )
        if (parsed.mutated) {
          extractedCalls.push(...parsed.toolCalls)
          if (parsed.cleanedContent.length > 0) {
            safeText += parsed.cleanedContent
          }
        } else {
          safeText += pendingContent
        }
        pendingContent = ""
        inXmlToolCall = false
      }
      break
    }

    return { safeText, extractedCalls }
  }

  const formatSseData = (obj: Record<string, unknown>): string => `data: ${JSON.stringify(obj)}\n\n`

  const processSseEventBlock = (rawBlock: string): string => {
    if (rawBlock.length === 0) return ""
    const lines = rawBlock.split("\n")
    const dataLines: Array<string> = []
    let sawOaStatus = false
    let sawOtherLine = false
    for (const l of lines) {
      const cleanL = l.endsWith("\r") ? l.slice(0, -1) : l
      if (cleanL.startsWith(OA_STATUS_COMMENT_PREFIX)) {
        sawOaStatus = true
        const parsedStatus = parsePsionicQwen4SseStatusLine(cleanL)
        if (parsedStatus !== null && opts?.onStatus) {
          try {
            opts.onStatus(parsedStatus)
          } catch {
            // Never let UI status callback interrupt SSE stream parsing.
          }
        }
        continue
      }
      if (cleanL.startsWith("data:")) {
        dataLines.push(cleanL.slice(5).trim())
      } else if (cleanL.length > 0) {
        sawOtherLine = true
      }
    }
    if (dataLines.length === 0) {
      if (sawOaStatus && !sawOtherLine) return ""
      return `${rawBlock}\n\n`
    }
    const dataPayload = dataLines.join("\n").trim()
    if (dataPayload.length === 0) {
      return `${rawBlock}\n\n`
    }
    if (dataPayload === "[DONE]") {
      let prefixOut = ""
      if (!sawNativeToolCalls && pendingContent.length > 0) {
        const drained = drainPendingContent(true)
        if (drained.safeText.length > 0) {
          prefixOut += formatSseData({
            id: lastChunkId,
            object: "chat.completion.chunk",
            created: lastChunkCreated,
            model: lastChunkModel,
            choices: [
              {
                index: 0,
                delta: {
                  ...(!sawAssistantRole ? { role: "assistant" } : {}),
                  content: drained.safeText
                },
                finish_reason: null
              }
            ]
          })
          sawAssistantRole = true
        }
        for (const tc of drained.extractedCalls) {
          const idx = emittedXmlToolCallsCount++
          prefixOut += formatSseData({
            id: lastChunkId,
            object: "chat.completion.chunk",
            created: lastChunkCreated,
            model: lastChunkModel,
            choices: [
              {
                index: 0,
                delta: {
                  ...(!sawAssistantRole ? { role: "assistant" } : {}),
                  tool_calls: [
                    {
                      index: idx,
                      id: tc.id,
                      type: "function",
                      function: {
                        name: tc.name,
                        arguments: tc.argumentsJson
                      }
                    }
                  ]
                },
                finish_reason: null
              }
            ]
          })
          sawAssistantRole = true
        }
        if (drained.extractedCalls.length > 0) {
          prefixOut += formatSseData({
            id: lastChunkId,
            object: "chat.completion.chunk",
            created: lastChunkCreated,
            model: lastChunkModel,
            choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }]
          })
        }
      }
      return `${prefixOut}data: [DONE]\n\n`
    }

    let parsed: Record<string, unknown>
    try {
      const rawJson = JSON.parse(dataPayload) as unknown
      if (typeof rawJson !== "object" || rawJson === null || Array.isArray(rawJson)) {
        return `${rawBlock}\n\n`
      }
      parsed = rawJson as Record<string, unknown>
    } catch {
      return `${rawBlock}\n\n`
    }

    if (typeof parsed["id"] === "string" && parsed["id"].length > 0) {
      lastChunkId = parsed["id"]
    }
    if (typeof parsed["model"] === "string" && parsed["model"].length > 0) {
      lastChunkModel = parsed["model"]
    }
    if (typeof parsed["created"] === "number" && Number.isFinite(parsed["created"])) {
      lastChunkCreated = parsed["created"]
    }

    const choices = parsed["choices"]
    if (!Array.isArray(choices) || choices.length === 0) {
      return `${rawBlock}\n\n`
    }
    const firstChoice = choices[0]
    if (typeof firstChoice !== "object" || firstChoice === null || Array.isArray(firstChoice)) {
      return `${rawBlock}\n\n`
    }
    const choiceRec = firstChoice as Record<string, unknown>
    const choiceIndex = typeof choiceRec["index"] === "number" ? choiceRec["index"] : 0
    const rawDelta = choiceRec["delta"]
    const deltaRec =
      typeof rawDelta === "object" && rawDelta !== null && !Array.isArray(rawDelta)
        ? (rawDelta as Record<string, unknown>)
        : {}

    if (typeof deltaRec["role"] === "string" && deltaRec["role"].length > 0) {
      sawAssistantRole = true
    }

    if (Array.isArray(deltaRec["tool_calls"]) && deltaRec["tool_calls"].length > 0) {
      sawNativeToolCalls = true
      let flushPrefix = ""
      if (pendingContent.length > 0) {
        const text = pendingContent
        pendingContent = ""
        inXmlToolCall = false
        flushPrefix = formatSseData({
          id: lastChunkId,
          object: "chat.completion.chunk",
          created: lastChunkCreated,
          model: lastChunkModel,
          choices: [{ index: choiceIndex, delta: { content: text }, finish_reason: null }]
        })
      }
      return `${flushPrefix}${rawBlock}\n\n`
    }

    if (sawNativeToolCalls) {
      return `${rawBlock}\n\n`
    }

    const hasContentString = typeof deltaRec["content"] === "string"
    const contentChunk = hasContentString ? (deltaRec["content"] as string) : ""
    const rawFinish = choiceRec["finish_reason"]
    const isFinishing = rawFinish !== null && rawFinish !== undefined

    // Fast path: no buffered XML content, no `<` in delta.content, and no prior XML tool calls to rewrite finish_reason.
    if (
      pendingContent.length === 0 &&
      !inXmlToolCall &&
      emittedXmlToolCallsCount === 0 &&
      (!hasContentString || !contentChunk.includes("<"))
    ) {
      return `${rawBlock}\n\n`
    }

    if (contentChunk.length > 0) {
      pendingContent += contentChunk
    }

    const { safeText, extractedCalls } = drainPendingContent(isFinishing)

    const otherDeltaFields: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(deltaRec)) {
      if (k === "content") continue
      otherDeltaFields[k] = v
    }
    const hasOtherDeltaFields = Object.keys(otherDeltaFields).length > 0

    let out = ""
    const extraTopLevel: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (k === "id" || k === "object" || k === "created" || k === "model" || k === "choices") {
        continue
      }
      extraTopLevel[k] = v
    }
    const hasExtraTopLevel = Object.keys(extraTopLevel).length > 0

    if (extractedCalls.length === 0) {
      const nextDelta: Record<string, unknown> = {
        ...otherDeltaFields,
        ...(safeText.length > 0 ? { content: safeText } : {})
      }
      const nextFinish =
        emittedXmlToolCallsCount > 0 && (rawFinish === "stop" || rawFinish === "eos")
          ? "tool_calls"
          : (rawFinish ?? null)
      if (
        Object.keys(nextDelta).length === 0 &&
        !isFinishing &&
        !hasExtraTopLevel
      ) {
        return ""
      }
      return formatSseData({
        id: lastChunkId,
        object: parsed["object"] ?? "chat.completion.chunk",
        created: lastChunkCreated,
        model: lastChunkModel,
        choices: [
          {
            ...choiceRec,
            index: choiceIndex,
            delta: nextDelta,
            finish_reason: nextFinish
          },
          ...choices.slice(1)
        ],
        ...extraTopLevel
      })
    }

    // Extracted >= 1 XML `<tool_call>` block!
    const safeTrimmedText =
      safeText.trim().length === 0 ? "" : safeText.replace(/\s+$/, "")
    if (hasOtherDeltaFields || safeTrimmedText.length > 0) {
      out += formatSseData({
        id: lastChunkId,
        object: parsed["object"] ?? "chat.completion.chunk",
        created: lastChunkCreated,
        model: lastChunkModel,
        choices: [
          {
            index: choiceIndex,
            delta: {
              ...otherDeltaFields,
              ...(safeTrimmedText.length > 0 ? { content: safeTrimmedText } : {})
            },
            finish_reason: null
          }
        ]
      })
    }

    for (const tc of extractedCalls) {
      const idx = emittedXmlToolCallsCount++
      out += formatSseData({
        id: lastChunkId,
        object: parsed["object"] ?? "chat.completion.chunk",
        created: lastChunkCreated,
        model: lastChunkModel,
        choices: [
          {
            index: choiceIndex,
            delta: {
              ...(!sawAssistantRole ? { role: "assistant" } : {}),
              tool_calls: [
                {
                  index: idx,
                  id: tc.id,
                  type: "function",
                  function: {
                    name: tc.name,
                    arguments: tc.argumentsJson
                  }
                }
              ]
            },
            finish_reason: null
          }
        ]
      })
      sawAssistantRole = true
    }

    if (isFinishing || hasExtraTopLevel) {
      const nextFinish =
        rawFinish === "stop" || rawFinish === "eos" || rawFinish === null || rawFinish === undefined
          ? (isFinishing ? "tool_calls" : null)
          : rawFinish
      out += formatSseData({
        id: lastChunkId,
        object: parsed["object"] ?? "chat.completion.chunk",
        created: lastChunkCreated,
        model: lastChunkModel,
        choices: [
          {
            ...choiceRec,
            index: choiceIndex,
            delta: {},
            finish_reason: nextFinish
          },
          ...choices.slice(1)
        ],
        ...extraTopLevel
      })
    }

    return out
  }

  const sseStream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (true) {
        const { done, value } = await reader.read()
        if (done) {
          lineBuf += decoder.decode()
          let out = ""
          if (lineBuf.trim().length > 0) {
            const normalizedLf = lineBuf.replace(/\r\n/g, "\n")
            const blocks = normalizedLf.split("\n\n")
            for (const b of blocks) {
              if (b.trim().length > 0) {
                out += processSseEventBlock(b)
              }
            }
          }
          if (!sawNativeToolCalls && pendingContent.length > 0) {
            out += processSseEventBlock("data: [DONE]")
          }
          if (out.length > 0) {
            controller.enqueue(encoder.encode(out))
          }
          controller.close()
          return
        }
        if (value) {
          lineBuf = (lineBuf + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n")
          let out = ""
          let sepIdx = lineBuf.indexOf("\n\n")
          while (sepIdx !== -1) {
            const rawBlock = lineBuf.slice(0, sepIdx)
            lineBuf = lineBuf.slice(sepIdx + 2)
            out += processSseEventBlock(rawBlock)
            sepIdx = lineBuf.indexOf("\n\n")
          }
          if (out.length > 0) {
            controller.enqueue(encoder.encode(out))
            return
          }
        }
      }
    },
    cancel(reason) {
      return reader.cancel(reason)
    }
  })

  return new Response(sseStream, {
    status: response.status,
    statusText: response.statusText,
    headers: nextHeaders
  })
}
