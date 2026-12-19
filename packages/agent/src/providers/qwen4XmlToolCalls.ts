// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14338)
/**
 * Compatibility-fallback Qwen4 `<tool_call>` XML / JSON response & SSE stream normalizer (`#14338`, `#14914`).
 *
 * Retained strictly as a compatibility fallback when `X-Psionic-Wire: v2` is absent on the
 * upstream HTTP response (`isPsionicWireV2Response(res) === false`, e.g. third-party non-Psionic
 * OpenAI-compatible servers or legacy `v1` sidecar binaries). When `X-Psionic-Wire: v2` is active,
 * `PsionicEngine` and `psionic-code` bypass this module completely (`0` regex/XML string scans)
 * and consume token-ID-authenticated `: oa-decoder <json>` frames directly.
 */

import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"

const UnknownJsonSchema = Schema.fromJsonString(Schema.Unknown)
const JsonRecordSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const decodeUnknownJsonOption = Schema.decodeUnknownOption(UnknownJsonSchema)
const decodeJsonRecordOption = Schema.decodeUnknownOption(JsonRecordSchema)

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
const FUNCTION_CLOSE_TAG = "</function>"
const PARAMETER_CLOSE_TAG = "</parameter>"
const VALID_TOOL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.:-]*$/
const BARE_FUNCTION_OPEN_AT_START_RE = /^<function\s*=\s*(?:"([^">\s]+)"|'([^'>\s]+)'|([^"'<>=\s]+))\s*>/
const PARAMETER_OPEN_RE =
  /<parameter(?:\s*=\s*(?:"([^">\s]+)"|'([^'>\s]+)'|([^"'<>=\s]+))|\s+name\s*=\s*(?:"([^">\s]+)"|'([^'>\s]+)'))\s*>/g
const EXAMPLE_OPEN_AT_START_RE = /^<examples?(?:\s[^>]*)?>/i
const EXAMPLE_CLOSE_AT_START_RE = /^<\/examples?\s*>/i
const THINK_OPEN_AT_START_RE = /^<{1,2}(?:think|thinking)\s*>/i
const THINK_CLOSE_AT_START_RE = /^<\/(?:think|thinking)\s*>/i
const TRAILING_ORPHAN_THINK_LINE_RE = /\r?\n[ ]{0,3}<\/(?:think|thinking)[ \t]*>[ \t\r\n]*$/i
const STANDALONE_ORPHAN_THINK_RE = /^[ ]{0,3}<\/(?:think|thinking)[ \t]*>[ \t\r\n]*$/i

/**
 * Maximum fraction of visible non-`<think>` message characters that may consist of surrounding
 * prose before XML tool-call recovery is vetoed (`qwen-code` `xml-tool-call-fallback.ts:1037–1049`).
 */
export const QWEN4_XML_PROSE_DOMINANCE_MAX_RATIO = 0.8

const XML_ENTITY_RE = /&(?:lt|gt|quot|apos|amp|#39|#x27|#34|#x22|#60|#x3c|#62|#x3e|#38|#x26);/gi

/**
 * Single-pass XML entity decoder for `<parameter=...>` values (`#14902`, `qwen-code/02`).
 * Decodes `&lt;`, `&gt;`, `&quot;`, `&apos;` (`&#39;`), and `&amp;` in one pass after
 * `<parameter>` tag boundaries are extracted so `&amp;lt;` becomes `&lt;` (never double-decoded).
 */
export const decodeQwen4XmlEntities = (value: string): string => {
  if (!value.includes("&")) return value
  return value.replace(XML_ENTITY_RE, (entity) => {
    switch (entity.toLowerCase()) {
      case "&lt;":
      case "&#60;":
      case "&#x3c;":
        return "<"
      case "&gt;":
      case "&#62;":
      case "&#x3e;":
        return ">"
      case "&quot;":
      case "&#34;":
      case "&#x22;":
        return '"'
      case "&apos;":
      case "&#39;":
      case "&#x27;":
        return "'"
      case "&amp;":
      case "&#38;":
      case "&#x26;":
        return "&"
      default:
        return entity
    }
  })
}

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
  // and before `</parameter>`. Strip at most one framing newline on each side before XML entity
  // decoding so multiline indentation and XML-escaped `<`/`&`/`"`/`'` survive byte-accurately.
  const unframed = decodeQwen4XmlEntities(rawValue.replace(/^\r?\n/, "").replace(/\r?\n$/, ""))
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
    const parsed = decodeUnknownJsonOption(trimmed)
    return Option.isSome(parsed) ? parsed.value : unframed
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
    const parsed = decodeUnknownJsonOption(trimmed)
    return Option.isSome(parsed) ? parsed.value : unframed
  }
  return unframed
}

interface ParsedFunctionBodyResult {
  readonly args: Record<string, unknown>
  readonly valid: boolean
}

const parseFunctionParametersBody = (
  fnBody: string,
  paramSchema: ReadonlyMap<string, Qwen4ParamPrimitiveType> | undefined,
  requireCleanOuterWhitespace: boolean
): ParsedFunctionBodyResult => {
  const args: Record<string, unknown> = {}
  const seenKeys = new Set<string>()
  let cursor = 0
  PARAMETER_OPEN_RE.lastIndex = 0

  while (cursor < fnBody.length) {
    PARAMETER_OPEN_RE.lastIndex = cursor
    const openMatch = PARAMETER_OPEN_RE.exec(fnBody)
    if (openMatch === null) {
      if (requireCleanOuterWhitespace && fnBody.slice(cursor).trim().length > 0) {
        return { args, valid: false }
      }
      break
    }
    if (requireCleanOuterWhitespace && fnBody.slice(cursor, openMatch.index).trim().length > 0) {
      return { args, valid: false }
    }
    const rawKey =
      openMatch[1] ?? openMatch[2] ?? openMatch[3] ?? openMatch[4] ?? openMatch[5] ?? ""
    const key = rawKey.trim()
    const valStart = openMatch.index + openMatch[0].length
    const closeIdx = fnBody.indexOf(PARAMETER_CLOSE_TAG, valStart)
    if (closeIdx === -1) {
      return { args, valid: false }
    }
    if (key.length === 0 || seenKeys.has(key)) {
      return { args, valid: false }
    }
    seenKeys.add(key)
    const rawVal = fnBody.slice(valStart, closeIdx)
    args[key] = coerceQwen4XmlParameterValue(rawVal, paramSchema?.get(key))
    cursor = closeIdx + PARAMETER_CLOSE_TAG.length
  }

  return { args, valid: true }
}

