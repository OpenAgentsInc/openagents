/**
 * Tear Property-Based Tests (`@anomaly/tear/pbt/vitest`) for the Lossless UTF-8
 * Byte-Span & Calibrated Logit Bridge (`openagents.modular.span-bridge.v1`, `MM-04` / `#15008`).
 *
 * Verifies:
 *   1. Exact UTF-8 byte-slice round-trip across arbitrary multibyte UTF-8 (2/3/4-byte),
 *      ZWJ/flag/skin-tone emojis, CRLF/LF diffs, standalone CR, ANSI CSI/OSC escapes,
 *      and NFKC-sensitive characters (zero NFKC or `<unk>` byte drift).
 *   2. Binary-adjacent terminal output (`Uint8Array` mixing valid UTF-8, ANSI escapes,
 *      NUL bytes, CRLF, and orphan `0x80..0xff` raw bytes).
 *   3. Unpaired UTF-16 surrogate & split surrogate-pair rejection, mid-codepoint byte
 *      offset rejection, and conservative `snapBoundaries` widening.
 *   4. Fail-closed `sourceSha256` 1-byte tamper rejection and order-independent
 *      conservative `unionModularByteSpans` reduction.
 *   5. Temperature calibration monotonicity, logit antisymmetry, softmax simplex
 *      conservation, and invalid-temperature rejection.
 */
import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/vitest"
import { expect } from "vitest"
import {
  MODULAR_SPAN_BRIDGE_SCHEMA_ID,
  ModularSpanBridgeError,
  buildConformalPredictionSet,
  calibrateModularSoftmaxProbs,
  calibrateModularSpanProb,
  charRangeToModularByteOffsets,
  computeModularSourceSha256,
  createModularByteSpan,
  decodeModularSpanBridgeSync,
  encodeModularUtf8,
  isUtf8CodepointBoundary,
  normalizeModularBytesLf,
  normalizeModularSourceLf,
  sliceModularByteSpan,
  snapUtf8CodepointBoundary,
  unionModularByteSpans,
  verifyModularByteSpanAgainstSource,
  type ModularSpanKind
} from "./modular-span-bridge.ts"

const SPAN_KINDS: ReadonlyArray<ModularSpanKind> = [
  "bio_redact",
  "line_edit_anchor",
  "splade_snippet",
  "dragoon_hunk"
]

const FRAGMENTS: ReadonlyArray<string> = [
  "const secret = \"oa_live_9876543210abcdef\";",
  "@@ -14,3 +14,5 @@\r\n+  return ok;\r\n",
  "\n",
  "\r\n",
  "\r[42%]",
  "\x1b[31;1mFAIL\x1b[0m src/main.ts:18",
  "\x1b]8;;https://openagents.com\x07docs\x1b]8;;\x07",
  "λ → ∀x ∈ ℝ: ∑ᵢ xᵢ² ≥ 0",
  "日本語テスト・한국어・العربية",
  "🚀🧪🔥",
  "👩‍💻🏳️‍🌈🇺🇸👍🏽",
  "𝕳𝖊𝖑𝖑𝖔 𐍈",
  "ﬁle ² Å ｶﾀｶﾅ"
]

const spanKindGen = gen.constantFrom(...SPAN_KINDS)
const fragmentGen = gen.constantFrom(...FRAGMENTS)
const richTextGen = gen
  .array(fragmentGen, { minLength: 1, maxLength: 8 })
  .map((parts) => parts.join(""))
const logitGen = gen
  .int({ min: -800, max: 800 })
  .map((n) => n / 100)
const tempGen = gen
  .int({ min: 15, max: 350 })
  .map((n) => n / 100)

