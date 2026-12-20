/**
 * Pre-`JSON.parse` Raw-Byte Duplicate-Key & Surrogate Wire Guard (`PLG-02`, `#14929`, `CPL-17`).
 *
 * Scans raw MCP JSON-RPC and hook JSON wire payloads (`Uint8Array` or `string`) via a
 * single-pass iterative state-machine lexer **before** `JSON.parse`:
 *   1. Validates strict RFC 3629 UTF-8 byte sequences (including rejecting CESU-8 surrogates)
 *      and unpaired UTF-16 surrogates (both literal and `\uXXXX`-escaped).
 *   2. Unescapes JSON string keys (`\uXXXX`, `\"`, `\\`, `\/`, `\b`, `\f`, `\n`, `\r`, `\t`)
 *      before lexical comparison at every object depth so `"path"` and `"\u0070ath"` (or `"role"`
 *      and `"\u0072ole"`) deterministically collide instead of desynchronizing V8 approval UIs
 *      from downstream Go/Python/Rust MCP servers.
 *   3. Enforces a hard nesting depth cap (`maxDepth`, default `64`) without using JS recursion.
 */
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

export const DEFAULT_MAX_MCP_JSON_DEPTH = 64 as const

export const DuplicateJsonKeyWireReason = Schema.Literals([
  "duplicate_key",
  "max_depth_exceeded",
  "invalid_utf8",
  "lone_surrogate",
  "malformed_json"
])
export type DuplicateJsonKeyWireReason = typeof DuplicateJsonKeyWireReason.Type

export class DuplicateJsonKeyWireError extends Schema.TaggedError<DuplicateJsonKeyWireError>()(
  "DuplicateJsonKeyWireError",
  {
    reason: DuplicateJsonKeyWireReason,
    duplicateKey: Schema.optionalKey(Schema.String),
    jsonPath: Schema.String,
    byteOffset: Schema.Number,
    depth: Schema.Number,
    message: Schema.String
  }
) {}

export interface McpWireGuardOptions {
  /** Maximum container (`{...}` / `[...]`) nesting depth permitted (default: `64`). */
  readonly maxDepth?: number | undefined
  /** Allow whitespace-only empty payloads without failing (default: `false`). */
  readonly allowEmpty?: boolean | undefined
}

export interface McpWireGuardScanReport {
  readonly ok: true
  readonly maxObservedDepth: number
  readonly objectCount: number
  readonly keyCount: number
  readonly decodedText: string
}

const strictUtf8Decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

function findFirstInvalidUtf8Offset(bytes: Uint8Array): number {
  let i = 0
  const len = bytes.byteLength
  while (i < len) {
    const b0 = bytes[i]!
    if (b0 <= 0x7f) {
      i += 1
      continue
    }
    // 2-byte sequence: C2..DF 80..BF
    if (b0 >= 0xc2 && b0 <= 0xdf) {
      if (i + 1 >= len) return i
      const b1 = bytes[i + 1]!
      if ((b1 & 0xc0) !== 0x80) return i
      i += 2
      continue
    }
    // 3-byte sequence: E0..EF
    if (b0 >= 0xe0 && b0 <= 0xef) {
      if (i + 2 >= len) return i
      const b1 = bytes[i + 1]!
      const b2 = bytes[i + 2]!
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) return i
      // Overlong E0: b1 must be >= A0
      if (b0 === 0xe0 && b1 < 0xa0) return i
      // CESU-8 UTF-16 surrogates U+D800..U+DFFF: ED A0..BF 80..BF
      if (b0 === 0xed && b1 >= 0xa0) return i
      i += 3
      continue
    }
    // 4-byte sequence: F0..F4
    if (b0 >= 0xf0 && b0 <= 0xf4) {
      if (i + 3 >= len) return i
      const b1 = bytes[i + 1]!
      const b2 = bytes[i + 2]!
      const b3 = bytes[i + 3]!
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) return i
      // Overlong F0: b1 must be >= 90
      if (b0 === 0xf0 && b1 < 0x90) return i
      // Above U+10FFFF: F4 b1 must be <= 8F
      if (b0 === 0xf4 && b1 > 0x8f) return i
      i += 4
      continue
    }
    return i
  }
  return -1
}