/**
 * Finds the end of a `<function=NAME>...</function>` block starting at `startIdx`, advancing past
 * `<parameter=...>...</parameter>` values first so literal `</function>` substrings inside edited
 * file contents never prematurely terminate the outer function call.
 */
const matchBareFunctionAt = (
  source: string,
  startIdx: number,
  id: string,
  toolParamTypes?: Qwen4ToolParamSchemaMap | undefined
): { readonly call: ParsedQwen4XmlToolCall; readonly endIdx: number } | null => {
  if (source[startIdx] !== "<") return null
  const headSlice = source.slice(startIdx, Math.min(source.length, startIdx + 256))
  const openMatch = BARE_FUNCTION_OPEN_AT_START_RE.exec(headSlice)
  if (!openMatch) return null
  const fnName = (openMatch[1] ?? openMatch[2] ?? openMatch[3] ?? "").trim()
  if (!VALID_TOOL_NAME_RE.test(fnName)) return null

  const bodyStart = startIdx + openMatch[0].length
  let scanPos = bodyStart
  while (scanPos < source.length) {
    const nextCloseFn = source.indexOf(FUNCTION_CLOSE_TAG, scanPos)
    if (nextCloseFn === -1) return null
    PARAMETER_OPEN_RE.lastIndex = scanPos
    const nextParamOpen = PARAMETER_OPEN_RE.exec(source)
    if (nextParamOpen !== null && nextParamOpen.index < nextCloseFn) {
      const afterParamOpen = nextParamOpen.index + nextParamOpen[0].length
      const paramClose = source.indexOf(PARAMETER_CLOSE_TAG, afterParamOpen)
      if (paramClose === -1) return null
      scanPos = paramClose + PARAMETER_CLOSE_TAG.length
      continue
    }
    const fnBody = source.slice(bodyStart, nextCloseFn)
    const parsedBody = parseFunctionParametersBody(fnBody, toolParamTypes?.get(fnName), true)
    if (!parsedBody.valid) return null
    return {
      call: {
        id,
        name: fnName,
        argumentsJson: JSON.stringify(parsedBody.args)
      },
      endIdx: nextCloseFn + FUNCTION_CLOSE_TAG.length
    }
  }

  if (source.startsWith(FUNCTION_CLOSE_TAG, bodyStart)) {
    return {
      call: { id, name: fnName, argumentsJson: "{}" },
      endIdx: bodyStart + FUNCTION_CLOSE_TAG.length
    }
  }
  return null
}

const parseToolCallWrapperInner = (
  inner: string,
  baseIndex: number,
  toolParamTypes?: Qwen4ToolParamSchemaMap | undefined
): ReadonlyArray<ParsedQwen4XmlToolCall> | null => {
  const calls: Array<ParsedQwen4XmlToolCall> = []
  let pos = 0
  while (pos < inner.length) {
    while (pos < inner.length && /\s/.test(inner[pos]!)) pos += 1
    if (pos >= inner.length) break
    const matched = matchBareFunctionAt(
      inner,
      pos,
      `call_qwen4_${baseIndex + calls.length + 1}`,
      toolParamTypes
    )
    if (matched !== null) {
      calls.push(matched.call)
      pos = matched.endIdx
      continue
    }
    if (calls.length === 0) {
      const openMatch = BARE_FUNCTION_OPEN_AT_START_RE.exec(inner.slice(pos, Math.min(inner.length, pos + 256)))
      if (openMatch) {
        const fnName = (openMatch[1] ?? openMatch[2] ?? openMatch[3] ?? "").trim()
        if (VALID_TOOL_NAME_RE.test(fnName)) {
          const fnBody = inner.slice(pos + openMatch[0].length)
          const parsedBody = parseFunctionParametersBody(fnBody, toolParamTypes?.get(fnName), true)
          if (parsedBody.valid) {
            return [
              {
                id: `call_qwen4_${baseIndex + 1}`,
                name: fnName,
                argumentsJson: JSON.stringify(parsedBody.args)
              }
            ]
          }
        }
      }
    }
    calls.length = 0
    break
  }
  if (calls.length > 0) return calls

  const trimmed = inner.trim()
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    const parsedOpt = decodeJsonRecordOption(trimmed)
    if (Option.isSome(parsedOpt)) {
      const rec = parsedOpt.value
      const fnName = typeof rec["name"] === "string" ? rec["name"].trim() : ""
      if (VALID_TOOL_NAME_RE.test(fnName)) {
        const rawArgs = rec["arguments"] ?? rec["parameters"] ?? {}
        const argumentsJson =
          typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs ?? {})
        return [
          {
            id: `call_qwen4_${baseIndex + 1}`,
            name: fnName,
            argumentsJson
          }
        ]
      }
    }
  }

  return null
}

const findLineEnd = (text: string, from: number): number => {
  const nl = text.indexOf("\n", from)
  return nl === -1 ? text.length : nl
}