const expectBridgeReason = (fn: () => unknown, expectedReason: string): void => {
  let caught: unknown
  try {
    fn()
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(ModularSpanBridgeError)
  expect((caught as ModularSpanBridgeError).reason).toBe(expectedReason)
}

propTest(
  "UTF-8 byte spans round-trip exactly across multibyte UTF-8, emojis, CRLF->LF, ANSI escapes, and NFKC-sensitive text",
  property(
    richTextGen,
    gen.int({ min: 0, max: 64 }),
    gen.int({ min: 0, max: 64 }),
    spanKindGen,
    logitGen,
    tempGen,
    (rawSource, rawA, rawB, kind, rawLogit, temperature, cx) => {
      const normalized = normalizeModularSourceLf(rawSource)
      const codepoints = Array.from(normalized)
      const cpLen = codepoints.length
      const loCp = cpLen === 0 ? 0 : rawA % (cpLen + 1)
      const hiCp = cpLen === 0 ? 0 : rawB % (cpLen + 1)
      const startCp = Math.min(loCp, hiCp)
      const endCp = Math.max(loCp, hiCp)

      const prefixStr = codepoints.slice(0, startCp).join("")
      const expectedSlice = codepoints.slice(startCp, endCp).join("")
      const startCodeUnit = prefixStr.length
      const endCodeUnit = startCodeUnit + expectedSlice.length

      cx.collect(rawSource.includes("\r\n") ? "has-crlf" : "lf-only")

      const mapped = charRangeToModularByteOffsets(rawSource, startCodeUnit, endCodeUnit)
      expect(mapped.normalizedSource).toBe(normalized)
      expect(mapped.sourceSha256).toBe(computeModularSourceSha256(normalized))
      expect(mapped.startByte).toBeGreaterThanOrEqual(0)
      expect(mapped.endByte).toBeGreaterThanOrEqual(mapped.startByte)
      expect(mapped.endByte).toBeLessThanOrEqual(mapped.utf8Bytes.byteLength)

      const span = createModularByteSpan({
        source: rawSource,
        startByte: mapped.startByte,
        endByte: mapped.endByte,
        kind,
        label: `lbl_${kind}`,
        rawLogit,
        temperature,
        cartridgeDigest: "a".repeat(64)
      })

      expect(span.schema).toBe(MODULAR_SPAN_BRIDGE_SCHEMA_ID)
      expect(decodeModularSpanBridgeSync(JSON.parse(JSON.stringify(span)))).toEqual(span)

      // Exact round-trip against both CRLF raw source and LF normalized source
      expect(sliceModularByteSpan(span, rawSource)).toBe(expectedSlice)
      expect(sliceModularByteSpan(span, normalized)).toBe(expectedSlice)
      expect(verifyModularByteSpanAgainstSource(span, rawSource)).toEqual(
        mapped.utf8Bytes.slice(mapped.startByte, mapped.endByte)
      )
    }
  )
)

const binaryChunkGen = gen.oneOf(
  gen.constant(new Uint8Array([0x00, 0x1b, 0x5b, 0x33, 0x32, 0x6d])), // NUL + ANSI green
  gen.constant(new Uint8Array([0x0d, 0x0a])), // CRLF
  gen.constant(new Uint8Array([0x0d])), // standalone CR
  gen.constant(new Uint8Array([0x80, 0xc0, 0xfe, 0xff])), // orphan raw high bytes
  gen.constant(encodeModularUtf8("αβγ🚀\n")), // valid multibyte UTF-8
  gen.array(gen.int({ min: 0, max: 255 }), { minLength: 1, maxLength: 6 }).map((arr) => new Uint8Array(arr))
)

propTest(
  "binary-adjacent terminal Uint8Array streams snap cleanly and round-trip exact LF-normalized byte slices",
  property(
    gen.array(binaryChunkGen, { minLength: 1, maxLength: 8 }),
    gen.int({ min: 0, max: 64 }),
    gen.int({ min: 0, max: 64 }),
    spanKindGen,
    (chunks, offA, offB, kind, cx) => {
      const totalLen = chunks.reduce((acc, c) => acc + c.byteLength, 0)
      const rawBytes = new Uint8Array(totalLen)
      let pos = 0
      for (const c of chunks) {
        rawBytes.set(c, pos)
        pos += c.byteLength
      }
      const normBytes = normalizeModularBytesLf(rawBytes)
      const n = normBytes.byteLength
      const rawLo = n === 0 ? 0 : Math.min(offA % (n + 1), offB % (n + 1))
      const rawHi = n === 0 ? 0 : Math.max(offA % (n + 1), offB % (n + 1))

      const span = createModularByteSpan({
        source: rawBytes,
        startByte: rawLo,
        endByte: rawHi,
        kind,
        label: "term_chunk",
        rawLogit: 1.25,
        temperature: 1.0,
        snapBoundaries: true
      })

      cx.collect(span.startByte < rawLo || span.endByte > rawHi ? "snapped" : "exact-boundary")
      expect(span.startByte).toBeLessThanOrEqual(rawLo)
      expect(span.endByte).toBeGreaterThanOrEqual(rawHi)
      expect(isUtf8CodepointBoundary(normBytes, span.startByte)).toBe(true)
      expect(isUtf8CodepointBoundary(normBytes, span.endByte)).toBe(true)

      const verifiedBytes = verifyModularByteSpanAgainstSource(span, rawBytes)
      expect(verifiedBytes).toEqual(normBytes.slice(span.startByte, span.endByte))

      const lossyText = sliceModularByteSpan(span, rawBytes, { fatalUtf8: false })
      expect(typeof lossyText).toBe("string")
    }
  )
)

const multibyteScalarGen = gen.constantFrom("é", "λ", "€", "語", "🚀", "𝕳", "🧪")

propTest(
  "mid-codepoint UTF-8 offsets, split UTF-16 surrogates, and unpaired surrogates fail closed",
  property(
    richTextGen,
    multibyteScalarGen,
    richTextGen,
    gen.constantFrom(0xd800, 0xd83d, 0xdbff, 0xdc00, 0xde80, 0xdfff),
    (prefix, mbChar, suffix, loneSurrogateCode) => {
      const text = `${normalizeModularSourceLf(prefix)}${mbChar}${normalizeModularSourceLf(suffix)}`
      const bytes = encodeModularUtf8(text)
      const prefixBytes = encodeModularUtf8(prefix)
      const charBytes = encodeModularUtf8(mbChar)
      const charStart = prefixBytes.byteLength
      const charEnd = charStart + charBytes.byteLength

      expect(charBytes.byteLength).toBeGreaterThanOrEqual(2)
      expect(isUtf8CodepointBoundary(bytes, charStart)).toBe(true)
      expect(isUtf8CodepointBoundary(bytes, charEnd)).toBe(true)

      // Every interior byte inside the multibyte codepoint must be rejected
      for (let mid = charStart + 1; mid < charEnd; mid += 1) {
        expect(isUtf8CodepointBoundary(bytes, mid)).toBe(false)
        expect(snapUtf8CodepointBoundary(bytes, mid, "backward")).toBe(charStart)
        expect(snapUtf8CodepointBoundary(bytes, mid, "forward")).toBe(charEnd)

        expectBridgeReason(
          () =>
            createModularByteSpan({
              source: text,
              startByte: mid,
              endByte: charEnd,
              kind: "bio_redact",
              label: "secret",
              rawLogit: 2.0,
              temperature: 1.0
            }),
          "invalid_utf8_boundary"
        )
        expectBridgeReason(
          () =>
            createModularByteSpan({
              source: text,
              startByte: charStart,
              endByte: mid,
              kind: "bio_redact",
              label: "secret",
              rawLogit: 2.0,
              temperature: 1.0
            }),
          "invalid_utf8_boundary"
        )
      }

      // Splitting an astral surrogate pair at UTF-16 index + 1 must fail closed
      const astralSource = `${normalizeModularSourceLf(prefix)}🚀${normalizeModularSourceLf(suffix)}`
      const splitUtf16Idx = normalizeModularSourceLf(prefix).length + 1
      expectBridgeReason(
        () => charRangeToModularByteOffsets(astralSource, 0, splitUtf16Idx),
        "invalid_utf8_boundary"
      )

      // Unpaired UTF-16 surrogate rejected when strictSurrogates: true
      const brokenSurrogate = `${normalizeModularSourceLf(prefix)}${String.fromCharCode(loneSurrogateCode)}ok`
      expectBridgeReason(
        () => encodeModularUtf8(brokenSurrogate, { strictSurrogates: true }),
        "invalid_utf8_boundary"
      )

      // Out-of-bounds byte offsets rejected
      expectBridgeReason(
        () =>
          createModularByteSpan({
            source: text,
            startByte: charEnd,
            endByte: charStart,
            kind: "dragoon_hunk",
            label: "hunk",
            rawLogit: 0.0,
            temperature: 1.0
          }),
        "out_of_bounds"
      )
      expectBridgeReason(
        () =>
          createModularByteSpan({
            source: text,
            startByte: 0,
            endByte: bytes.byteLength + 1,
            kind: "dragoon_hunk",
            label: "hunk",
            rawLogit: 0.0,
            temperature: 1.0
          }),
        "out_of_bounds"
      )
    }
  )
)

propTest(
  "sourceSha256 1-byte tamper is rejected fail-closed and unionModularByteSpans is conservative & order-independent",
  property(
    richTextGen,
    gen.int({ min: 0, max: 63 }),
    logitGen,
    logitGen,
    (rawSource, nibbleIdx, logitA, logitB) => {
      const normBytes = encodeModularUtf8(`${rawSource}alpha_beta_gamma`)
      const mid = snapUtf8CodepointBoundary(normBytes, Math.floor(normBytes.byteLength / 2), "backward")
      const hi = snapUtf8CodepointBoundary(normBytes, Math.min(normBytes.byteLength, mid + 6), "forward")

      const spanA = createModularByteSpan({
        source: normBytes,
        startByte: 0,
        endByte: hi,
        kind: "bio_redact",
        label: "tok_a",
        rawLogit: logitA,
        temperature: 1.0
      })
      const spanB = createModularByteSpan({
        source: normBytes,
        startByte: mid,
        endByte: normBytes.byteLength,
        kind: "bio_redact",
        label: "tok_b",
        rawLogit: logitB,
        temperature: 1.25
      })

      // 1-byte source mutation -> sha256_mismatch
      const tamperedBytes = normBytes.slice()
      tamperedBytes[0] = (tamperedBytes[0]! ^ 0x01) & 0xff
      // Avoid accidental \r\n creation on flip if byte 1 is 0x0a
      if (tamperedBytes[0] === 0x0d && tamperedBytes[1] === 0x0a) {
        tamperedBytes[0] = 0x21
      }
      expectBridgeReason(() => verifyModularByteSpanAgainstSource(spanA, tamperedBytes), "sha256_mismatch")
      expectBridgeReason(() => sliceModularByteSpan(spanA, tamperedBytes), "sha256_mismatch")

      // 1-nibble digest mutation -> sha256_mismatch
      const curChar = spanA.sourceSha256[nibbleIdx]!
      const flippedChar = curChar === "0" ? "1" : "0"
      const tamperedSpan = {
        ...spanA,
        sourceSha256: `${spanA.sourceSha256.slice(0, nibbleIdx)}${flippedChar}${spanA.sourceSha256.slice(nibbleIdx + 1)}`
      }
      expectBridgeReason(() => verifyModularByteSpanAgainstSource(tamperedSpan, normBytes), "sha256_mismatch")
      expectBridgeReason(() => unionModularByteSpans([spanA, tamperedSpan]), "sha256_mismatch")

      // Order-independent conservative union across overlapping spans
      const u1 = unionModularByteSpans([spanA, spanB])
      const u2 = unionModularByteSpans([spanB, spanA])
      expect(u1).toEqual(u2)
      expect(u1).toHaveLength(1)
      expect(u1[0]!.startByte).toBe(0)
      expect(u1[0]!.endByte).toBe(normBytes.byteLength)
      expect(u1[0]!.calibratedProb).toBeCloseTo(
        Math.max(spanA.calibratedProb, spanB.calibratedProb),
        10
      )
    }
  )
)

propTest(
  "temperature calibration is monotonic in rawLogit and temperature, antisymmetric, and simplex-exact",
  property(
    logitGen,
    gen.int({ min: 1, max: 400 }).map((d) => d / 100),
    tempGen,
    gen.int({ min: 10, max: 200 }).map((d) => d / 100),
    (baseLogit, deltaLogit, tLo, deltaT) => {
      const hiLogit = baseLogit + deltaLogit
      const tHi = tLo + deltaT

      const pBase = calibrateModularSpanProb(baseLogit, tLo)
      const pHigherLogit = calibrateModularSpanProb(hiLogit, tLo)
      expect(pBase).toBeGreaterThanOrEqual(0)
      expect(pHigherLogit).toBeLessThanOrEqual(1)
      expect(pHigherLogit).toBeGreaterThanOrEqual(pBase)
      if (Math.abs(baseLogit / tLo) <= 20 && Math.abs(hiLogit / tLo) <= 20) {
        expect(pHigherLogit).toBeGreaterThan(pBase)
      }

      // Exact logistic antisymmetry: sigma(z / T) + sigma(-z / T) == 1
      const pNeg = calibrateModularSpanProb(-baseLogit, tLo)
      expect(pBase + pNeg).toBeCloseTo(1, 12)

      // Positive logit cools monotonically toward 0.5 as temperature increases
      const posLogit = Math.abs(baseLogit) + 0.25
      const pSharp = calibrateModularSpanProb(posLogit, tLo)
      const pCool = calibrateModularSpanProb(posLogit, tHi)
      expect(pSharp).toBeGreaterThanOrEqual(pCool)
      if (posLogit / tLo <= 20) {
        expect(pSharp).toBeGreaterThan(pCool)
      }
      expect(pCool).toBeGreaterThan(0.5)

      // Multiclass softmax conservation + conformal prediction set non-emptiness
      const probs = calibrateModularSoftmaxProbs(
        { c_low: baseLogit, c_mid: baseLogit + 0.4, c_high: hiLogit + 0.5 },
        tLo
      )
      const sum = (probs["c_low"] ?? 0) + (probs["c_mid"] ?? 0) + (probs["c_high"] ?? 0)
      expect(sum).toBeCloseTo(1, 12)
      expect(probs["c_high"]!).toBeGreaterThanOrEqual(probs["c_mid"]!)

      const cset = buildConformalPredictionSet(probs, 0.9)
      expect(cset.length).toBeGreaterThanOrEqual(1)
      expect(cset).toContain("c_high")

      // Non-positive or non-finite temperatures fail closed
      expectBridgeReason(() => calibrateModularSpanProb(1.0, 0), "invalid_temperature")
      expectBridgeReason(() => calibrateModularSpanProb(1.0, -0.5), "invalid_temperature")
      expectBridgeReason(() => calibrateModularSpanProb(1.0, Number.NaN), "invalid_temperature")
      expectBridgeReason(() => calibrateModularSoftmaxProbs({ a: 1 }, 0), "invalid_temperature")
    }
  )
)