function findLoneSurrogateIndex(text: string): number {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0
      if (next < 0xdc00 || next > 0xdfff) return i
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return i
    }
  }
  return -1
}

/**
 * Strictly validates and decodes raw wire `Uint8Array` (or verifies `string` has zero lone
 * UTF-16 surrogates) prior to JSON lexical scanning.
 */
export function decodeStrictWireUtf8(raw: string | Uint8Array): string {
  if (typeof raw === "string") {
    const badIdx = findLoneSurrogateIndex(raw)
    if (badIdx !== -1) {
      throw new DuplicateJsonKeyWireError({
        reason: "lone_surrogate",
        jsonPath: "$",
        byteOffset: badIdx,
        depth: 0,
        message: `Unpaired UTF-16 surrogate in wire JSON string at index ${badIdx}.`
      })
    }
    return raw
  }

  // Reject UTF-8 BOM (EF BB BF) per RFC 8259 §8.1 ("Implementations MUST NOT add a byte order mark")
  if (raw.byteLength >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) {
    throw new DuplicateJsonKeyWireError({
      reason: "malformed_json",
      jsonPath: "$",
      byteOffset: 0,
      depth: 0,
      message: "UTF-8 BOM is forbidden on MCP JSON-RPC wire payloads (RFC 8259 §8.1)."
    })
  }

  const badByte = findFirstInvalidUtf8Offset(raw)
  if (badByte !== -1) {
    throw new DuplicateJsonKeyWireError({
      reason: "invalid_utf8",
      jsonPath: "$",
      byteOffset: badByte,
      depth: 0,
      message: `Invalid UTF-8 byte sequence at byte offset ${badByte}.`
    })
  }

  try {
    return strictUtf8Decoder.decode(raw)
  } catch {
    throw new DuplicateJsonKeyWireError({
      reason: "invalid_utf8",
      jsonPath: "$",
      byteOffset: 0,
      depth: 0,
      message: "Invalid UTF-8 byte sequence in MCP wire payload."
    })
  }
}

type ObjectFrameState =
  | "expect_key_or_end"
  | "expect_key"
  | "expect_colon"
  | "expect_value"
  | "expect_comma_or_end"

type ArrayFrameState = "expect_value_or_end" | "expect_value" | "expect_comma_or_end"

type LexerContainerFrame =
  | {
      readonly kind: "object"
      readonly keys: Set<string>
      readonly pathPrefix: string
      state: ObjectFrameState
      currentKey: string
    }
  | {
      readonly kind: "array"
      readonly pathPrefix: string
      state: ArrayFrameState
      index: number
    }

function isJsonWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d
}

function parseHexDigit(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30
  if (code >= 0x41 && code <= 0x46) return code - 0x41 + 10
  if (code >= 0x61 && code <= 0x66) return code - 0x61 + 10
  return -1
}

function parseFourHexDigits(text: string, startIdx: number): number {
  if (startIdx + 4 > text.length) return -1
  const d0 = parseHexDigit(text.charCodeAt(startIdx))
  const d1 = parseHexDigit(text.charCodeAt(startIdx + 1))
  const d2 = parseHexDigit(text.charCodeAt(startIdx + 2))
  const d3 = parseHexDigit(text.charCodeAt(startIdx + 3))
  if (d0 < 0 || d1 < 0 || d2 < 0 || d3 < 0) return -1
  return (d0 << 12) | (d1 << 8) | (d2 << 4) | d3
}

function formatChildJsonPath(parentPath: string, key: string): string {
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)) {
    return `${parentPath}.${key}`
  }
  return `${parentPath}[${JSON.stringify(key)}]`
}

