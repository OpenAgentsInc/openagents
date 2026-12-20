// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14338)
/**
 * Quarantined non-`PsionicWire v2` batch JSON payload & HTTP `Response` `<tool_call>` XML
 * fallback normalizers (`#14338`, `#14902`, `#14957`).
 *
 * Strictly bypassed when `X-Psionic-Wire: v2` is active (`isPsionicQwen4WireV2Response(res) === true`).
 */
import * as Option from "effect/Option"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  isPsionicQwen4WireV2Response,
  OA_STATUS_COMMENT_PREFIX,
  parsePsionicQwen4SseStatusLine,
  type PsionicQwen4SseStatus
} from "./qwen4SseStatus.ts"
import {
  decodeQwen4JsonRecordOption,
  findMatchingToolCallCloseIdx,
  matchBareFunctionAt,
  measureVisibleNonThinkLength,
  parseToolCallWrapperInner,
  QWEN4_XML_PROSE_DOMINANCE_MAX_RATIO,
  scanCommonMarkFenceSpanEnd,
  scanExampleBlockEnd,
  scanHtmlCommentEnd,
  scanInlineCodeSpanEnd,
  stripTrailingOrphanQwen4ThinkCloseImpl,
  THINK_OPEN_AT_START_RE,
  TOOL_CALL_CLOSE_TAG,
  TOOL_CALL_OPEN_TAG,
  type ParsedQwen4XmlToolCall,
  type ParseQwen4XmlToolCallsResult,
  type Qwen4ToolParamSchemaMap
} from "./qwen4XmlEntityAndCoerce.ts"
import {
  createQwen4XmlToolCallStreamNormalizerImpl,
  type Qwen4XmlToolCallStreamNormalizer
} from "./qwen4XmlStreamFallback.ts"

export function parsePsionicQwen4XmlToolCallsImpl(
  rawContent: string,
  toolParamTypes?: Qwen4ToolParamSchemaMap | undefined,
  startIndex = 0
): ParseQwen4XmlToolCallsResult {
  const hasPotentialXml =
    rawContent.includes(TOOL_CALL_OPEN_TAG) ||
    rawContent.includes("<function") ||
    rawContent.includes("</")
  if (!hasPotentialXml) {
    return { toolCalls: [], cleanedContent: rawContent, mutated: false }
  }

  const toolCalls: Array<ParsedQwen4XmlToolCall> = []
  let keptParts = ""
  let claimedToolChars = 0
  let i = 0

  while (i < rawContent.length) {
    if (i === 0 || rawContent[i - 1] === "\n") {
      const fenceEnd = scanCommonMarkFenceSpanEnd(rawContent, i)
      if (fenceEnd !== null) {
        keptParts += rawContent.slice(i, fenceEnd)
        i = fenceEnd
        continue
      }
    }

    const ch = rawContent[i]!
    if (ch === "`") {
      const inlineEnd = scanInlineCodeSpanEnd(rawContent, i)
      if (inlineEnd !== null) {
        keptParts += rawContent.slice(i, inlineEnd)
        i = inlineEnd
        continue
      }
      let tickRun = 1
      while (i + tickRun < rawContent.length && rawContent[i + tickRun] === "`") tickRun += 1
      keptParts += rawContent.slice(i, i + tickRun)
      i += tickRun
      continue
    }

    if (ch === "<") {
      const commentEnd = scanHtmlCommentEnd(rawContent, i)
      if (commentEnd !== null) {
        keptParts += rawContent.slice(i, commentEnd)
        i = commentEnd
        continue
      }
      const exampleEnd = scanExampleBlockEnd(rawContent, i)
      if (exampleEnd !== null) {
        keptParts += rawContent.slice(i, exampleEnd)
        i = exampleEnd
        continue
      }
      const thinkOpenM = THINK_OPEN_AT_START_RE.exec(
        rawContent.slice(i, Math.min(rawContent.length, i + 24))
      )
      if (thinkOpenM) {
        const afterThinkOpen = i + thinkOpenM[0].length
        const closeRe = /<\/(?:think|thinking)\s*>/gi
        closeRe.lastIndex = afterThinkOpen
        const closeThinkM = closeRe.exec(rawContent)
        const thinkEnd =
          closeThinkM !== null ? closeThinkM.index + closeThinkM[0].length : rawContent.length
        keptParts += rawContent.slice(i, thinkEnd)
        i = thinkEnd
        continue
      }

      if (rawContent.startsWith(TOOL_CALL_OPEN_TAG, i)) {
        const afterOpen = i + TOOL_CALL_OPEN_TAG.length
        const closeIdx = findMatchingToolCallCloseIdx(rawContent, afterOpen)
        if (closeIdx !== -1) {
          const inner = rawContent.slice(afterOpen, closeIdx)
          const parsedCalls = parseToolCallWrapperInner(
            inner,
            startIndex + toolCalls.length,
            toolParamTypes
          )
          const endIdx = closeIdx + TOOL_CALL_CLOSE_TAG.length
          if (parsedCalls !== null && parsedCalls.length > 0) {
            toolCalls.push(...parsedCalls)
            claimedToolChars += endIdx - i
            i = endIdx
            continue
          }
        }
      } else if (rawContent.startsWith("<function", i)) {
        const bareMatched = matchBareFunctionAt(
          rawContent,
          i,
          `call_qwen4_${startIndex + toolCalls.length + 1}`,
          toolParamTypes
        )
        if (bareMatched !== null) {
          toolCalls.push(bareMatched.call)
          claimedToolChars += bareMatched.endIdx - i
          i = bareMatched.endIdx
          continue
        }
      }
    }

    let nextSig = i + 1
    while (nextSig < rawContent.length) {
      const c = rawContent[nextSig]!
      if (c === "\n" || c === "`" || c === "<") break
      nextSig += 1
    }
    keptParts += rawContent.slice(i, nextSig)
    i = nextSig
  }

  if (toolCalls.length === 0) {
    const strippedOrphan = stripTrailingOrphanQwen4ThinkCloseImpl(rawContent)
    if (strippedOrphan !== rawContent) {
      return {
        toolCalls: [],
        cleanedContent: strippedOrphan,
        mutated: true
      }
    }
    return { toolCalls: [], cleanedContent: rawContent, mutated: false }
  }

  const strippedKept = stripTrailingOrphanQwen4ThinkCloseImpl(keptParts)
  const visibleProseChars = measureVisibleNonThinkLength(strippedKept)
  const totalVisibleChars = visibleProseChars + claimedToolChars
  if (
    totalVisibleChars > 0 &&
    visibleProseChars / totalVisibleChars > QWEN4_XML_PROSE_DOMINANCE_MAX_RATIO
  ) {
    const strippedFull = stripTrailingOrphanQwen4ThinkCloseImpl(rawContent)
    return {
      toolCalls: [],
      cleanedContent: strippedFull,
      mutated: strippedFull !== rawContent
    }
  }

  const cleanedContent = strippedKept.trim().length === 0 ? "" : strippedKept.replace(/\s+$/, "")
  return {
    toolCalls,
    cleanedContent,
    mutated: true
  }
}