const scanCommonMarkFenceSpanEnd = (text: string, lineStart: number): number | null => {
  let p = lineStart
  let indent = 0
  while (p < text.length && text[p] === " " && indent < 4) {
    p += 1
    indent += 1
  }
  if (indent >= 4 || p >= text.length) return null
  const fenceChar = text[p]!
  if (fenceChar !== "`" && fenceChar !== "~") return null
  let fenceLen = 0
  while (p + fenceLen < text.length && text[p + fenceLen] === fenceChar) {
    fenceLen += 1
  }
  if (fenceLen < 3) return null
  const openLineEnd = findLineEnd(text, p + fenceLen)
  const infoStr = text.slice(p + fenceLen, openLineEnd)
  if (fenceChar === "`" && infoStr.includes("`")) {
    return null
  }

  let curLineStart = openLineEnd < text.length ? openLineEnd + 1 : text.length
  while (curLineStart < text.length) {
    const curLineEnd = findLineEnd(text, curLineStart)
    let cp = curLineStart
    let cIndent = 0
    while (cp < curLineEnd && text[cp] === " " && cIndent < 4) {
      cp += 1
      cIndent += 1
    }
    if (cIndent < 4 && cp < curLineEnd && text[cp] === fenceChar) {
      let closeLen = 0
      while (cp + closeLen < curLineEnd && text[cp + closeLen] === fenceChar) {
        closeLen += 1
      }
      if (closeLen >= fenceLen) {
        const rest = text.slice(cp + closeLen, curLineEnd)
        if (/^[ \t]*\r?$/.test(rest)) {
          return curLineEnd < text.length ? curLineEnd + 1 : curLineEnd
        }
      }
    }
    curLineStart = curLineEnd < text.length ? curLineEnd + 1 : text.length
  }
  return text.length
}

const scanHtmlCommentEnd = (text: string, start: number): number | null => {
  if (!text.startsWith("<!--", start)) return null
  if (text.startsWith("<!-->", start)) return start + 5
  if (text.startsWith("<!--->", start)) return start + 6
  const closeIdx = text.indexOf("-->", start + 4)
  return closeIdx === -1 ? text.length : closeIdx + 3
}

const scanExampleBlockEnd = (text: string, start: number): number | null => {
  const openMatch = EXAMPLE_OPEN_AT_START_RE.exec(text.slice(start, Math.min(text.length, start + 128)))
  if (!openMatch) return null
  let depth = 1
  let pos = start + openMatch[0].length
  while (pos < text.length && depth > 0) {
    const nextLt = text.indexOf("<", pos)
    if (nextLt === -1) return text.length
    const slice = text.slice(nextLt, Math.min(text.length, nextLt + 128))
    const closeM = EXAMPLE_CLOSE_AT_START_RE.exec(slice)
    if (closeM) {
      depth -= 1
      pos = nextLt + closeM[0].length
      if (depth === 0) return pos
      continue
    }
    const nestedM = EXAMPLE_OPEN_AT_START_RE.exec(slice)
    if (nestedM) {
      depth += 1
      pos = nextLt + nestedM[0].length
      continue
    }
    pos = nextLt + 1
  }
  return text.length
}

const scanInlineCodeSpanEnd = (text: string, start: number): number | null => {
  if (text[start] !== "`") return null
  let tickLen = 0
  while (start + tickLen < text.length && text[start + tickLen] === "`") {
    tickLen += 1
  }
  let pos = start + tickLen
  while (pos < text.length) {
    if (text[pos] === "\n" || text[pos] === "\r") {
      const blankMatch = /^\r?\n[ \t]*\r?\n/.exec(text.slice(pos, Math.min(text.length, pos + 64)))
      if (blankMatch) return null
      pos += 1
      continue
    }
    if (text[pos] === "`") {
      let run = 0
      while (pos + run < text.length && text[pos + run] === "`") {
        run += 1
      }
      if (run === tickLen) {
        return pos + run
      }
      pos += run
      continue
    }
    pos += 1
  }
  return null
}

interface ProtectedSpan {
  readonly start: number
  readonly end: number
}

const computeProtectedDocumentationSpans = (text: string): ReadonlyArray<ProtectedSpan> => {
  const spans: Array<ProtectedSpan> = []
  let i = 0
  while (i < text.length) {
    if (i === 0 || text[i - 1] === "\n") {
      const fenceEnd = scanCommonMarkFenceSpanEnd(text, i)
      if (fenceEnd !== null) {
        spans.push({ start: i, end: fenceEnd })
        i = fenceEnd
        continue
      }
    }
    const ch = text[i]!
    if (ch === "`") {
      const inlineEnd = scanInlineCodeSpanEnd(text, i)
      if (inlineEnd !== null) {
        spans.push({ start: i, end: inlineEnd })
        i = inlineEnd
        continue
      }
      let skipTicks = 1
      while (i + skipTicks < text.length && text[i + skipTicks] === "`") skipTicks += 1
      i += skipTicks
      continue
    }
    if (ch === "<") {
      const commentEnd = scanHtmlCommentEnd(text, i)
      if (commentEnd !== null) {
        spans.push({ start: i, end: commentEnd })
        i = commentEnd
        continue
      }
      const exampleEnd = scanExampleBlockEnd(text, i)
      if (exampleEnd !== null) {
        spans.push({ start: i, end: exampleEnd })
        i = exampleEnd
        continue
      }
    }
    i += 1
  }
  return spans
}

const isIndexInsideSpans = (idx: number, spans: ReadonlyArray<ProtectedSpan>): boolean => {
  let lo = 0
  let hi = spans.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const span = spans[mid]!
    if (idx < span.start) {
      hi = mid - 1
    } else if (idx >= span.end) {
      lo = mid + 1
    } else {
      return true
    }
  }
  return false
}

const hasUnclosedThinkBeforeIndex = (
  text: string,
  limitIdx: number,
  protectedSpans: ReadonlyArray<ProtectedSpan>
): boolean => {
  let thinkOpen = false
  let pos = 0
  while (pos < limitIdx) {
    const lt = text.indexOf("<", pos)
    if (lt === -1 || lt >= limitIdx) break
    if (isIndexInsideSpans(lt, protectedSpans)) {
      pos = lt + 1
      continue
    }
    const windowSlice = text.slice(lt, Math.min(limitIdx, lt + 24))
    const openM = THINK_OPEN_AT_START_RE.exec(windowSlice)
    if (openM) {
      thinkOpen = true
      pos = lt + openM[0].length
      continue
    }
    const closeM = THINK_CLOSE_AT_START_RE.exec(windowSlice)
    if (closeM) {
      thinkOpen = false
      pos = lt + closeM[0].length
      continue
    }
    pos = lt + 1
  }
  return thinkOpen
}

/**
 * Strips a trailing orphan `\n</think>` / `\n</thinking>` closing tag (or standalone `</think>`)
 * emitted outside code fences/comments/`<example>` blocks when Qwen chat templates open `<think>`
 * in the prompt prefix (`#14902`, `qwen-code` `trailing-thinking-tag-filter.ts`).
 */