/**
 * Single-pass iterative JSON wire scanner that validates grammar, UTF-8 / `\uXXXX` surrogates,
 * container nesting depth (`<= maxDepth`), and lexical key uniqueness at every object scope
 * **before** `JSON.parse` executes.
 */
export function scanMcpWireJson(
  raw: string | Uint8Array,
  options: McpWireGuardOptions = {}
): McpWireGuardScanReport {
  const maxDepth = Math.max(1, Math.floor(options.maxDepth ?? DEFAULT_MAX_MCP_JSON_DEPTH))
  const text = decodeStrictWireUtf8(raw)
  const len = text.length

  if (len > 0 && text.charCodeAt(0) === 0xfeff) {
    throw new DuplicateJsonKeyWireError({
      reason: "malformed_json",
      jsonPath: "$",
      byteOffset: 0,
      depth: 0,
      message: "Leading BOM (U+FEFF) is forbidden on MCP JSON wire payloads."
    })
  }

  let cursor = 0
  const skipWs = (): void => {
    while (cursor < len && isJsonWhitespace(text.charCodeAt(cursor))) {
      cursor += 1
    }
  }

  skipWs()
  if (cursor >= len) {
    if (options.allowEmpty === true) {
      return {
        ok: true,
        maxObservedDepth: 0,
        objectCount: 0,
        keyCount: 0,
        decodedText: text
      }
    }
    throw new DuplicateJsonKeyWireError({
      reason: "malformed_json",
      jsonPath: "$",
      byteOffset: 0,
      depth: 0,
      message: "Unexpected empty JSON wire payload."
    })
  }

  const stack: Array<LexerContainerFrame> = []
  let maxObservedDepth = 0
  let objectCount = 0
  let keyCount = 0
  let rootValueCompleted = false

  const currentPath = (): string => {
    if (stack.length === 0) return "$"
    const top = stack[stack.length - 1]!
    if (top.kind === "object") {
      return top.state === "expect_value"
        ? formatChildJsonPath(top.pathPrefix, top.currentKey)
        : top.pathPrefix
    }
    return `${top.pathPrefix}[${top.index}]`
  }

  const failMalformed = (message: string, offset = cursor): never => {
    throw new DuplicateJsonKeyWireError({
      reason: "malformed_json",
      jsonPath: currentPath(),
      byteOffset: offset,
      depth: stack.length,
      message
    })
  }

  const readUnescapedJsonString = (): string => {
    const startQuoteOffset = cursor
    if (text.charCodeAt(cursor) !== 0x22) {
      failMalformed("Expected '\"' to start JSON string.", startQuoteOffset)
    }
    cursor += 1
    let chunkStart = cursor
    let assembled = ""

    while (cursor < len) {
      const code = text.charCodeAt(cursor)
      if (code === 0x22) {
        const result =
          assembled.length === 0
            ? text.slice(chunkStart, cursor)
            : assembled + text.slice(chunkStart, cursor)
        cursor += 1
        return result
      }
      if (code < 0x20) {
        failMalformed(
          `Unescaped control character (0x${code.toString(16).padStart(2, "0")}) inside JSON string.`,
          cursor
        )
      }
      if (code === 0x5c) {
        if (cursor > chunkStart) {
          assembled += text.slice(chunkStart, cursor)
        }
        const escOffset = cursor
        cursor += 1
        if (cursor >= len) {
          failMalformed("Unterminated escape sequence at end of JSON string.", escOffset)
        }
        const esc = text.charCodeAt(cursor)
        switch (esc) {
          case 0x22:
            assembled += '"'
            cursor += 1
            break
          case 0x5c:
            assembled += "\\"
            cursor += 1
            break
          case 0x2f:
            assembled += "/"
            cursor += 1
            break
          case 0x62:
            assembled += "\b"
            cursor += 1
            break
          case 0x66:
            assembled += "\f"
            cursor += 1
            break
          case 0x6e:
            assembled += "\n"
            cursor += 1
            break
          case 0x72:
            assembled += "\r"
            cursor += 1
            break
          case 0x74:
            assembled += "\t"
            cursor += 1
            break
          case 0x75: {
            const unit = parseFourHexDigits(text, cursor + 1)
            if (unit < 0) {
              failMalformed("Invalid \\uXXXX hex escape in JSON string.", escOffset)
            }
            cursor += 5
            if (unit >= 0xd800 && unit <= 0xdbff) {
              // High surrogate MUST be followed immediately by `\uDC00`..`\uDFFF`
              if (
                cursor + 6 > len ||
                text.charCodeAt(cursor) !== 0x5c ||
                text.charCodeAt(cursor + 1) !== 0x75
              ) {
                throw new DuplicateJsonKeyWireError({
                  reason: "lone_surrogate",
                  jsonPath: currentPath(),
                  byteOffset: escOffset,
                  depth: stack.length,
                  message: `Unpaired high UTF-16 surrogate \\u${unit.toString(16).padStart(4, "0")} at offset ${escOffset}.`
                })
              }
              const low = parseFourHexDigits(text, cursor + 2)
              if (low < 0xdc00 || low > 0xdfff) {
                throw new DuplicateJsonKeyWireError({
                  reason: "lone_surrogate",
                  jsonPath: currentPath(),
                  byteOffset: escOffset,
                  depth: stack.length,
                  message: `High surrogate \\u${unit.toString(16).padStart(4, "0")} followed by invalid low surrogate at offset ${escOffset}.`
                })
              }
              cursor += 6
              assembled += String.fromCharCode(unit, low)
            } else if (unit >= 0xdc00 && unit <= 0xdfff) {
              throw new DuplicateJsonKeyWireError({
                reason: "lone_surrogate",
                jsonPath: currentPath(),
                byteOffset: escOffset,
                depth: stack.length,
                message: `Unpaired low UTF-16 surrogate \\u${unit.toString(16).padStart(4, "0")} at offset ${escOffset}.`
              })
            } else {
              assembled += String.fromCharCode(unit)
            }
            break
          }
          default:
            failMalformed(`Invalid JSON escape character '\\${String.fromCharCode(esc)}'.`, escOffset)
        }
        chunkStart = cursor
        continue
      }
      cursor += 1
    }

    return failMalformed("Unterminated JSON string literal.", startQuoteOffset)
  }

  const consumeNumber = (): void => {
    const start = cursor
    if (text.charCodeAt(cursor) === 0x2d) {
      cursor += 1
      if (cursor >= len) failMalformed("Malformed JSON number after '-'.", start)
    }
    const firstDigit = text.charCodeAt(cursor)
    if (firstDigit === 0x30) {
      cursor += 1
      if (cursor < len) {
        const afterZero = text.charCodeAt(cursor)
        if (afterZero >= 0x30 && afterZero <= 0x39) {
          failMalformed("Leading zeros are forbidden in JSON numbers.", start)
        }
      }
    } else if (firstDigit >= 0x31 && firstDigit <= 0x39) {
      cursor += 1
      while (cursor < len) {
        const c = text.charCodeAt(cursor)
        if (c < 0x30 || c > 0x39) break
        cursor += 1
      }
    } else {
      failMalformed("Expected digit in JSON number.", start)
    }

    if (cursor < len && text.charCodeAt(cursor) === 0x2e) {
      cursor += 1
      let fracDigits = 0
      while (cursor < len) {
        const c = text.charCodeAt(cursor)
        if (c < 0x30 || c > 0x39) break
        fracDigits += 1
        cursor += 1
      }
      if (fracDigits === 0) {
        failMalformed("Expected fraction digits after '.' in JSON number.", start)
      }
    }

    if (cursor < len) {
      const expCh = text.charCodeAt(cursor)
      if (expCh === 0x65 || expCh === 0x45) {
        cursor += 1
        if (cursor < len) {
          const sign = text.charCodeAt(cursor)
          if (sign === 0x2b || sign === 0x2d) cursor += 1
        }
        let expDigits = 0
        while (cursor < len) {
          const c = text.charCodeAt(cursor)
          if (c < 0x30 || c > 0x39) break
          expDigits += 1
          cursor += 1
        }
        if (expDigits === 0) {
          failMalformed("Expected exponent digits in JSON number.", start)
        }
      }
    }
  }

  const consumeExactKeyword = (kw: string): void => {
    const start = cursor
    if (!text.startsWith(kw, cursor)) {
      failMalformed(`Invalid JSON token starting at offset ${start}.`, start)
    }
    cursor += kw.length
  }

  const completeValue = (): void => {
    if (stack.length === 0) {
      rootValueCompleted = true
      return
    }
    const parent = stack[stack.length - 1]!
    if (parent.kind === "object") {
      parent.state = "expect_comma_or_end"
    } else {
      parent.state = "expect_comma_or_end"
    }
  }

  const beginValue = (): void => {
    if (cursor >= len) {
      failMalformed("Unexpected end of JSON input while expecting value.")
    }
    const code = text.charCodeAt(cursor)
    if (code === 0x7b) {
      // '{'
      const nextDepth = stack.length + 1
      if (nextDepth > maxDepth) {
        throw new DuplicateJsonKeyWireError({
          reason: "max_depth_exceeded",
          jsonPath: currentPath(),
          byteOffset: cursor,
          depth: nextDepth,
          message: `JSON nesting depth ${nextDepth} exceeds maximum permitted depth ${maxDepth}.`
        })
      }
      if (nextDepth > maxObservedDepth) maxObservedDepth = nextDepth
      objectCount += 1
      const objPath = currentPath()
      cursor += 1
      stack.push({
        kind: "object",
        keys: new Set<string>(),
        pathPrefix: objPath,
        state: "expect_key_or_end",
        currentKey: ""
      })
      return
    }
    if (code === 0x5b) {
      // '['
      const nextDepth = stack.length + 1
      if (nextDepth > maxDepth) {
        throw new DuplicateJsonKeyWireError({
          reason: "max_depth_exceeded",
          jsonPath: currentPath(),
          byteOffset: cursor,
          depth: nextDepth,
          message: `JSON nesting depth ${nextDepth} exceeds maximum permitted depth ${maxDepth}.`
        })
      }
      if (nextDepth > maxObservedDepth) maxObservedDepth = nextDepth
      const arrPath = currentPath()
      cursor += 1
      stack.push({
        kind: "array",
        pathPrefix: arrPath,
        state: "expect_value_or_end",
        index: 0
      })
      return
    }
    if (code === 0x22) {
      readUnescapedJsonString()
      completeValue()
      return
    }
    if (code === 0x2d || (code >= 0x30 && code <= 0x39)) {
      consumeNumber()
      completeValue()
      return
    }
    if (code === 0x74) {
      consumeExactKeyword("true")
      completeValue()
      return
    }
    if (code === 0x66) {
      consumeExactKeyword("false")
      completeValue()
      return
    }
    if (code === 0x6e) {
      consumeExactKeyword("null")
      completeValue()
      return
    }
    failMalformed(`Unexpected character '${String.fromCharCode(code)}' at offset ${cursor}.`)
  }

  // Kick off root JSON value
  beginValue()

  while (!rootValueCompleted) {
    skipWs()
    if (stack.length === 0) {
      break
    }
    const top = stack[stack.length - 1]!
    if (cursor >= len) {
      failMalformed(`Unexpected end of JSON input inside ${top.kind} at ${top.pathPrefix}.`)
    }

    if (top.kind === "object") {
      if (top.state === "expect_key_or_end") {
        if (text.charCodeAt(cursor) === 0x7d) {
          cursor += 1
          stack.pop()
          completeValue()
          continue
        }
        top.state = "expect_key"
      }

      if (top.state === "expect_key") {
        const keyOffset = cursor
        if (text.charCodeAt(cursor) !== 0x22) {
          failMalformed("Expected double-quoted property name in JSON object.", keyOffset)
        }
        const unescapedKey = readUnescapedJsonString()
        if (top.keys.has(unescapedKey)) {
          throw new DuplicateJsonKeyWireError({
            reason: "duplicate_key",
            duplicateKey: unescapedKey,
            jsonPath: top.pathPrefix,
            byteOffset: keyOffset,
            depth: stack.length,
            message: `Duplicate JSON object key ${JSON.stringify(unescapedKey)} rejected at ${top.pathPrefix} (byteOffset=${keyOffset}).`
          })
        }
        top.keys.add(unescapedKey)
        keyCount += 1
        top.currentKey = unescapedKey
        top.state = "expect_colon"
        continue
      }

      if (top.state === "expect_colon") {
        if (text.charCodeAt(cursor) !== 0x3a) {
          failMalformed(`Expected ':' after object key ${JSON.stringify(top.currentKey)}.`)
        }
        cursor += 1
        top.state = "expect_value"
        continue
      }

      if (top.state === "expect_value") {
        beginValue()
        continue
      }

      // top.state === "expect_comma_or_end"
      const sep = text.charCodeAt(cursor)
      if (sep === 0x2c) {
        cursor += 1
        top.state = "expect_key"
        continue
      }
      if (sep === 0x7d) {
        cursor += 1
        stack.pop()
        completeValue()
        continue
      }
      failMalformed("Expected ',' or '}' in JSON object.")
    } else {
      // top.kind === "array"
      if (top.state === "expect_value_or_end") {
        if (text.charCodeAt(cursor) === 0x5d) {
          cursor += 1
          stack.pop()
          completeValue()
          continue
        }
        top.state = "expect_value"
      }

      if (top.state === "expect_value") {
        beginValue()
        continue
      }

      // top.state === "expect_comma_or_end"
      const sep = text.charCodeAt(cursor)
      if (sep === 0x2c) {
        cursor += 1
        top.index += 1
        top.state = "expect_value"
        continue
      }
      if (sep === 0x5d) {
        cursor += 1
        stack.pop()
        completeValue()
        continue
      }
      failMalformed("Expected ',' or ']' in JSON array.")
    }
  }

  skipWs()
  if (cursor < len) {
    failMalformed(`Unexpected trailing characters at offset ${cursor} after JSON root value.`)
  }

  return {
    ok: true,
    maxObservedDepth,
    objectCount,
    keyCount,
    decodedText: text
  }
}

