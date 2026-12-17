/*
 * Streaming partial JSON parser & control-character/escape repair.
 *
 * Adapted from partial-json by the Promplate Dev Team (MIT License, Copyright (c) 2023 Promplate Dev Team)
 * and `anomalyco/opencode` (`packages/ai/src/protocols/utils/partial-json.ts` &
 * `packages/ai/src/protocols/utils/partial-json-options.ts`, MIT License, Copyright (c) 2025 opencode).
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

/** Allow partial strings like `"hello \u12` to be parsed as `"hello `. */
export const STR = 0b000000001

/** Allow partial numbers like `123.` or `1e` to be parsed as `123` / `1`. */
export const NUM = 0b000000010

/** Allow partial arrays like `[1, 2,` to be parsed as `[1, 2]`. */
export const ARR = 0b000000100

/** Allow partial objects like `{"a": 1, "b":` to be parsed as `{"a": 1}`. */
export const OBJ = 0b000001000

/** Allow `nu` to be parsed as `null`. */
export const NULL = 0b000010000

/** Allow `tr` to be parsed as `true`, and `fa` to be parsed as `false`. */
export const BOOL = 0b000100000

/** Allow `Na` to be parsed as `NaN`. */
export const NAN = 0b001000000

/** Allow `Inf` to be parsed as `Infinity`. */
export const INFINITY = 0b010000000

/** Allow `-Inf` to be parsed as `-Infinity`. */
export const _INFINITY = 0b100000000

export const INF = INFINITY | _INFINITY
export const SPECIAL = NULL | BOOL | INF | NAN
export const ATOM = STR | NUM | SPECIAL
export const COLLECTION = ARR | OBJ
export const ALL = ATOM | COLLECTION

/**
 * Bitmask flags controlling which incomplete JSON value kinds are tolerated.
 */
export const Allow = {
  STR,
  NUM,
  ARR,
  OBJ,
  NULL,
  BOOL,
  NAN,
  INFINITY,
  _INFINITY,
  INF,
  SPECIAL,
  ATOM,
  COLLECTION,
  ALL
} as const

export class PartialJSON extends Error {
  override readonly name = "PartialJSON"
}

export class MalformedJSON extends Error {
  override readonly name = "MalformedJSON"
}

const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))
const decodeJsonString = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.String))

/**
 * Repairs unescaped ASCII control characters (`<= 0x1f` -> `\uXXXX`) and invalid
 * backslash escapes inside JSON string literals while preserving incomplete trailing
 * escape prefixes so streaming chunk boundaries never hallucinate extra backslashes.
 */
export const repairJSON = (input: string): string => {
  let repaired = ""
  let quoted = false

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index]!
    if (!quoted) {
      repaired += character
      if (character === '"') quoted = true
      continue
    }

    if (character === '"') {
      repaired += character
      quoted = false
      continue
    }

    if (character === "\\") {
      const next = input[index + 1]
      if (next === undefined) {
        // Trailing backslash at chunk boundary: leave single `\` so partial string
        // parser strips the unfinished escape cleanly until the next chunk arrives.
        repaired += "\\"
        continue
      }
      if (next === "u" && /^[0-9a-fA-F]{4}$/.test(input.slice(index + 2, index + 6))) {
        repaired += input.slice(index, index + 6)
        index += 5
        continue
      }
      if ('"\\/bfnrtu'.includes(next)) {
        repaired += `\\${next}`
        index += 1
        continue
      }
      repaired += "\\\\"
      continue
    }

    const code = character.charCodeAt(0)
    repaired += code <= 0x1f ? `\\u${code.toString(16).padStart(4, "0")}` : character
  }

  return repaired
}

/**
 * Parse complete or incomplete JSON, restricted by the supplied partial-value bitmask.
 */
export function parseJSON(jsonString: string, allowPartial: number = Allow.ALL): unknown {
  const trimmedCheck = jsonString.trim()
  if (!trimmedCheck) throw new Error(`${jsonString} is empty`)
  const input = jsonString.trimStart()
  try {
    return decodeJson(trimmedCheck)
  } catch {
    // Fall through to repair / partial parser
  }

  const repaired = repairJSON(input)
  if (repaired !== input) {
    try {
      return decodeJson(repaired.trimEnd())
    } catch {
      // Fall through to partial parser
    }
  }

  try {
    return parsePartialInternal(input, allowPartial)
  } catch (error) {
    if (repaired !== input) return parsePartialInternal(repaired, allowPartial)
    throw error
  }
}