export const stripTrailingOrphanQwen4ThinkClose = (
  text: string,
  precomputedSpans?: ReadonlyArray<ProtectedSpan> | undefined
): string => {
  if (!text.includes("</")) return text
  const trailingMatch = TRAILING_ORPHAN_THINK_LINE_RE.exec(text)
  if (trailingMatch) {
    const spans = precomputedSpans ?? computeProtectedDocumentationSpans(text)
    const tagLtIdx = text.indexOf("<", trailingMatch.index)
    if (
      tagLtIdx !== -1 &&
      !isIndexInsideSpans(tagLtIdx, spans) &&
      !hasUnclosedThinkBeforeIndex(text, tagLtIdx, spans)
    ) {
      return text.slice(0, trailingMatch.index)
    }
    return text
  }
  if (STANDALONE_ORPHAN_THINK_RE.test(text)) {
    const spans = precomputedSpans ?? computeProtectedDocumentationSpans(text)
    const tagLtIdx = text.indexOf("<")
    if (tagLtIdx !== -1 && !isIndexInsideSpans(tagLtIdx, spans)) {
      return ""
    }
  }
  return text
}

const measureVisibleNonThinkLength = (text: string): number => {
  if (!text.includes("<")) return text.length
  return text.replace(/<{1,2}(?:think|thinking)>[\s\S]*?<\/(?:think|thinking)>/gi, "").length
}

const findMatchingToolCallCloseIdx = (
  source: string,
  afterOpenTagIdx: number
): number => {
  let scanPos = afterOpenTagIdx
  while (scanPos < source.length) {
    const nextCloseTool = source.indexOf(TOOL_CALL_CLOSE_TAG, scanPos)
    if (nextCloseTool === -1) return -1
    PARAMETER_OPEN_RE.lastIndex = scanPos
    const nextParamOpen = PARAMETER_OPEN_RE.exec(source)
    if (nextParamOpen !== null && nextParamOpen.index < nextCloseTool) {
      const paramClose = source.indexOf(
        PARAMETER_CLOSE_TAG,
        nextParamOpen.index + nextParamOpen[0].length
      )
      if (paramClose !== -1 && paramClose + PARAMETER_CLOSE_TAG.length > nextCloseTool) {
        scanPos = paramClose + PARAMETER_CLOSE_TAG.length
        continue
      }
    }
    return nextCloseTool
  }
  return -1
}

/**
 * Parses Qwen4 `<tool_call>...</tool_call>` and bare `<function=NAME>...</function>` blocks in
 * `rawContent` while:
 * - Ignoring documentation markup inside Markdown code fences (`` ``` `` / `~~~`), inline code spans,
 *   HTML comments (`<!-- ... -->`), and `<example>...</example>` blocks.
 * - Decoding XML entities (`&lt;`, `&gt;`, `&quot;`, `&apos;`/`&#39;`, `&amp;`) inside parameter values.
 * - Vetoing extraction when surrounding visible prose exceeds `80%` of visible message length.
 * - Stripping trailing orphan `\n</think>` tags outside code fences.
 */
export const parsePsionicQwen4XmlToolCalls = (
  rawContent: string,
  toolParamTypes?: Qwen4ToolParamSchemaMap | undefined,
  startIndex = 0
): ParseQwen4XmlToolCallsResult => {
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
    const strippedOrphan = stripTrailingOrphanQwen4ThinkClose(rawContent)
    if (strippedOrphan !== rawContent) {
      return {
        toolCalls: [],
        cleanedContent: strippedOrphan,
        mutated: true
      }
    }
    return { toolCalls: [], cleanedContent: rawContent, mutated: false }
  }

  const strippedKept = stripTrailingOrphanQwen4ThinkClose(keptParts)
  const visibleProseChars = measureVisibleNonThinkLength(strippedKept)
  const totalVisibleChars = visibleProseChars + claimedToolChars
  if (
    totalVisibleChars > 0 &&
    visibleProseChars / totalVisibleChars > QWEN4_XML_PROSE_DOMINANCE_MAX_RATIO
  ) {
    const strippedFull = stripTrailingOrphanQwen4ThinkClose(rawContent)
    return {
      toolCalls: [],
      cleanedContent: strippedFull,
      mutated: strippedFull !== rawContent
    }
  }

  const cleanedContent =
    strippedKept.trim().length === 0 ? "" : strippedKept.replace(/\s+$/, "")
  return {
    toolCalls,
    cleanedContent,
    mutated: true
  }
}

