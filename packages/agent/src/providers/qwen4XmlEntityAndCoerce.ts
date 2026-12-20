// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14338)
/**
 * Quarantined non-`PsionicWire v2` Qwen4 XML entity decoding, JSON-Schema scalar coercion,
 * `<function=...>` / `<parameter=...>` tag parsing, and CommonMark fence / inline-code /
 * HTML-comment / `<example>` / orphan-`</think>` span scanners (`#14338`, `#14902`, `#14957`).
 *
 * Strictly bypassed when `X-Psionic-Wire: v2` is negotiated (`: oa-decoder` token-ID frames).
 */
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

const UnknownJsonSchema = Schema.fromJsonString(Schema.Unknown)
const JsonRecordSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const decodeUnknownJsonOption = Schema.decodeUnknownOption(UnknownJsonSchema)
export const decodeQwen4JsonRecordOption = Schema.decodeUnknownOption(JsonRecordSchema)

export type Qwen4ParamPrimitiveType =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "object"
  | "array"

export type Qwen4ToolParamSchemaMap = ReadonlyMap<
  string,
  ReadonlyMap<string, Qwen4ParamPrimitiveType>
>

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

export const TOOL_CALL_OPEN_TAG = "<tool_call>"
export const TOOL_CALL_CLOSE_TAG = "</tool_call>"
export const FUNCTION_CLOSE_TAG = "</function>"
export const PARAMETER_CLOSE_TAG = "</parameter>"
export const VALID_TOOL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.:-]*$/
export const BARE_FUNCTION_OPEN_AT_START_RE =
  /^<function\s*=\s*(?:"([^">\s]+)"|'([^'>\s]+)'|([^"'<>=\s]+))\s*>/
export const PARAMETER_OPEN_RE =
  /<parameter(?:\s*=\s*(?:"([^">\s]+)"|'([^'>\s]+)'|([^"'<>=\s]+))|\s+name\s*=\s*(?:"([^">\s]+)"|'([^'>\s]+)'))\s*>/g
export const EXAMPLE_OPEN_AT_START_RE = /^<examples?(?:\s[^>]*)?>/i
export const EXAMPLE_CLOSE_AT_START_RE = /^<\/examples?\s*>/i
export const THINK_OPEN_AT_START_RE = /^<{1,2}(?:think|thinking)\s*>/i
export const THINK_CLOSE_AT_START_RE = /^<\/(?:think|thinking)\s*>/i
export const TRAILING_ORPHAN_THINK_LINE_RE = /\r?\n[ ]{0,3}<\/(?:think|thinking)[ \t]*>[ \t\r\n]*$/i
export const STANDALONE_ORPHAN_THINK_RE = /^[ ]{0,3}<\/(?:think|thinking)[ \t]*>[ \t\r\n]*$/i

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
export function decodeQwen4XmlEntitiesImpl(value: string): string {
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

function normalizeSchemaType(rawType: unknown): Qwen4ParamPrimitiveType | undefined {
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
export function extractQwen4ToolParamTypesImpl(rawTools: unknown): Qwen4ToolParamSchemaMap {
  const outer = new Map<string, ReadonlyMap<string, Qwen4ParamPrimitiveType>>()
  if (!Array.isArray(rawTools)) return outer

  for (const item of rawTools) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    const fnObj =
      typeof rec["function"] === "object" &&
      rec["function"] !== null &&
      !Array.isArray(rec["function"])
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

export function coerceQwen4XmlParameterValueImpl(
  rawValue: string,
  expectedType?: Qwen4ParamPrimitiveType | undefined
): unknown {
  const unframed = decodeQwen4XmlEntitiesImpl(rawValue.replace(/^\r?\n/, "").replace(/\r?\n$/, ""))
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

export interface ParsedFunctionBodyResult {
  readonly args: Record<string, unknown>
  readonly valid: boolean
}

export function parseFunctionParametersBody(
  fnBody: string,
  paramSchema: ReadonlyMap<string, Qwen4ParamPrimitiveType> | undefined,
  requireCleanOuterWhitespace: boolean
): ParsedFunctionBodyResult {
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
    args[key] = coerceQwen4XmlParameterValueImpl(rawVal, paramSchema?.get(key))
    cursor = closeIdx + PARAMETER_CLOSE_TAG.length
  }

  return { args, valid: true }
}

/**
 * Finds the end of a `<function=NAME>...</function>` block starting at `startIdx`, advancing past
 * `<parameter=...>...</parameter>` values first so literal `</function>` substrings inside edited
 * file contents never prematurely terminate the outer function call.
 */
export function matchBareFunctionAt(
  source: string,
  startIdx: number,
  id: string,
  toolParamTypes?: Qwen4ToolParamSchemaMap | undefined
): { readonly call: ParsedQwen4XmlToolCall; readonly endIdx: number } | null {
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

export function parseToolCallWrapperInner(
  inner: string,
  baseIndex: number,
  toolParamTypes?: Qwen4ToolParamSchemaMap | undefined
): ReadonlyArray<ParsedQwen4XmlToolCall> | null {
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
      const openMatch = BARE_FUNCTION_OPEN_AT_START_RE.exec(
        inner.slice(pos, Math.min(inner.length, pos + 256))
      )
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
    const parsedOpt = decodeQwen4JsonRecordOption(trimmed)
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

export function findLineEnd(text: string, from: number): number {
  const nl = text.indexOf("\n", from)
  return nl === -1 ? text.length : nl
}

export function scanCommonMarkFenceSpanEnd(text: string, lineStart: number): number | null {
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

export function scanHtmlCommentEnd(text: string, start: number): number | null {
  if (!text.startsWith("<!--", start)) return null
  if (text.startsWith("<!-->", start)) return start + 5
  if (text.startsWith("<!--->", start)) return start + 6
  const closeIdx = text.indexOf("-->", start + 4)
  return closeIdx === -1 ? text.length : closeIdx + 3
}

export function scanExampleBlockEnd(text: string, start: number): number | null {
  const openMatch = EXAMPLE_OPEN_AT_START_RE.exec(
    text.slice(start, Math.min(text.length, start + 128))
  )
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

export function scanInlineCodeSpanEnd(text: string, start: number): number | null {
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

export interface ProtectedSpan {
  readonly start: number
  readonly end: number
}

export function computeProtectedDocumentationSpans(text: string): ReadonlyArray<ProtectedSpan> {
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

export function isIndexInsideSpans(idx: number, spans: ReadonlyArray<ProtectedSpan>): boolean {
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

export function hasUnclosedThinkBeforeIndex(
  text: string,
  limitIdx: number,
  protectedSpans: ReadonlyArray<ProtectedSpan>
): boolean {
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
export function stripTrailingOrphanQwen4ThinkCloseImpl(
  text: string,
  precomputedSpans?: ReadonlyArray<ProtectedSpan> | undefined
): string {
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

export function measureVisibleNonThinkLength(text: string): number {
  if (!text.includes("<")) return text.length
  return text.replace(/<{1,2}(?:think|thinking)>[\s\S]*?<\/(?:think|thinking)>/gi, "").length
}

export function findMatchingToolCallCloseIdx(source: string, afterOpenTagIdx: number): number {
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