const parsePartialInternal = (jsonString: string, allow: number): unknown => {
  const length = jsonString.length
  let index = 0

  const markPartialJSON = (message: string): never => {
    throw new PartialJSON(`${message} at position ${index}`)
  }

  const throwMalformedError = (message: string): never => {
    throw new MalformedJSON(`${message} at position ${index}`)
  }

  const skipBlank = (): void => {
    while (index < length && " \n\r\t".includes(jsonString[index]!)) index += 1
  }

  const parseAny = (): unknown => {
    skipBlank()
    if (index >= length) return markPartialJSON("Unexpected end of input")
    const ch = jsonString[index]
    if (ch === '"') return parseStr()
    if (ch === "{") return parseObj()
    if (ch === "[") return parseArr()
    if (
      jsonString.slice(index, index + 4) === "null" ||
      (Boolean(Allow.NULL & allow) &&
        length - index < 4 &&
        "null".startsWith(jsonString.slice(index)))
    ) {
      index += 4
      return null
    }
    if (
      jsonString.slice(index, index + 4) === "true" ||
      (Boolean(Allow.BOOL & allow) &&
        length - index < 4 &&
        "true".startsWith(jsonString.slice(index)))
    ) {
      index += 4
      return true
    }
    if (
      jsonString.slice(index, index + 5) === "false" ||
      (Boolean(Allow.BOOL & allow) &&
        length - index < 5 &&
        "false".startsWith(jsonString.slice(index)))
    ) {
      index += 5
      return false
    }
    if (
      jsonString.slice(index, index + 8) === "Infinity" ||
      (Boolean(Allow.INFINITY & allow) &&
        length - index < 8 &&
        "Infinity".startsWith(jsonString.slice(index)))
    ) {
      index += 8
      return Infinity
    }
    if (
      jsonString.slice(index, index + 9) === "-Infinity" ||
      (Boolean(Allow._INFINITY & allow) &&
        1 < length - index &&
        length - index < 9 &&
        "-Infinity".startsWith(jsonString.slice(index)))
    ) {
      index += 9
      return -Infinity
    }
    if (
      jsonString.slice(index, index + 3) === "NaN" ||
      (Boolean(Allow.NAN & allow) &&
        length - index < 3 &&
        "NaN".startsWith(jsonString.slice(index)))
    ) {
      index += 3
      return NaN
    }
    return parseNum()
  }

  const parseStr = (): string => {
    const start = index
    let escape = false
    index += 1
    while (
      index < length &&
      (jsonString[index] !== '"' || (escape && jsonString[index - 1] === "\\"))
    ) {
      escape = jsonString[index] === "\\" ? !escape : false
      index += 1
    }
    if (jsonString.charAt(index) === '"') {
      try {
        return decodeJsonString(jsonString.slice(start, ++index - Number(escape)))
      } catch (error) {
        return throwMalformedError(String(error))
      }
    }
    if (Allow.STR & allow) {
      try {
        return decodeJsonString(`${jsonString.slice(start, index - Number(escape))}"`)
      } catch {
        const lastSlash = jsonString.lastIndexOf("\\")
        if (lastSlash > start) {
          try {
            return decodeJsonString(`${jsonString.slice(start, lastSlash)}"`)
          } catch (err) {
            return throwMalformedError(String(err))
          }
        }
        return throwMalformedError("Malformed partial string escape")
      }
    }
    return markPartialJSON("Unterminated string literal")
  }

  const parseObj = (): Record<string, unknown> => {
    index += 1
    skipBlank()
    const object: Record<string, unknown> = {}
    try {
      while (jsonString[index] !== "}") {
        skipBlank()
        if (index >= length && Boolean(Allow.OBJ & allow)) return object
        const key = parseStr()
        skipBlank()
        if (index >= length || jsonString[index] !== ":") {
          if (Allow.OBJ & allow) return object
          return markPartialJSON("Expected ':' after object key")
        }
        index += 1
        try {
          Object.defineProperty(object, key, {
            value: parseAny(),
            enumerable: true,
            configurable: true,
            writable: true
          })
        } catch (error) {
          if (error instanceof MalformedJSON) throw error
          if (Allow.OBJ & allow) return object
          throw error
        }
        skipBlank()
        if (jsonString[index] === ",") index += 1
      }
    } catch (error) {
      if (error instanceof MalformedJSON) throw error
      if (Allow.OBJ & allow) return object
      return markPartialJSON("Expected '}' at end of object")
    }
    index += 1
    return object
  }

  const parseArr = (): Array<unknown> => {
    index += 1
    const array: Array<unknown> = []
    try {
      while (jsonString[index] !== "]") {
        array.push(parseAny())
        skipBlank()
        if (jsonString[index] === ",") index += 1
      }
    } catch (error) {
      if (error instanceof MalformedJSON) throw error
      if (Allow.ARR & allow) return array
      return markPartialJSON("Expected ']' at end of array")
    }
    index += 1
    return array
  }

  const parseNum = (): unknown => {
    if (index === 0) {
      if (jsonString === "-") {
        if (Allow.NUM & allow) return markPartialJSON("Incomplete negative number '-'")
        return throwMalformedError("Not sure what '-' is")
      }
      try {
        return decodeJson(jsonString)
      } catch (error) {
        if (Allow.NUM & allow) {
          const trimmedNum = trimTrailingPartialNum(jsonString)
          if (trimmedNum !== undefined) {
            try {
              return decodeJson(trimmedNum)
            } catch {
              // Fall through
            }
          }
        }
        return throwMalformedError(String(error))
      }
    }

    const start = index
    if (jsonString[index] === "-") index += 1
    while (jsonString[index] && !",]}".includes(jsonString[index]!)) index += 1
    if (index === length && !(Allow.NUM & allow)) {
      return markPartialJSON("Unterminated number literal")
    }

    const rawSlice = jsonString.slice(start, index)
    try {
      return decodeJson(rawSlice)
    } catch (error) {
      if (rawSlice === "-") return markPartialJSON("Not sure what '-' is")
      if (Allow.NUM & allow) {
        const trimmedNum = trimTrailingPartialNum(rawSlice)
        if (trimmedNum !== undefined) {
          try {
            return decodeJson(trimmedNum)
          } catch {
            // Fall through
          }
        }
      }
      return throwMalformedError(String(error))
    }
  }

  return parseAny()
}