/**
 * Normalizes a non-streaming OpenAI Chat Completion JSON payload if `choices[i].message.content`
 * contains raw Qwen4 `<tool_call>` or bare `<function=...>` XML blocks (or trailing orphan `</think>`)
 * and `message.tool_calls` is absent/empty.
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
    const content = msgRec["content"]
    if (typeof content !== "string") {
      return choice
    }
    if (Array.isArray(msgRec["tool_calls"]) && msgRec["tool_calls"].length > 0) {
      const cleanedExisting = stripTrailingOrphanQwen4ThinkClose(content)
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
    const parsed = parsePsionicQwen4XmlToolCalls(content, toolParamTypes, callOffset)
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

const STREAM_HOLDBACK_PREFIX_PATTERNS: ReadonlyArray<string> = [
  "<tool_call>",
  "<function=",
  "<parameter=",
  "<!--",
  "<example>",
  "<examples>",
  "<think>",
  "<<think>",
  "<thinking>",
  "<<thinking>",
  "</think>",
  "</thinking>"
]

const findStreamingHoldbackSuffixLength = (
  text: string,
  allowLineStartOrphanThink: boolean
): number => {
  let holdLen = 0

  const completeTrailingThink = TRAILING_ORPHAN_THINK_LINE_RE.exec(text)
  if (completeTrailingThink) {
    holdLen = Math.max(holdLen, text.length - completeTrailingThink.index)
  } else if (allowLineStartOrphanThink && STANDALONE_ORPHAN_THINK_RE.test(text)) {
    holdLen = Math.max(holdLen, text.length)
  } else {
    const partialNewlineThink = /\r?\n[ ]{0,3}(?:<(?:\/(?:t(?:h(?:i(?:n(?:k(?:i(?:n(?:g)?)?)?)?[ \t]*)?)?)?)?)?)?$/i.exec(
      text
    )
    if (partialNewlineThink && partialNewlineThink[0].includes("<")) {
      holdLen = Math.max(holdLen, partialNewlineThink[0].length)
    } else if (
      allowLineStartOrphanThink &&
      /^[ ]{0,3}<(?:\/(?:t(?:h(?:i(?:n(?:k(?:i(?:n(?:g)?)?)?)?[ \t]*)?)?)?)?)?$/i.test(text)
    ) {
      holdLen = Math.max(holdLen, text.length)
    }
  }

  const lastLt = text.lastIndexOf("<")
  if (lastLt !== -1 && text.length - lastLt <= 256) {
    const tailFromLt = text.slice(lastLt)
    if (!tailFromLt.includes(">") && !tailFromLt.includes("\n")) {
      if (
        /^<function(?:\s*=\s*(?:"[^"]*|'[^']*|[A-Za-z0-9_.:-]*)?)?$/i.test(tailFromLt) ||
        /^<parameter(?:\s*=\s*(?:"[^"]*|'[^']*|[A-Za-z0-9_.:-]*)?|\s+n(?:a(?:m(?:e(?:\s*=\s*(?:"[^"]*|'[^']*)?)?)?)?)?)?$/i.test(
          tailFromLt
        ) ||
        /^<examples?(?:\s+[^>]*)?$/i.test(tailFromLt)
      ) {
        holdLen = Math.max(holdLen, text.length - lastLt)
      }
    }
  }

  const lower = text.toLowerCase()
  for (const tag of STREAM_HOLDBACK_PREFIX_PATTERNS) {
    const maxCheck = Math.min(lower.length, tag.length - 1)
    for (let len = maxCheck; len > holdLen; len--) {
      if (lower.endsWith(tag.slice(0, len))) {
        holdLen = len
        break
      }
    }
  }

  return holdLen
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

export interface Qwen4XmlToolCallStreamDrainResult {
  readonly safeText: string
  readonly extractedCalls: ReadonlyArray<ParsedQwen4XmlToolCall>
}

export interface Qwen4XmlToolCallStreamNormalizer {
  readonly sawNativeToolCalls: () => boolean
  readonly emittedXmlToolCallsCount: () => number
  readonly hasPendingContent: () => boolean
  readonly isInXmlToolCall: () => boolean
  readonly observePassthrough: (text: string) => void
  readonly markNativeToolCalls: () => string
  readonly push: (
    contentDelta: string,
    forceFlushAll?: boolean
  ) => Qwen4XmlToolCallStreamDrainResult
  readonly flush: () => Qwen4XmlToolCallStreamDrainResult
}

/**
 * Stateful streaming normalizer that buffers partial `<tool_call>` / `<function=...>` / `<parameter=...>`
 * and trailing `\n</think>` prefixes across arbitrary SSE chunk boundaries, respects Markdown code
 * fences / inline code spans / HTML comments / `<example>` blocks and the `>80%` prose-dominance
 * guard, and extracts structured tool calls with JSON-Schema-aware parameter coercion (`#14338`, `#14780`, `#14902`).
 */
