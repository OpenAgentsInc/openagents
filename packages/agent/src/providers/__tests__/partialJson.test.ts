import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import * as Option from "effect/Option"
import { describe, expect, it } from "vitest"
import {
  Allow,
  MalformedJSON,
  PartialJSON,
  parseJSON,
  parsePartialJsonOption,
  repairJSON,
  repairPartialJson,
  repairPartialJsonObject
} from "../partialJson.ts"

describe("partialJson — streaming partial JSON repair & parser (#14801)", () => {
  it("parses complete JSON values identically to standard JSON", () => {
    const sample = {
      filePath: "src/chat/provider.ts",
      offset: 100,
      limit: 50,
      flags: [true, false, null],
      nested: { unicode: "αβγ\n\t\"quoted\"\\slash" }
    }
    expect(parseJSON(JSON.stringify(sample))).toEqual(sample)
    expect(repairPartialJsonObject(JSON.stringify(sample))).toEqual(sample)
  })

  it("repairs truncated strings, incomplete unicode escapes, dangling backslashes, and control chars <= 0x1f", () => {
    // Truncated string literal
    expect(repairPartialJsonObject('{"filePath":"apps/psionic-code/src/chat/prov')).toEqual({
      filePath: "apps/psionic-code/src/chat/prov"
    })

    // Incomplete \uXXXX escape at stream boundary
    expect(repairPartialJsonObject('{"text":"hello \\u00')).toEqual({
      text: "hello "
    })

    // Dangling single backslash at chunk boundary (both with and without control chars)
    expect(repairPartialJsonObject('{"text":"hello\\')).toEqual({
      text: "hello"
    })
    expect(repairPartialJsonObject('{"text":"line1\nline2\\')).toEqual({
      text: "line1\nline2"
    })

    // Unescaped ASCII control characters (0x00..0x1f) inside JSON strings
    const rawWithControls = `{"code":"first\n\tsecond\x07\x1fend`
    expect(repairJSON(rawWithControls)).toContain("\\u000a\\u0009")
    expect(repairJSON(rawWithControls)).toContain("\\u0007\\u001f")
    expect(repairPartialJsonObject(rawWithControls)).toEqual({
      code: "first\n\tsecond\x07\x1fend"
    })

    // Invalid escape sequence like `\q` inside string repaired to literal `\\q`
    expect(repairPartialJsonObject('{"regex":"\\d+\\.ts"}')).toEqual({
      regex: "\\d+\\.ts"
    })
  })

  it("repairs open objects, open arrays, partial booleans/null, and partial numbers", () => {
    expect(repairPartialJson('{"items":[1, 2, {"ok": tr')).toEqual({
      items: [1, 2, { ok: true }]
    })
    expect(repairPartialJson("[nu")).toEqual([null])
    expect(repairPartialJson("[fa")).toEqual([false])
    expect(repairPartialJson('{"n": 123.')).toEqual({ n: 123 })
    expect(repairPartialJson('{"n": 42e-')).toEqual({ n: 42 })
    expect(repairPartialJson("123.")).toBe(123)
    expect(repairPartialJson("5e+")).toBe(5)
    expect(repairPartialJson("   ")).toBeUndefined()
    expect(repairPartialJsonObject("[1, 2]")).toBeUndefined()
    expect(Option.isNone(parsePartialJsonOption(""))).toBe(true)
  })

  it("enforces Allow bitmask restrictions and throws PartialJSON / MalformedJSON when disallowed", () => {
    // Allow.OBJ without Allow.STR drops the incomplete string property and returns {}
    expect(parseJSON('{"a": 1, "b":"unterminated', Allow.OBJ)).toEqual({ a: 1 })
    // Top-level unterminated string without Allow.STR throws PartialJSON
    expect(() => parseJSON('"unterminated', Allow.OBJ)).toThrow(PartialJSON)
    expect(() => parseJSON('{"a": 1', 0)).toThrow(PartialJSON)
    expect(() => parseJSON("[1, 2", 0)).toThrow(PartialJSON)
    expect(() => parseJSON("-", 0)).toThrow(MalformedJSON)
  })

  propTest(
    "round-trips every valid serialized tool-call object and preserves closed fields across all streaming prefixes",
    property(
      gen.string({ maxLength: 24 }),
      gen.string({ maxLength: 32 }),
      gen.int({ min: 0, max: 500 }),
      gen.bool(),
      gen.int({ min: 1, max: 120 }),
      (filePath, content, line, readOnly, cutRatio, cx) => {
        const fullObj = { filePath, content, line, readOnly }
        const serialized = JSON.stringify(fullObj)
        expect(parseJSON(serialized)).toEqual(fullObj)

        const cutIndex = Math.max(1, Math.min(serialized.length, Math.floor((serialized.length * cutRatio) / 120)))
        const prefix = serialized.slice(0, cutIndex)
        const repaired = repairPartialJsonObject(prefix)
        cx.collect(repaired === undefined ? "pre-object" : "object-preview")
        expect(repaired).toBeDefined()

        // Once the second key `"content":` has begun, `"filePath"` is completely closed and must match verbatim.
        if (prefix.includes(',"content":')) {
          expect(repaired?.filePath).toBe(filePath)
        }
        // Once `"line":` has begun, `"content"` is completely closed and must match verbatim.
        if (prefix.includes(',"line":')) {
          expect(repaired?.content).toBe(content)
        }
      }
    )
  )

  propTest(
    "repairs raw unescaped control characters (<= 0x1f) in streaming strings without throwing",
    property(
      gen.array(gen.int({ min: 0, max: 0x1f }), { minLength: 1, maxLength: 8 }),
      gen.string({ maxLength: 16 }),
      (controlCodes, suffix, cx) => {
        const rawControlChars = controlCodes.map((c) => String.fromCharCode(c)).join("")
        // Exclude raw `"` / `\` from suffix so the unquoted test framing stays a single string literal
        const safeSuffix = suffix.replace(/["\\]/g, "x")
        const streamingFragment = `{"payload":"${rawControlChars}${safeSuffix}`
        cx.collect(controlCodes.includes(0) ? "contains-nul" : "ascii-ctrl")
        const parsed = repairPartialJsonObject(streamingFragment)
        expect(parsed).toEqual({ payload: `${rawControlChars}${safeSuffix}` })
      }
    )
  )
})