export function normalizePsionicQwen4ChatCompletionPayloadImpl(
  payload: Record<string, unknown>,
  toolParamTypes?: Qwen4ToolParamSchemaMap | undefined
): { readonly payload: Record<string, unknown>; readonly mutated: boolean } {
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
    const content = msgRec["content"]
    if (typeof content !== "string") {
      return choice
    }
    if (Array.isArray(msgRec["tool_calls"]) && msgRec["tool_calls"].length > 0) {
      const cleanedExisting = stripTrailingOrphanQwen4ThinkCloseImpl(content)
      if (cleanedExisting === content) return choice
      anyMutated = true
      return {
        ...choiceRec,
        message: {
          ...msgRec,
          content: cleanedExisting.length > 0 ? cleanedExisting : null
        }
      }
    }
    const parsed = parsePsionicQwen4XmlToolCallsImpl(content, toolParamTypes, callOffset)
    if (!parsed.mutated) {
      return choice
    }
    anyMutated = true
    if (parsed.toolCalls.length === 0) {
      return {
        ...choiceRec,
        message: {
          ...msgRec,
          content: parsed.cleanedContent
        }
      }
    }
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

export function wrapPsionicQwen4ResponseForToolCallsImpl(
  response: Response,
  opts?: {
    readonly toolParamTypes?: Qwen4ToolParamSchemaMap | undefined
    readonly onStatus?: ((status: PsionicQwen4SseStatus) => void) | undefined
  },
  createNormalizer?:
    | ((toolParamTypes?: Qwen4ToolParamSchemaMap | undefined) => Qwen4XmlToolCallStreamNormalizer)
    | undefined
): Response {
  if (!response.ok || !response.body) return response
  // Strict fallback-only gate (#14914): when server echoes `X-Psionic-Wire: v2`,
  // bypass client XML/regex normalization completely (`0` normalizer scans).
  if (isPsionicQwen4WireV2Response(response)) {
    if (!opts?.onStatus) return response
    const contentType = (response.headers.get("content-type") ?? "").toLowerCase()
    if (!contentType.includes("text/event-stream")) return response
    const decoder = new TextDecoder("utf-8")
    const reader = response.body.getReader()
    let statusLineBuf = ""
    const passthrough = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { done, value } = await reader.read()
        if (done) {
          controller.close()
          return
        }
        if (value) {
          statusLineBuf += decoder.decode(value, { stream: true }).replaceAll("\r\n", "\n")
          let nl = statusLineBuf.indexOf("\n")
          while (nl !== -1) {
            const line = statusLineBuf.slice(0, nl)
            statusLineBuf = statusLineBuf.slice(nl + 1)
            if (line.startsWith(OA_STATUS_COMMENT_PREFIX)) {
              const parsedStatus = parsePsionicQwen4SseStatusLine(line)
              if (parsedStatus !== null && opts.onStatus) {
                try {
                  opts.onStatus(parsedStatus)
                } catch (err) {
                  recordNonFatalError("qwen4XmlToolCalls", err, "onStatus-callback")
                }
              }
            }
            nl = statusLineBuf.indexOf("\n")
          }
          controller.enqueue(value)
        }
      },
      cancel(reason) {
        return reader.cancel(reason)
      }
    })
    return new Response(passthrough, {
      status: response.status,
      statusText: response.statusText,
      headers: new Headers(response.headers)
    })
  }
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
            const parsedOpt = decodeQwen4JsonRecordOption(jsonBuf)
            if (Option.isSome(parsedOpt)) {
              const normalized = normalizePsionicQwen4ChatCompletionPayloadImpl(
                parsedOpt.value,
                toolParamTypes
              )
              if (normalized.mutated) {
                outText = JSON.stringify(normalized.payload)
              }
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

  const streamNormalizer = createNormalizer
    ? createNormalizer(toolParamTypes)
    : createQwen4XmlToolCallStreamNormalizerImpl(toolParamTypes, parsePsionicQwen4XmlToolCallsImpl)
  let lineBuf = ""
  let sawAssistantRole = false
  let lastChunkId = "chatcmpl-qwen4"
  let lastChunkModel = "qwen4-35b-a3b"
  let lastChunkCreated = 1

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
          } catch (err) {
            recordNonFatalError("qwen4XmlToolCalls", err, "onStatus-callback")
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
      if (!streamNormalizer.sawNativeToolCalls() && streamNormalizer.hasPendingContent()) {
        const baseIdx = streamNormalizer.emittedXmlToolCallsCount()
        const drained = streamNormalizer.flush()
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
        for (let i = 0; i < drained.extractedCalls.length; i += 1) {
          const tc = drained.extractedCalls[i]!
          const idx = baseIdx + i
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

    const parsedOpt = decodeQwen4JsonRecordOption(dataPayload)
    if (Option.isNone(parsedOpt)) {
      return `${rawBlock}\n\n`
    }
    const parsed: Record<string, unknown> = parsedOpt.value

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
      const text = streamNormalizer.markNativeToolCalls()
      let flushPrefix = ""
      if (text.length > 0) {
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

    if (streamNormalizer.sawNativeToolCalls()) {
      return `${rawBlock}\n\n`
    }

    const hasContentString = typeof deltaRec["content"] === "string"
    const contentChunk = hasContentString ? (deltaRec["content"] as string) : ""
    const rawFinish = choiceRec["finish_reason"]
    const isFinishing = rawFinish !== null && rawFinish !== undefined

    if (
      !streamNormalizer.hasPendingContent() &&
      !streamNormalizer.isInXmlToolCall() &&
      streamNormalizer.emittedXmlToolCallsCount() === 0 &&
      (!hasContentString || !contentChunk.includes("<"))
    ) {
      if (hasContentString && contentChunk.length > 0) {
        streamNormalizer.observePassthrough(contentChunk)
      }
      return `${rawBlock}\n\n`
    }

    const baseIdx = streamNormalizer.emittedXmlToolCallsCount()
    const { safeText, extractedCalls } = streamNormalizer.push(contentChunk, isFinishing)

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
        streamNormalizer.emittedXmlToolCallsCount() > 0 &&
        (rawFinish === "stop" || rawFinish === "eos")
          ? "tool_calls"
          : (rawFinish ?? null)
      if (Object.keys(nextDelta).length === 0 && !isFinishing && !hasExtraTopLevel) {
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

    const safeTrimmedText = safeText.trim().length === 0 ? "" : safeText.replace(/\s+$/, "")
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

    for (let i = 0; i < extractedCalls.length; i += 1) {
      const tc = extractedCalls[i]!
      const idx = baseIdx + i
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
          ? isFinishing
            ? "tool_calls"
            : null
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
          if (!streamNormalizer.sawNativeToolCalls() && streamNormalizer.hasPendingContent()) {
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