export const createQwen4XmlToolCallStreamNormalizer = (
  toolParamTypes?: Qwen4ToolParamSchemaMap | undefined
): Qwen4XmlToolCallStreamNormalizer => {
  let pendingContent = ""
  let activeXmlMode: "none" | "tool_call" | "bare_function" = "none"
  let nativeToolCallsSeen = false
  let emittedCount = 0

  let activeFence: { readonly char: "`" | "~"; readonly len: number } | null = null
  let inHtmlComment = false
  let exampleDepth = 0
  let inThinkBlock = false
  let openInlineTicks = 0
  let curLineBuffer = ""
  let emittedVisibleProseChars = 0

  const isInsideProtectedContext = (): boolean =>
    activeFence !== null || inHtmlComment || exampleDepth > 0 || inThinkBlock

  const finalizeCompletedLineForFence = (lineWithoutLf: string): void => {
    const clean = lineWithoutLf.endsWith("\r") ? lineWithoutLf.slice(0, -1) : lineWithoutLf
    let p = 0
    let indent = 0
    while (p < clean.length && clean[p] === " " && indent < 4) {
      p += 1
      indent += 1
    }
    if (indent >= 4 || p >= clean.length) return
    const ch = clean[p]!
    if (ch !== "`" && ch !== "~") return
    let run = 0
    while (p + run < clean.length && clean[p + run] === ch) run += 1
    if (run < 3) return
    const rest = clean.slice(p + run)
    if (activeFence === null) {
      if (ch === "`" && rest.includes("`")) return
      activeFence = { char: ch, len: run }
      openInlineTicks = 0
    } else if (activeFence.char === ch && run >= activeFence.len && /^[ \t]*$/.test(rest)) {
      activeFence = null
      openInlineTicks = 0
    }
  }

  const recordEmittedSafeText = (chunk: string): void => {
    if (chunk.length === 0) return
    let i = 0
    while (i < chunk.length) {
      const ch = chunk[i]!
      if (ch === "\n") {
        if (!inHtmlComment && exampleDepth === 0 && !inThinkBlock) {
          const prevWasEmpty = curLineBuffer.trim().length === 0
          finalizeCompletedLineForFence(curLineBuffer)
          if (prevWasEmpty && activeFence === null) {
            openInlineTicks = 0
          }
        }
        curLineBuffer = ""
        if (!inThinkBlock) emittedVisibleProseChars += 1
        i += 1
        continue
      }

      if (activeFence !== null) {
        curLineBuffer += ch
        emittedVisibleProseChars += 1
        i += 1
        continue
      }

      if (inHtmlComment) {
        if (chunk.startsWith("-->", i)) {
          inHtmlComment = false
          curLineBuffer += "-->"
          emittedVisibleProseChars += 3
          i += 3
          continue
        }
        curLineBuffer += ch
        emittedVisibleProseChars += 1
        i += 1
        continue
      }

      if (ch === "`" && exampleDepth === 0 && !inThinkBlock) {
        let run = 0
        while (i + run < chunk.length && chunk[i + run] === "`") run += 1
        const linePrefixBeforeTicks = curLineBuffer
        curLineBuffer += "`".repeat(run)
        const restOfLineInChunk = chunk.slice(i + run, findLineEnd(chunk, i + run))
        const looksLikeLineStartFence =
          run >= 3 && /^[ ]{0,3}$/.test(linePrefixBeforeTicks) && !restOfLineInChunk.includes("`")
        if (!looksLikeLineStartFence) {
          if (openInlineTicks === 0) {
            openInlineTicks = run
          } else if (openInlineTicks === run) {
            openInlineTicks = 0
          }
        }
        emittedVisibleProseChars += run
        i += run
        continue
      }

      if (ch === "<" && openInlineTicks === 0) {
        const rest = chunk.slice(i, Math.min(chunk.length, i + 128))
        if (!inThinkBlock && exampleDepth === 0) {
          if (rest.startsWith("<!-->")) {
            curLineBuffer += "<!-->"
            emittedVisibleProseChars += 5
            i += 5
            continue
          }
          if (rest.startsWith("<!--->")) {
            curLineBuffer += "<!--->"
            emittedVisibleProseChars += 6
            i += 6
            continue
          }
          if (rest.startsWith("<!--")) {
            inHtmlComment = true
            curLineBuffer += "<!--"
            emittedVisibleProseChars += 4
            i += 4
            continue
          }
        }
        if (!inThinkBlock) {
          const exClose = EXAMPLE_CLOSE_AT_START_RE.exec(rest)
          if (exClose && exampleDepth > 0) {
            exampleDepth -= 1
            curLineBuffer += exClose[0]
            emittedVisibleProseChars += exClose[0].length
            i += exClose[0].length
            continue
          }
          const exOpen = EXAMPLE_OPEN_AT_START_RE.exec(rest)
          if (exOpen) {
            exampleDepth += 1
            curLineBuffer += exOpen[0]
            emittedVisibleProseChars += exOpen[0].length
            i += exOpen[0].length
            continue
          }
        }
        if (exampleDepth === 0) {
          const thOpen = THINK_OPEN_AT_START_RE.exec(rest)
          if (thOpen) {
            inThinkBlock = true
            curLineBuffer += thOpen[0]
            i += thOpen[0].length
            continue
          }
          const thClose = THINK_CLOSE_AT_START_RE.exec(rest)
          if (thClose) {
            inThinkBlock = false
            curLineBuffer += thClose[0]
            i += thClose[0].length
            continue
          }
        }
      }

      curLineBuffer += ch
      if (!inThinkBlock) {
        emittedVisibleProseChars += 1
      }
      i += 1
    }
  }

  const isAtLineStartForOrphanThink = (): boolean =>
    !isInsideProtectedContext() && openInlineTicks === 0 && /^[ ]{0,3}$/.test(curLineBuffer)

  const lineOpenFencePreview = (): boolean => {
    const trimmedIndent = curLineBuffer.replace(/^[ ]{0,3}/, "")
    return /^(?:`{3,}[^`]*|~{3,}.*)$/.test(trimmedIndent)
  }

  const shouldVetoForProseDominance = (
    localPrefixProseChars: number,
    claimedBlockChars: number
  ): boolean => {
    const totalProse = emittedVisibleProseChars + localPrefixProseChars
    const totalVisible = totalProse + claimedBlockChars
    return totalVisible > 0 && totalProse / totalVisible > QWEN4_XML_PROSE_DOMINANCE_MAX_RATIO
  }

  const drainPendingContent = (forceFlushAll: boolean): Qwen4XmlToolCallStreamDrainResult => {
    let safeText = ""
    const extractedCalls: Array<ParsedQwen4XmlToolCall> = []

    const appendSafe = (piece: string): void => {
      if (piece.length === 0) return
      recordEmittedSafeText(piece)
      safeText += piece
    }

    while (pendingContent.length > 0) {
      if (openInlineTicks > 0 && activeXmlMode === "none") {
        const blankMatch = /\r?\n[ \t]*\r?\n/.exec(pendingContent)
        const searchEnd = blankMatch ? blankMatch.index : pendingContent.length
        let pos = 0
        let closedAt = -1
        while (pos < searchEnd) {
          if (pendingContent[pos] === "`") {
            let run = 0
            while (pos + run < pendingContent.length && pendingContent[pos + run] === "`") run += 1
            if (run === openInlineTicks) {
              closedAt = pos + run
              break
            }
            pos += run
            continue
          }
          pos += 1
        }
        if (closedAt !== -1) {
          appendSafe(pendingContent.slice(0, closedAt))
          pendingContent = pendingContent.slice(closedAt)
          continue
        }
        if (blankMatch || forceFlushAll) {
          openInlineTicks = 0
          continue
        }
        if (!pendingContent.includes("<")) {
          appendSafe(pendingContent)
          pendingContent = ""
        }
        break
      }

      if (activeXmlMode === "none") {
        let scanIdx = 0
        let foundToolStart = -1
        let foundMode: "tool_call" | "bare_function" = "tool_call"
        let incompleteBareHeaderAt = -1

        while (scanIdx < pendingContent.length) {
          const atStartOfLine =
            (scanIdx === 0 && curLineBuffer.length === 0) ||
            (scanIdx > 0 && pendingContent[scanIdx - 1] === "\n")

          if (!isInsideProtectedContext() && !lineOpenFencePreview() && atStartOfLine) {
            const fenceEnd = scanCommonMarkFenceSpanEnd(pendingContent, scanIdx)
            if (fenceEnd !== null) {
              if (fenceEnd === pendingContent.length && !forceFlushAll) {
                break
              }
              scanIdx = fenceEnd
              continue
            }
          }

          if (isInsideProtectedContext() || lineOpenFencePreview()) {
            const nlIdx = pendingContent.indexOf("\n", scanIdx)
            const gtIdx = pendingContent.indexOf(">", scanIdx)
            const stopCandidates = [nlIdx, gtIdx].filter((v) => v !== -1)
            const stepEnd =
              stopCandidates.length > 0 ? Math.min(...stopCandidates) + 1 : pendingContent.length
            if (scanIdx > 0) {
              appendSafe(pendingContent.slice(0, stepEnd))
            } else {
              appendSafe(pendingContent.slice(0, stepEnd))
            }
            pendingContent = pendingContent.slice(stepEnd)
            scanIdx = 0
            continue
          }

          const ch = pendingContent[scanIdx]!
          if (ch === "`") {
            const inlineEnd = scanInlineCodeSpanEnd(pendingContent, scanIdx)
            if (inlineEnd !== null) {
              scanIdx = inlineEnd
              continue
            }
            if (!forceFlushAll && !/\r?\n[ \t]*\r?\n/.test(pendingContent.slice(scanIdx))) {
              if (pendingContent.indexOf("<", scanIdx) !== -1) {
                if (scanIdx > 0) {
                  appendSafe(pendingContent.slice(0, scanIdx))
                  pendingContent = pendingContent.slice(scanIdx)
                }
                scanIdx = pendingContent.length
                break
              }
            }
            let tickRun = 1
            while (
              scanIdx + tickRun < pendingContent.length &&
              pendingContent[scanIdx + tickRun] === "`"
            ) {
              tickRun += 1
            }
            scanIdx += tickRun
            continue
          }

          if (ch === "<") {
            const commentEnd = scanHtmlCommentEnd(pendingContent, scanIdx)
            if (commentEnd !== null) {
              if (commentEnd === pendingContent.length && !forceFlushAll) break
              scanIdx = commentEnd
              continue
            }
            const exampleEnd = scanExampleBlockEnd(pendingContent, scanIdx)
            if (exampleEnd !== null) {
              if (exampleEnd === pendingContent.length && !forceFlushAll) break
              scanIdx = exampleEnd
              continue
            }
            const thinkOpen = THINK_OPEN_AT_START_RE.exec(
              pendingContent.slice(scanIdx, Math.min(pendingContent.length, scanIdx + 24))
            )
            if (thinkOpen) {
              const closeRe = /<\/(?:think|thinking)\s*>/gi
              closeRe.lastIndex = scanIdx + thinkOpen[0].length
              const closeM = closeRe.exec(pendingContent)
              if (closeM) {
                scanIdx = closeM.index + closeM[0].length
                continue
              }
              if (!forceFlushAll) break
              scanIdx = pendingContent.length
              continue
            }

            if (pendingContent.startsWith(TOOL_CALL_OPEN_TAG, scanIdx)) {
              foundToolStart = scanIdx
              foundMode = "tool_call"
              break
            }
            if (pendingContent.startsWith("<function", scanIdx)) {
              const slice = pendingContent.slice(
                scanIdx,
                Math.min(pendingContent.length, scanIdx + 256)
              )
              const bareOpen = BARE_FUNCTION_OPEN_AT_START_RE.exec(slice)
              if (bareOpen) {
                const candidateName = (bareOpen[1] ?? bareOpen[2] ?? bareOpen[3] ?? "").trim()
                if (VALID_TOOL_NAME_RE.test(candidateName)) {
                  foundToolStart = scanIdx
                  foundMode = "bare_function"
                  break
                }
              } else if (
                !forceFlushAll &&
                !slice.includes(">") &&
                !slice.includes("\n") &&
                /^<function(?:\s*=\s*(?:"[^"]*|'[^']*|[A-Za-z0-9_.:-]*)?)?$/i.test(slice)
              ) {
                incompleteBareHeaderAt = scanIdx
                break
              }
            }
          }

          scanIdx += 1
        }

        if (foundToolStart !== -1) {
          if (foundToolStart > 0) {
            appendSafe(pendingContent.slice(0, foundToolStart))
            pendingContent = pendingContent.slice(foundToolStart)
          }
          activeXmlMode = foundMode
          continue
        }

        if (incompleteBareHeaderAt !== -1) {
          if (incompleteBareHeaderAt > 0) {
            appendSafe(pendingContent.slice(0, incompleteBareHeaderAt))
            pendingContent = pendingContent.slice(incompleteBareHeaderAt)
          }
          break
        }

        if (forceFlushAll) {
          let finalOut = pendingContent
          pendingContent = ""
          if (!isInsideProtectedContext() && !lineOpenFencePreview()) {
            const allowStandalone = isAtLineStartForOrphanThink()
            if (TRAILING_ORPHAN_THINK_LINE_RE.test(finalOut)) {
              finalOut = stripTrailingOrphanQwen4ThinkClose(finalOut)
            } else if (allowStandalone && STANDALONE_ORPHAN_THINK_RE.test(finalOut)) {
              finalOut = ""
            }
          }
          appendSafe(finalOut)
          break
        }

        if (isInsideProtectedContext() || lineOpenFencePreview()) {
          appendSafe(pendingContent)
          pendingContent = ""
          break
        }

        const holdLen = findStreamingHoldbackSuffixLength(
          pendingContent,
          isAtLineStartForOrphanThink()
        )
        if (holdLen > 0) {
          const emitLen = pendingContent.length - holdLen
          if (emitLen > 0) {
            appendSafe(pendingContent.slice(0, emitLen))
            pendingContent = pendingContent.slice(emitLen)
          }
        } else {
          appendSafe(pendingContent)
          pendingContent = ""
        }
        break
      }

      if (activeXmlMode === "tool_call") {
        const closeIdx = findMatchingToolCallCloseIdx(pendingContent, TOOL_CALL_OPEN_TAG.length)
        if (closeIdx !== -1) {
          const blockEnd = closeIdx + TOOL_CALL_CLOSE_TAG.length
          const block = pendingContent.slice(0, blockEnd)
          pendingContent = pendingContent.slice(blockEnd)
          activeXmlMode = "none"

          if (shouldVetoForProseDominance(0, block.length)) {
            appendSafe(block)
            continue
          }
          const inner = block.slice(TOOL_CALL_OPEN_TAG.length, closeIdx)
          const parsedCalls = parseToolCallWrapperInner(
            inner,
            emittedCount + extractedCalls.length,
            toolParamTypes
          )
          if (parsedCalls !== null && parsedCalls.length > 0) {
            extractedCalls.push(...parsedCalls)
          } else {
            appendSafe(block)
          }
          continue
        }

        if (forceFlushAll) {
          const block = pendingContent
          pendingContent = ""
          activeXmlMode = "none"
          if (!shouldVetoForProseDominance(0, block.length)) {
            const parsed = parsePsionicQwen4XmlToolCalls(
              block,
              toolParamTypes,
              emittedCount + extractedCalls.length
            )
            if (parsed.toolCalls.length > 0) {
              extractedCalls.push(...parsed.toolCalls)
              if (parsed.cleanedContent.length > 0) {
                appendSafe(parsed.cleanedContent)
              }
              continue
            }
          }
          appendSafe(stripTrailingOrphanQwen4ThinkClose(block))
        }
        break
      }

      const bareOpen = BARE_FUNCTION_OPEN_AT_START_RE.exec(
        pendingContent.slice(0, Math.min(pendingContent.length, 256))
      )
      if (!bareOpen) {
        activeXmlMode = "none"
        continue
      }
      const matchedBare = matchBareFunctionAt(
        pendingContent,
        0,
        `call_qwen4_${emittedCount + extractedCalls.length + 1}`,
        toolParamTypes
      )
      if (matchedBare !== null) {
        const block = pendingContent.slice(0, matchedBare.endIdx)
        pendingContent = pendingContent.slice(matchedBare.endIdx)
        activeXmlMode = "none"
        if (shouldVetoForProseDominance(0, block.length)) {
          appendSafe(block)
        } else {
          extractedCalls.push(matchedBare.call)
        }
        continue
      }
      let scanAfterOpen = bareOpen[0].length
      let definiteFailureEnd = -1
      while (scanAfterOpen < pendingContent.length) {
        const nextCloseFn = pendingContent.indexOf(FUNCTION_CLOSE_TAG, scanAfterOpen)
        if (nextCloseFn === -1) break
        PARAMETER_OPEN_RE.lastIndex = scanAfterOpen
        const nextParam = PARAMETER_OPEN_RE.exec(pendingContent)
        if (nextParam !== null && nextParam.index < nextCloseFn) {
          const pClose = pendingContent.indexOf(
            PARAMETER_CLOSE_TAG,
            nextParam.index + nextParam[0].length
          )
          if (pClose === -1) break
          scanAfterOpen = pClose + PARAMETER_CLOSE_TAG.length
          continue
        }
        definiteFailureEnd = nextCloseFn + FUNCTION_CLOSE_TAG.length
        break
      }
      if (definiteFailureEnd !== -1) {
        const invalidBlock = pendingContent.slice(0, definiteFailureEnd)
        pendingContent = pendingContent.slice(definiteFailureEnd)
        activeXmlMode = "none"
        appendSafe(invalidBlock)
        continue
      }
      if (forceFlushAll) {
        const rest = pendingContent
        pendingContent = ""
        activeXmlMode = "none"
        appendSafe(stripTrailingOrphanQwen4ThinkClose(rest))
      }
      break
    }

    emittedCount += extractedCalls.length
    return { safeText, extractedCalls }
  }

  return {
    sawNativeToolCalls: () => nativeToolCallsSeen,
    emittedXmlToolCallsCount: () => emittedCount,
    hasPendingContent: () => pendingContent.length > 0,
    isInXmlToolCall: () => activeXmlMode !== "none",
    observePassthrough: (text: string) => {
      if (!nativeToolCallsSeen && text.length > 0) {
        recordEmittedSafeText(text)
      }
    },
    markNativeToolCalls: () => {
      nativeToolCallsSeen = true
      if (pendingContent.length === 0) return ""
      const text = pendingContent
      pendingContent = ""
      activeXmlMode = "none"
      return text
    },
    push: (contentDelta: string, forceFlushAll = false) => {
      if (nativeToolCallsSeen) {
        return { safeText: contentDelta, extractedCalls: [] }
      }
      if (
        !forceFlushAll &&
        pendingContent.length === 0 &&
        activeXmlMode === "none" &&
        openInlineTicks === 0 &&
        !contentDelta.includes("<")
      ) {
        recordEmittedSafeText(contentDelta)
        return { safeText: contentDelta, extractedCalls: [] }
      }
      if (contentDelta.length > 0) {
        pendingContent += contentDelta
      }
      return drainPendingContent(forceFlushAll)
    },
    flush: () => {
      if (nativeToolCallsSeen || pendingContent.length === 0) {
        return { safeText: "", extractedCalls: [] }
      }
      return drainPendingContent(true)
    }
  }
}