const trimTrailingPartialNum = (raw: string): string | undefined => {
  const trimmed = raw.trimEnd()
  const expIdx = Math.max(trimmed.lastIndexOf("e"), trimmed.lastIndexOf("E"))
  if (expIdx > 0) {
    const tail = trimmed.slice(expIdx + 1)
    if (tail === "" || tail === "+" || tail === "-") {
      return trimmed.slice(0, expIdx)
    }
  }
  if (trimmed.endsWith(".")) {
    return trimmed.slice(0, -1)
  }
  return undefined
}

export const parse = parseJSON

/**
 * Option-returning wrapper over {@link parseJSON}. Returns `Option.none()` on empty
 * or unrecoverable input without throwing.
 */
export const parsePartialJsonOption = (
  raw: string,
  allowPartial: number = Allow.ALL
): Option.Option<unknown> => {
  if (raw.trim().length === 0) return Option.none()
  try {
    return Option.some(parseJSON(raw, allowPartial))
  } catch {
    return Option.none()
  }
}

/**
 * Non-throwing streaming JSON repair helper for `ToolCallDraft` deltas and partial
 * structured payloads. Repairs truncated strings, unescaped control characters (`<= 0x1f`),
 * dangling backslashes, incomplete numbers (`123.`, `1e-`), and open arrays/objects,
 * returning `undefined` on empty or non-JSON input.
 */
export function repairPartialJson(raw: string, allowPartial: number = Allow.ALL): unknown {
  const opt = parsePartialJsonOption(raw, allowPartial)
  return Option.isSome(opt) ? opt.value : undefined
}

/**
 * Repairs a streaming tool-call JSON argument string into a plain object record when
 * possible (or `undefined` when empty or not an object).
 */
export function repairPartialJsonObject(
  raw: string
): Readonly<Record<string, unknown>> | undefined {
  const parsed = repairPartialJson(raw, Allow.ALL)
  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
    return parsed as Readonly<Record<string, unknown>>
  }
  return undefined
}