/**
 * Validates raw JSON wire bytes/text prior to `JSON.parse`, returning the verified UTF-8 string
 * or throwing `DuplicateJsonKeyWireError`.
 */
export function assertMcpWireJsonSafe(
  raw: string | Uint8Array,
  options?: McpWireGuardOptions
): string {
  return scanMcpWireJson(raw, options).decodedText
}

/**
 * Guarded replacement for `JSON.parse` on untrusted MCP JSON-RPC requests/responses and hook
 * outputs: scans raw UTF-8 bytes first, rejecting duplicate keys (`"path"` vs `"\u0070ath"`),
 * unpaired surrogates, invalid UTF-8, or nesting depth `> 64` BEFORE invoking `JSON.parse`.
 */
export function parseGuardedMcpJson<T = unknown>(
  raw: string | Uint8Array,
  options?: McpWireGuardOptions
): T {
  const verifiedText = assertMcpWireJsonSafe(raw, options)
  return JSON.parse(verifiedText) as T
}

/**
 * Scans NDJSON or Server-Sent Events (`data: {...}`) MCP Streamable HTTP wire payloads frame by
 * frame, rejecting any JSON frame containing duplicate object keys, lone surrogates, or excessive depth.
 */
export function scanMcpWireStreamPayload(
  raw: string | Uint8Array,
  options?: McpWireGuardOptions
): ReadonlyArray<McpWireGuardScanReport> {
  const text = decodeStrictWireUtf8(raw)
  const trimmed = text.trim()
  if (trimmed.length === 0) {
    if (options?.allowEmpty !== false) return []
    return [scanMcpWireJson(text, options)]
  }

  // Single JSON document fast path when not SSE
  if (
    !trimmed.startsWith("event:") &&
    !trimmed.startsWith("data:") &&
    !trimmed.startsWith("id:") &&
    !trimmed.startsWith("retry:") &&
    !trimmed.startsWith(":")
  ) {
    try {
      return [scanMcpWireJson(trimmed, options)]
    } catch (err) {
      if (
        err instanceof DuplicateJsonKeyWireError &&
        (err.reason === "duplicate_key" ||
          err.reason === "max_depth_exceeded" ||
          err.reason === "lone_surrogate")
      ) {
        throw err
      }
      // Fall through to NDJSON / SSE line-by-line scan
    }
  }

  // WHATWG HTML SSE §9.2.6 permits CRLF (`\r\n`), LF (`\n`), and bare CR (`\r`) line endings
  const lines = text.split(/\r\n|\r|\n/)
  const reports: Array<McpWireGuardScanReport> = []
  let sseDataLines: Array<string> = []

  const flushSseEvent = (): void => {
    if (sseDataLines.length === 0) return
    const snapshot = sseDataLines
    sseDataLines = []
    const payload = snapshot.join("\n").trim()
    if (payload.length === 0 || payload === "[DONE]") return
    try {
      reports.push(scanMcpWireJson(payload, options))
    } catch (err) {
      if (
        snapshot.length > 1 &&
        err instanceof DuplicateJsonKeyWireError &&
        err.reason === "malformed_json"
      ) {
        for (const dataLine of snapshot) {
          const clean = dataLine.trim()
          if (clean.length === 0 || clean === "[DONE]") continue
          reports.push(scanMcpWireJson(clean, options))
        }
        return
      }
      throw err
    }
  }

  let sawSseSyntax = false
  for (const rawLine of lines) {
    if (rawLine.startsWith("data:")) {
      sawSseSyntax = true
      sseDataLines.push(rawLine.slice(5).trimStart())
      continue
    }
    if (
      rawLine.startsWith("event:") ||
      rawLine.startsWith("id:") ||
      rawLine.startsWith("retry:") ||
      rawLine.startsWith(":")
    ) {
      sawSseSyntax = true
      continue
    }
    if (rawLine.trim().length === 0) {
      if (sawSseSyntax) {
        flushSseEvent()
      }
      continue
    }
    if (sawSseSyntax) {
      flushSseEvent()
    }
    reports.push(scanMcpWireJson(rawLine.trim(), options))
  }
  flushSseEvent()

  return reports
}

export const assertMcpWireJsonSafeEffect = (
  raw: string | Uint8Array,
  options?: McpWireGuardOptions
): Effect.Effect<string, DuplicateJsonKeyWireError> =>
  Effect.try({
    try: () => assertMcpWireJsonSafe(raw, options),
    catch: (err) =>
      err instanceof DuplicateJsonKeyWireError
        ? err
        : new DuplicateJsonKeyWireError({
            reason: "malformed_json",
            jsonPath: "$",
            byteOffset: 0,
            depth: 0,
            message: err instanceof Error ? err.message : String(err)
          })
  })

export const parseGuardedMcpJsonEffect = <T = unknown>(
  raw: string | Uint8Array,
  options?: McpWireGuardOptions
): Effect.Effect<T, DuplicateJsonKeyWireError> =>
  Effect.try({
    try: () => parseGuardedMcpJson<T>(raw, options),
    catch: (err) =>
      err instanceof DuplicateJsonKeyWireError
        ? err
        : new DuplicateJsonKeyWireError({
            reason: "malformed_json",
            jsonPath: "$",
            byteOffset: 0,
            depth: 0,
            message: err instanceof Error ? err.message : String(err)
          })
  })