const OA_STATUS_COMMENT_PREFIX = ": oa-status "

export const isPsionicQwen4WireV2Response = (response: Pick<Response, "headers">): boolean =>
  response.headers.get("x-psionic-wire")?.trim().toLowerCase() === "v2"

export const parsePsionicQwen4SseStatusLine = (line: string): PsionicQwen4SseStatus | null => {
  if (!line.startsWith(OA_STATUS_COMMENT_PREFIX)) return null
  const jsonPart = line.slice(OA_STATUS_COMMENT_PREFIX.length).trim()
  if (!jsonPart.startsWith("{")) return null
  const parsedOpt = decodeJsonRecordOption(jsonPart)
  if (Option.isNone(parsedOpt)) return null
  const rec = parsedOpt.value
  const phase = typeof rec["phase"] === "string" ? rec["phase"].trim() : ""
  if (phase.length === 0) return null
  const detail =
    typeof rec["detail"] === "string" && rec["detail"].trim().length > 0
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
            const parsedOpt = decodeJsonRecordOption(jsonBuf)
            if (Option.isSome(parsedOpt)) {
              const normalized = normalizePsionicQwen4ChatCompletionPayload(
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

  const streamNormalizer = createQwen4XmlToolCallStreamNormalizer(toolParamTypes)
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

    const parsedOpt = decodeJsonRecordOption(dataPayload)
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

    // Fast path: no buffered XML content, no `<` in delta.content, and no prior XML tool calls to rewrite finish_reason.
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
