/**
 * Lossless UTF-8 Byte-Span & Calibrated Logit Bridge (`openagents.modular.span-bridge.v1`).
 *
 * Canonical TypeScript Effect v4 codec and boundary-safe UTF-8 helpers for cross-module
 * span handoffs (`BIO` secret redactions, `[LINE]` edit anchors, `SPLADE`/Matryoshka repo
 * snippets, `Dragoon-Edit` cursor hunks) across `Zealot` (`zealot-bpe-32k`), `Dragoon`,
 * and `PQ4A` / Cloud executors (`#15008`, `MM-04`).
 *
 * Core invariants:
 *   1. Every text source is normalized to canonical `LF` (`\r\n` -> `\n`) before UTF-8
 *      encoding and SHA-256 hashing (`sourceSha256`), preserving standalone `\r`, ANSI
 *      escapes, multibyte codepoints, and emojis with zero NFKC or `<unk>` drift, while
 *      rejecting unpaired UTF-16 surrogates fail-closed.
 *   2. Half-open byte offsets satisfy `0 <= startByte <= endByte <= utf8Bytes.byteLength`
 *      and never split valid multibyte UTF-8 scalar values.
 *   3. Temperature `temperature > 0` is strictly positive and finite; `calibratedProb`
 *      matches temperature-scaled sigmoid/softmax within numerical tolerance; conformal
 *      sets stay coherent with calibrated probabilities.
 *
 * Strictly browser + WKWebView + Worker + Node safe (zero `node:*` imports).
 */
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as SchemaGetter from "effect/SchemaGetter"
import { bytesToHex, hexToBytes, sha256Hex, utf8Encode } from "./sha256.ts"

export const MODULAR_SPAN_BRIDGE_SCHEMA_ID = "openagents.modular.span-bridge.v1" as const
export const STACK_QUARANTINE_SCHEMA_ID = "zealot.stack-quarantine.v1" as const
export const MODULAR_SPAN_CALIBRATION_TOLERANCE = 1e-5 as const
export const MODULAR_SPAN_DEFAULT_CONFORMAL_ALPHA = 0.002 as const

const HEX64_RE = /^[0-9a-f]{64}$/
const UTF8_FATAL_DECODER = new TextDecoder("utf-8", { fatal: true })
const UTF8_LOSSY_DECODER = new TextDecoder("utf-8", { fatal: false })

export const ModularSpanKind = Schema.Literals([
  "bio_redact",
  "line_edit_anchor",
  "splade_snippet",
  "dragoon_hunk"
])
export type ModularSpanKind = typeof ModularSpanKind.Type

export type ModularSpanBridgeErrorReason =
  | "invalid_utf8_boundary"
  | "out_of_bounds"
  | "sha256_mismatch"
  | "invalid_temperature"
  | "calibration_mismatch"
  | "invalid_conformal_set"
  | "invalid_digest"

export class ModularSpanBridgeError extends Schema.TaggedError<ModularSpanBridgeError>()(
  "ModularSpanBridgeError",
  {
    reason: Schema.Literals([
      "invalid_utf8_boundary",
      "out_of_bounds",
      "sha256_mismatch",
      "invalid_temperature",
      "calibration_mismatch",
      "invalid_conformal_set",
      "invalid_digest"
    ]),
    message: Schema.String
  }
) {}

const makeBridgeError = (
  reason: ModularSpanBridgeErrorReason,
  message: string
): ModularSpanBridgeError => new ModularSpanBridgeError({ reason, message })

const Sha256LowerHex = Schema.String.check(
  Schema.isPattern(HEX64_RE, {
    message: "Expected lowercase 64-character hex SHA-256 digest"
  })
)

const NonNegativeSafeInt = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0, {
    message: "Expected non-negative safe integer byte offset"
  })
)

const PositiveTemperature = Schema.Finite.check(
  Schema.isGreaterThan(0, {
    message: "Expected strictly positive finite calibration temperature > 0"
  })
)

const UnitProbability = Schema.Finite.check(
  Schema.isBetween(
    { minimum: 0, maximum: 1 },
    {
      message: "Expected calibrated probability in [0, 1]"
    }
  )
)

const ModularSpanBridgeBase = Schema.Struct({
  schema: Schema.Literal(MODULAR_SPAN_BRIDGE_SCHEMA_ID),
  sourceSha256: Sha256LowerHex,
  startByte: NonNegativeSafeInt,
  endByte: NonNegativeSafeInt,
  kind: ModularSpanKind,
  label: Schema.NonEmptyString,
  rawLogit: Schema.Finite,
  temperature: PositiveTemperature,
  calibratedProb: UnitProbability,
  conformalSet: Schema.Array(Schema.NonEmptyString),
  cartridgeDigest: Schema.optionalKey(Sha256LowerHex)
})

export const ModularSpanBridgeV1 = ModularSpanBridgeBase.check(
  Schema.makeFilter((span) => {
    if (span.startByte > span.endByte) {
      return `startByte (${span.startByte}) must be <= endByte (${span.endByte})`
    }
    const trimmedLabel = span.label.trim()
    if (!trimmedLabel || span.label.length > 256) {
      return `label must be 1..256 non-whitespace characters`
    }
    const seen = new Set<string>()
    for (const entry of span.conformalSet) {
      const trimmedEntry = entry.trim()
      if (!trimmedEntry || entry.length > 256) {
        return `conformalSet items must be 1..256 non-whitespace characters`
      }
      if (seen.has(entry) || seen.has(trimmedEntry)) {
        return `conformalSet contains duplicate label "${entry}"`
      }
      seen.add(entry)
      seen.add(trimmedEntry)
    }
    if (span.calibratedProb >= 0.5 && !seen.has(span.label) && !seen.has(trimmedLabel)) {
      return `conformalSet must include predicted label "${span.label}" when calibratedProb >= 0.5`
    }
    return undefined
  })
)

export interface ModularSpanBridgeV1 extends Schema.Schema.Type<typeof ModularSpanBridgeV1> {}

export const decodeModularSpanBridgeEffect = Schema.decodeUnknownEffect(ModularSpanBridgeV1)
export const decodeModularSpanBridgeSync = Schema.decodeUnknownSync(ModularSpanBridgeV1)

/**
 * Validates UTF-16 code units to ensure zero unpaired high (`0xD800..0xDBFF`) or low
 * (`0xDC00..0xDFFF`) surrogates exist before UTF-8 encoding.
 */
const assertValidUtf16Surrogates = (text: string): void => {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0
      if (next < 0xdc00 || next > 0xdfff) {
        throw makeBridgeError(
          "invalid_utf8_boundary",
          `Unpaired high surrogate at UTF-16 index ${i}`
        )
      }
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw makeBridgeError(
        "invalid_utf8_boundary",
        `Unpaired low surrogate at UTF-16 index ${i}`
      )
    }
  }
}

/**
 * Normalizes `CRLF` (`\r\n`) line endings to canonical `LF` (`\n`), preserving standalone
 * `\r` carriage returns, ANSI escape sequences, multibyte UTF-8 characters, and emojis.
 */
export const normalizeModularSourceLf = (source: string): string =>
  source.indexOf("\r\n") === -1 ? source : source.replace(/\r\n/g, "\n")

/**
 * Normalizes `0x0d 0x0a` (`\r\n`) byte sequences to `0x0a` (`\n`) on raw byte buffers.
 * In UTF-8, `0x0d` and `0x0a` never occur inside multibyte scalar sequences, so this is
 * byte-exact for both valid UTF-8 and binary-adjacent terminal output.
 */
export const normalizeModularBytesLf = (bytes: Uint8Array): Uint8Array => {
  let crlfCount = 0
  for (let i = 0; i + 1 < bytes.byteLength; i += 1) {
    if (bytes[i] === 0x0d && bytes[i + 1] === 0x0a) {
      crlfCount += 1
      i += 1
    }
  }
  if (crlfCount === 0) return bytes
  const out = new Uint8Array(bytes.byteLength - crlfCount)
  let writeIdx = 0
  for (let i = 0; i < bytes.byteLength; i += 1) {
    if (i + 1 < bytes.byteLength && bytes[i] === 0x0d && bytes[i + 1] === 0x0a) {
      out[writeIdx] = 0x0a
      writeIdx += 1
      i += 1
    } else {
      out[writeIdx] = bytes[i]!
      writeIdx += 1
    }
  }
  return out
}

/**
 * Encodes a string into canonical `LF`-normalized UTF-8 bytes.
 * Enforces strict UTF-16 surrogate pairing by default (`strictSurrogates !== false`) so
 * lone surrogates fail closed instead of silently mutating into `U+FFFD`.
 */
export const encodeModularUtf8 = (
  source: string,
  options?: { readonly strictSurrogates?: boolean | undefined }
): Uint8Array => {
  const normalized = normalizeModularSourceLf(source)
  if (options?.strictSurrogates !== false) {
    assertValidUtf16Surrogates(normalized)
  }
  return utf8Encode(normalized)
}

const toCanonicalBytes = (sourceOrBytes: string | Uint8Array): Uint8Array =>
  typeof sourceOrBytes === "string"
    ? encodeModularUtf8(sourceOrBytes, { strictSurrogates: true })
    : normalizeModularBytesLf(sourceOrBytes)

/**
 * Computes lowercase 64-hex SHA-256 over canonical `LF`-normalized UTF-8 bytes.
 */
export const computeModularSourceSha256 = (sourceOrBytes: string | Uint8Array): string =>
  sha256Hex(toCanonicalBytes(sourceOrBytes))

/**
 * Returns the length in bytes (`2`, `3`, or `4`) of a valid multibyte UTF-8 scalar value
 * starting at `pos`, or `1` for ASCII (`< 0x80`) or isolated raw binary bytes in
 * binary-adjacent terminal output (matching `zealot-bpe-32k` byte fallback semantics).
 */
const utf8UnitLengthAt = (bytes: Uint8Array, pos: number): number => {
  const n = bytes.byteLength
  const b0 = bytes[pos]!
  if (b0 < 0x80) return 1
  if (b0 >= 0xc2 && b0 <= 0xdf) {
    if (pos + 1 < n && (bytes[pos + 1]! & 0xc0) === 0x80) return 2
    return 1
  }
  if (b0 >= 0xe0 && b0 <= 0xef) {
    if (pos + 2 < n) {
      const b1 = bytes[pos + 1]!
      const b2 = bytes[pos + 2]!
      const validCont = (b1 & 0xc0) === 0x80 && (b2 & 0xc0) === 0x80
      const nonOverlong = b0 !== 0xe0 || b1 >= 0xa0
      const nonSurrogate = b0 !== 0xed || b1 <= 0x9f
      if (validCont && nonOverlong && nonSurrogate) return 3
    }
    return 1
  }
  if (b0 >= 0xf0 && b0 <= 0xf4) {
    if (pos + 3 < n) {
      const b1 = bytes[pos + 1]!
      const b2 = bytes[pos + 2]!
      const b3 = bytes[pos + 3]!
      const validCont =
        (b1 & 0xc0) === 0x80 && (b2 & 0xc0) === 0x80 && (b3 & 0xc0) === 0x80
      const nonOverlong = b0 !== 0xf0 || b1 >= 0x90
      const inRange = b0 !== 0xf4 || b1 <= 0x8f
      if (validCont && nonOverlong && inRange) return 4
    }
    return 1
  }
  return 1
}

/**
 * Finds the start index of the valid UTF-8 scalar (or atomic raw byte) covering `byteOffset`,
 * and its exclusive end index `[unitStart, unitEnd)`.
 */
const locateCoveringUtf8Unit = (
  utf8Bytes: Uint8Array,
  byteOffset: number
): { readonly unitStart: number; readonly unitEnd: number } => {
  const startScan = Math.max(0, byteOffset - 3)
  let cursor = Math.max(0, startScan - 3)
  while (cursor <= byteOffset && cursor < utf8Bytes.byteLength) {
    const len = utf8UnitLengthAt(utf8Bytes, cursor)
    if (byteOffset >= cursor && byteOffset < cursor + len) {
      return { unitStart: cursor, unitEnd: cursor + len }
    }
    cursor += len
  }
  return { unitStart: byteOffset, unitEnd: Math.min(utf8Bytes.byteLength, byteOffset + 1) }
}

/**
 * Returns `true` iff `byteOffset` is an integer in `[0, utf8Bytes.byteLength]` that does
 * NOT split a valid multibyte UTF-8 scalar value.
 */
export const isUtf8CodepointBoundary = (
  utf8Bytes: Uint8Array,
  byteOffset: number
): boolean => {
  if (!Number.isSafeInteger(byteOffset) || byteOffset < 0 || byteOffset > utf8Bytes.byteLength) {
    return false
  }
  if (byteOffset === 0 || byteOffset === utf8Bytes.byteLength) {
    return true
  }
  const b = utf8Bytes[byteOffset]!
  if ((b & 0xc0) !== 0x80) {
    return true
  }
  const { unitStart } = locateCoveringUtf8Unit(utf8Bytes, byteOffset)
  return unitStart === byteOffset
}

/**
 * Safely snaps any integer/number `byteOffset` to a valid UTF-8 scalar boundary in
 * `[0, utf8Bytes.byteLength]`.
 *
 * - `"backward"` (default): snaps to the start of the covering codepoint (`<= clamped`).
 * - `"forward"`: snaps to the end of the covering codepoint (`>= clamped`).
 */
export const snapUtf8CodepointBoundary = (
  utf8Bytes: Uint8Array,
  byteOffset: number,
  direction: "backward" | "forward" = "backward"
): number => {
  if (!Number.isFinite(byteOffset)) {
    return direction === "backward" ? 0 : utf8Bytes.byteLength
  }
  const clamped = Math.max(
    0,
    Math.min(
      utf8Bytes.byteLength,
      direction === "backward" ? Math.floor(byteOffset) : Math.ceil(byteOffset)
    )
  )
  if (clamped === 0 || clamped === utf8Bytes.byteLength) {
    return clamped
  }
  if (isUtf8CodepointBoundary(utf8Bytes, clamped)) {
    return clamped
  }
  const { unitStart, unitEnd } = locateCoveringUtf8Unit(utf8Bytes, clamped)
  return direction === "backward" ? unitStart : unitEnd
}

/**
 * Numerically stable temperature-scaled logistic sigmoid `sigma(rawLogit / temperature)`.
 */
export const calibrateModularSpanProb = (rawLogit: number, temperature: number): number => {
  if (!Number.isFinite(temperature) || temperature <= 0) {
    throw makeBridgeError(
      "invalid_temperature",
      `Calibration temperature must be finite and > 0 (got ${String(temperature)})`
    )
  }
  if (!Number.isFinite(rawLogit)) {
    throw makeBridgeError(
      "calibration_mismatch",
      `rawLogit must be finite (got ${String(rawLogit)})`
    )
  }
  const z = rawLogit / temperature
  if (z >= 0) {
    const expNeg = Math.exp(-z)
    return 1 / (1 + expNeg)
  }
  const expPos = Math.exp(z)
  return expPos / (1 + expPos)
}

/**
 * Numerically stable temperature-scaled softmax over named class logits.
 * Subtracts `maxRaw` BEFORE dividing by `temperature` so extreme logits (e.g. `1e308` at `T=0.1`)
 * never overflow to `Infinity - Infinity = NaN`.
 */
export const calibrateModularSoftmaxProbs = (
  logits: Readonly<Record<string, number>>,
  temperature: number
): Readonly<Record<string, number>> => {
  if (!Number.isFinite(temperature) || temperature <= 0) {
    throw makeBridgeError(
      "invalid_temperature",
      `Calibration temperature must be finite and > 0 (got ${String(temperature)})`
    )
  }
  const entries = Object.entries(logits)
  if (entries.length === 0) {
    return {}
  }
  let maxRaw = Number.NEGATIVE_INFINITY
  for (const [, raw] of entries) {
    if (!Number.isFinite(raw)) {
      throw makeBridgeError(
        "calibration_mismatch",
        `All class logits must be finite (got ${String(raw)})`
      )
    }
    if (raw > maxRaw) maxRaw = raw
  }
  let denom = 0
  const unnormalized: Array<readonly [string, number]> = []
  for (const [label, raw] of entries) {
    const delta = raw - maxRaw
    const scaledDelta = delta === 0 ? 0 : delta / temperature
    const w = scaledDelta <= -746 ? 0 : Math.exp(scaledDelta)
    unnormalized.push([label, w])
    denom += w
  }
  const out: Record<string, number> = {}
  for (const [label, w] of unnormalized) {
    out[label] = denom > 0 && Number.isFinite(denom) ? w / denom : 1 / entries.length
  }
  return out
}

/**
 * Builds a split-conformal prediction set from calibrated class probabilities using
 * nonconformity score `s(x, y) = 1 - p_cal(y | x) <= qAlpha` (equivalently `p >= 1 - qAlpha`),
 * always retaining at least the top-1 argmax label when `probs` is non-empty.
 */
export const buildConformalPredictionSet = (
  probs: Readonly<Record<string, number>>,
  qAlpha: number = 1 - MODULAR_SPAN_DEFAULT_CONFORMAL_ALPHA
): ReadonlyArray<string> => {
  if (!Number.isFinite(qAlpha) || qAlpha <= 0 || qAlpha > 1) {
    throw makeBridgeError(
      "invalid_conformal_set",
      `Conformal quantile qAlpha must be in (0, 1] (got ${String(qAlpha)})`
    )
  }
  const threshold = 1 - qAlpha
  const entries = Object.entries(probs).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  if (entries.length === 0) return []
  const included = entries
    .filter(([, prob]) => Number.isFinite(prob) && prob >= threshold)
    .map(([label]) => label)
  return included.length > 0 ? included : [entries[0]![0]]
}

/**
 * Converts UTF-16 code-unit offsets `[startCodeUnit, endCodeUnit)` on `LF`-normalized `source`
 * into exact UTF-8 `[startByte, endByte)` offsets, rejecting unpaired surrogates and split
 * UTF-16 surrogate pairs.
 */
export const charRangeToModularByteOffsets = (
  source: string,
  startCodeUnit: number,
  endCodeUnit: number
): {
  readonly normalizedSource: string
  readonly utf8Bytes: Uint8Array
  readonly sourceSha256: string
  readonly startByte: number
  readonly endByte: number
} => {
  const normalizedSource = normalizeModularSourceLf(source)
  assertValidUtf16Surrogates(normalizedSource)
  if (
    !Number.isSafeInteger(startCodeUnit) ||
    !Number.isSafeInteger(endCodeUnit) ||
    startCodeUnit < 0 ||
    endCodeUnit < startCodeUnit ||
    endCodeUnit > normalizedSource.length
  ) {
    throw makeBridgeError(
      "out_of_bounds",
      `UTF-16 range [${startCodeUnit}, ${endCodeUnit}) out of bounds for length ${normalizedSource.length}`
    )
  }
  const checkSurrogateBoundary = (idx: number): void => {
    if (idx <= 0 || idx >= normalizedSource.length) return
    const prev = normalizedSource.charCodeAt(idx - 1)
    const curr = normalizedSource.charCodeAt(idx)
    if (prev >= 0xd800 && prev <= 0xdbff && curr >= 0xdc00 && curr <= 0xdfff) {
      throw makeBridgeError(
        "invalid_utf8_boundary",
        `UTF-16 index ${idx} splits surrogate pair`
      )
    }
  }
  checkSurrogateBoundary(startCodeUnit)
  checkSurrogateBoundary(endCodeUnit)

  const prefixBytes = utf8Encode(normalizedSource.slice(0, startCodeUnit))
  const spanBytes = utf8Encode(normalizedSource.slice(startCodeUnit, endCodeUnit))
  const utf8Bytes = utf8Encode(normalizedSource)
  return {
    normalizedSource,
    utf8Bytes,
    sourceSha256: sha256Hex(utf8Bytes),
    startByte: prefixBytes.byteLength,
    endByte: prefixBytes.byteLength + spanBytes.byteLength
  }
}

export interface CreateModularByteSpanInput {
  readonly source: string | Uint8Array
  readonly startByte: number
  readonly endByte: number
  readonly kind: ModularSpanKind
  readonly label: string
  readonly rawLogit: number
  readonly temperature: number
  readonly calibratedProb?: number | undefined
  readonly peerLogits?: Readonly<Record<string, number>> | undefined
  readonly conformalSet?: ReadonlyArray<string> | undefined
  readonly cartridgeDigest?: string | undefined
  readonly snapBoundaries?: boolean | undefined
}

const canonicalizeConformalLabels = (
  labels: Iterable<string>,
  primaryLabel: string
): Array<string> => {
  const dedup = new Set<string>()
  for (const item of labels) {
    const trimmed = item.trim()
    if (trimmed) dedup.add(trimmed)
  }
  return Array.from(dedup).sort((a, b) => {
    if (a === primaryLabel && b !== primaryLabel) return -1
    if (b === primaryLabel && a !== primaryLabel) return 1
    return a.localeCompare(b)
  })
}

/**
 * Constructs and validates a canonical `ModularSpanBridgeV1` envelope over `LF`-normalized
 * UTF-8 bytes. Refuses out-of-bounds offsets, mid-codepoint splits (unless `snapBoundaries`
 * is `true`, which snaps `startByte` backward and `endByte` forward), invalid `temperature`,
 * incoherent `calibratedProb`, or malformed digests.
 */
export const createModularByteSpan = (
  input: CreateModularByteSpanInput
): ModularSpanBridgeV1 => {
  const bytes = toCanonicalBytes(input.source)
  const label = input.label.trim()
  if (!label || label.length > 256) {
    throw makeBridgeError("invalid_conformal_set", "Span label must be 1..256 non-whitespace chars")
  }
  if (input.cartridgeDigest !== undefined && !HEX64_RE.test(input.cartridgeDigest)) {
    throw makeBridgeError(
      "invalid_digest",
      `cartridgeDigest must be lowercase 64-hex SHA-256 (got "${input.cartridgeDigest}")`
    )
  }

  let startByte = input.startByte
  let endByte = input.endByte

  if (input.snapBoundaries === true) {
    if (!Number.isFinite(startByte) || !Number.isFinite(endByte) || startByte > endByte) {
      throw makeBridgeError(
        "out_of_bounds",
        `Invalid span byte range [${String(startByte)}, ${String(endByte)})`
      )
    }
    startByte = snapUtf8CodepointBoundary(bytes, startByte, "backward")
    endByte = snapUtf8CodepointBoundary(bytes, endByte, "forward")
  } else {
    if (
      !Number.isSafeInteger(startByte) ||
      !Number.isSafeInteger(endByte) ||
      startByte < 0 ||
      endByte < startByte ||
      endByte > bytes.byteLength
    ) {
      throw makeBridgeError(
        "out_of_bounds",
        `Byte span [${String(startByte)}, ${String(endByte)}) out of bounds for ${bytes.byteLength} UTF-8 bytes`
      )
    }
    if (!isUtf8CodepointBoundary(bytes, startByte)) {
      throw makeBridgeError(
        "invalid_utf8_boundary",
        `startByte ${startByte} splits a multibyte UTF-8 codepoint`
      )
    }
    if (!isUtf8CodepointBoundary(bytes, endByte)) {
      throw makeBridgeError(
        "invalid_utf8_boundary",
        `endByte ${endByte} splits a multibyte UTF-8 codepoint`
      )
    }
  }

  const expectedProb = input.peerLogits
    ? (() => {
        const map = calibrateModularSoftmaxProbs(input.peerLogits, input.temperature)
        const found = map[label]
        if (found === undefined) {
          throw makeBridgeError(
            "calibration_mismatch",
            `peerLogits missing entry for label "${label}"`
          )
        }
        return found
      })()
    : calibrateModularSpanProb(input.rawLogit, input.temperature)

  const calibratedProb = input.calibratedProb ?? expectedProb
  if (
    !Number.isFinite(calibratedProb) ||
    calibratedProb < 0 ||
    calibratedProb > 1 ||
    Math.abs(calibratedProb - expectedProb) > MODULAR_SPAN_CALIBRATION_TOLERANCE
  ) {
    throw makeBridgeError(
      "calibration_mismatch",
      `calibratedProb ${String(calibratedProb)} deviates from temperature-calibrated ${expectedProb.toFixed(6)} at T=${input.temperature}`
    )
  }

  let conformalSet: Array<string>
  if (input.conformalSet !== undefined) {
    const dedup = new Set<string>()
    for (const item of input.conformalSet) {
      const trimmed = item.trim()
      if (!trimmed || trimmed.length > 256) {
        throw makeBridgeError(
          "invalid_conformal_set",
          "conformalSet entries must be non-empty strings <= 256 chars"
        )
      }
      if (dedup.has(trimmed)) {
        throw makeBridgeError(
          "invalid_conformal_set",
          `conformalSet contains duplicate label "${trimmed}"`
        )
      }
      dedup.add(trimmed)
    }
    if (calibratedProb >= 0.5 && !dedup.has(label)) {
      throw makeBridgeError(
        "invalid_conformal_set",
        `conformalSet must include predicted label "${label}" when calibratedProb >= 0.5`
      )
    }
    conformalSet = [...dedup]
  } else if (input.peerLogits) {
    const probs = calibrateModularSoftmaxProbs(input.peerLogits, input.temperature)
    conformalSet = [...buildConformalPredictionSet(probs)]
    if (calibratedProb >= 0.5 && !conformalSet.includes(label)) {
      conformalSet.unshift(label)
    }
  } else {
    conformalSet = calibratedProb >= MODULAR_SPAN_DEFAULT_CONFORMAL_ALPHA ? [label] : []
  }

  return {
    schema: MODULAR_SPAN_BRIDGE_SCHEMA_ID,
    sourceSha256: sha256Hex(bytes),
    startByte,
    endByte,
    kind: input.kind,
    label,
    rawLogit: input.rawLogit,
    temperature: input.temperature,
    calibratedProb,
    conformalSet,
    ...(input.cartridgeDigest !== undefined ? { cartridgeDigest: input.cartridgeDigest } : {})
  }
}

/**
 * Classifies wire-level `ModularSpanBridgeV1` structural failures into exact
 * `ModularSpanBridgeErrorReason` tags before `decodeModularSpanBridgeSync` runs.
 */
const assertValidWireSpanFields = (span: ModularSpanBridgeV1): ModularSpanBridgeV1 => {
  if (!Number.isFinite(span.temperature) || span.temperature <= 0) {
    throw makeBridgeError(
      "invalid_temperature",
      `Calibration temperature must be finite and > 0 (got ${String(span.temperature)})`
    )
  }
  if (!HEX64_RE.test(span.sourceSha256)) {
    throw makeBridgeError(
      "invalid_digest",
      `sourceSha256 must be lowercase 64-hex SHA-256 (got "${String(span.sourceSha256)}")`
    )
  }
  if (span.cartridgeDigest !== undefined && !HEX64_RE.test(span.cartridgeDigest)) {
    throw makeBridgeError(
      "invalid_digest",
      `cartridgeDigest must be lowercase 64-hex SHA-256 (got "${String(span.cartridgeDigest)}")`
    )
  }
  if (
    !Number.isSafeInteger(span.startByte) ||
    !Number.isSafeInteger(span.endByte) ||
    span.startByte < 0 ||
    span.endByte < span.startByte
  ) {
    throw makeBridgeError(
      "out_of_bounds",
      `Invalid byte offsets [${String(span.startByte)}, ${String(span.endByte)})`
    )
  }
  if (
    !Number.isFinite(span.rawLogit) ||
    !Number.isFinite(span.calibratedProb) ||
    span.calibratedProb < 0 ||
    span.calibratedProb > 1
  ) {
    throw makeBridgeError(
      "calibration_mismatch",
      `Invalid rawLogit (${String(span.rawLogit)}) or calibratedProb (${String(span.calibratedProb)})`
    )
  }
  const trimmedLabel = typeof span.label === "string" ? span.label.trim() : ""
  if (!trimmedLabel || span.label.length > 256 || !Array.isArray(span.conformalSet)) {
    throw makeBridgeError(
      "invalid_conformal_set",
      "Invalid label or conformalSet on ModularSpanBridgeV1"
    )
  }
  const seen = new Set<string>()
  for (const item of span.conformalSet) {
    const trimmed = typeof item === "string" ? item.trim() : ""
    if (!trimmed || item.length > 256 || seen.has(item) || seen.has(trimmed)) {
      throw makeBridgeError(
        "invalid_conformal_set",
        `Invalid or duplicate conformalSet entry "${String(item)}"`
      )
    }
    seen.add(item)
    seen.add(trimmed)
  }
  if (span.calibratedProb >= 0.5 && !seen.has(span.label) && !seen.has(trimmedLabel)) {
    throw makeBridgeError(
      "invalid_conformal_set",
      `conformalSet must include predicted label "${span.label}" when calibratedProb >= 0.5`
    )
  }
  return decodeModularSpanBridgeSync(span)
}

/**
 * Verifies `span.sourceSha256`, `[startByte, endByte)` bounds, and UTF-8 scalar boundaries
 * against `source` (`LF`-normalized), returning a copy of the exact UTF-8 byte slice.
 */
export const verifyModularByteSpanAgainstSource = (
  span: ModularSpanBridgeV1,
  source: string | Uint8Array
): Uint8Array => {
  const decoded = assertValidWireSpanFields(span)
  const bytes = toCanonicalBytes(source)
  const actualSha = sha256Hex(bytes)
  if (actualSha !== decoded.sourceSha256) {
    throw makeBridgeError(
      "sha256_mismatch",
      `sourceSha256 mismatch: span expects ${decoded.sourceSha256}, source hashed to ${actualSha}`
    )
  }
  if (decoded.endByte > bytes.byteLength) {
    throw makeBridgeError(
      "out_of_bounds",
      `endByte ${decoded.endByte} exceeds source UTF-8 byteLength ${bytes.byteLength}`
    )
  }
  if (!isUtf8CodepointBoundary(bytes, decoded.startByte)) {
    throw makeBridgeError(
      "invalid_utf8_boundary",
      `startByte ${decoded.startByte} splits a multibyte UTF-8 codepoint`
    )
  }
  if (!isUtf8CodepointBoundary(bytes, decoded.endByte)) {
    throw makeBridgeError(
      "invalid_utf8_boundary",
      `endByte ${decoded.endByte} splits a multibyte UTF-8 codepoint`
    )
  }
  return bytes.slice(decoded.startByte, decoded.endByte)
}

/**
 * Verifies `span` against `source` and decodes the exact UTF-8 slice into a JS string.
 * Uses fatal UTF-8 decoding when `source` is a `string` (or `options.fatalUtf8 === true`),
 * and allows raw byte replacement only when `source` is binary-adjacent `Uint8Array` and
 * `options.fatalUtf8 === false`.
 */
export const sliceModularByteSpan = (
  span: ModularSpanBridgeV1,
  source: string | Uint8Array,
  options?: { readonly fatalUtf8?: boolean | undefined }
): string => {
  const slice = verifyModularByteSpanAgainstSource(span, source)
  const fatal = options?.fatalUtf8 ?? typeof source === "string"
  if (fatal) {
    try {
      return UTF8_FATAL_DECODER.decode(slice)
    } catch (err) {
      throw makeBridgeError(
        "invalid_utf8_boundary",
        `UTF-8 decode failed for [${span.startByte}, ${span.endByte}): ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }
  return UTF8_LOSSY_DECODER.decode(slice)
}

/**
 * Effectful wrapper around `sliceModularByteSpan` keeping failures in the typed `ModularSpanBridgeError` channel.
 */
export const sliceModularByteSpanEffect = Effect.fn("ModularSpanBridge.slice")(function* (
  span: ModularSpanBridgeV1,
  source: string | Uint8Array,
  options?: { readonly fatalUtf8?: boolean | undefined }
) {
  return yield* Effect.try({
    try: () => sliceModularByteSpan(span, source, options),
    catch: (err) =>
      err instanceof ModularSpanBridgeError
        ? err
        : makeBridgeError(
            "invalid_conformal_set",
            err instanceof Error ? err.message : String(err)
          )
  })
})

/**
 * Total, antisymmetric winner comparator over two valid `ModularSpanBridgeV1` spans:
 * returns `< 0` when `a` dominates `b`, `> 0` when `b` dominates `a`, `0` iff identical.
 */
const compareModularSpansForWinner = (
  a: ModularSpanBridgeV1,
  b: ModularSpanBridgeV1
): number =>
  b.calibratedProb - a.calibratedProb ||
  b.rawLogit - a.rawLogit ||
  a.temperature - b.temperature ||
  a.kind.localeCompare(b.kind) ||
  a.label.localeCompare(b.label) ||
  (a.cartridgeDigest ?? "").localeCompare(b.cartridgeDigest ?? "") ||
  b.endByte - b.startByte - (a.endByte - a.startByte) ||
  a.startByte - b.startByte

/**
 * Fail-closed, strictly commutative interval union across multiple cartridges (e.g. `BIO` redaction spans).
 *
 * - Refuses spans with differing `sourceSha256` so spans from distinct buffers can never be mixed.
 * - Merges overlapping or adjacent (`next.startByte <= cur.endByte`) intervals.
 * - Selects a deterministic winning span under total order (`calibratedProb` desc, `rawLogit` desc,
 *   `temperature` asc, `kind`, `label`, `cartridgeDigest`) and preserves its coherent
 *   `(winner.rawLogit, winner.temperature, winner.calibratedProb)` tuple alongside canonically
 *   sorted deduplicated `conformalSet`.
 */
export const unionModularByteSpans = (
  spans: ReadonlyArray<ModularSpanBridgeV1>,
  options?: { readonly mergeAcrossKinds?: boolean | undefined }
): ReadonlyArray<ModularSpanBridgeV1> => {
  if (spans.length === 0) return []
  const validated = spans.map((s) => assertValidWireSpanFields(s))
  const expectedSha = validated[0]!.sourceSha256
  for (const s of validated) {
    if (s.sourceSha256 !== expectedSha) {
      throw makeBridgeError(
        "sha256_mismatch",
        `Cannot union ModularSpanBridgeV1 spans across distinct sourceSha256 digests (${expectedSha} vs ${s.sourceSha256})`
      )
    }
  }

  const mergeAcrossKinds = options?.mergeAcrossKinds ?? true
  const sorted = [...validated].sort(
    (a, b) =>
      (mergeAcrossKinds ? 0 : a.kind.localeCompare(b.kind)) ||
      a.startByte - b.startByte ||
      a.endByte - b.endByte ||
      compareModularSpansForWinner(a, b)
  )

  const merged: Array<ModularSpanBridgeV1> = []
  for (const next of sorted) {
    const prev = merged[merged.length - 1]
    const sameGroup = prev !== undefined && (mergeAcrossKinds || prev.kind === next.kind)
    if (prev !== undefined && sameGroup && next.startByte <= prev.endByte) {
      const winner = compareModularSpansForWinner(prev, next) <= 0 ? prev : next
      const unionConformal = canonicalizeConformalLabels(
        [...prev.conformalSet, ...next.conformalSet],
        winner.label
      )
      if (winner.calibratedProb >= 0.5 && !unionConformal.includes(winner.label)) {
        unionConformal.unshift(winner.label)
      }
      const fallbackDigests = [prev.cartridgeDigest, next.cartridgeDigest]
        .filter((d): d is string => d !== undefined)
        .sort()
      const nextDigest = winner.cartridgeDigest ?? fallbackDigests[0]
      merged[merged.length - 1] = {
        schema: MODULAR_SPAN_BRIDGE_SCHEMA_ID,
        sourceSha256: expectedSha,
        startByte: Math.min(prev.startByte, next.startByte),
        endByte: Math.max(prev.endByte, next.endByte),
        kind: winner.kind,
        label: winner.label,
        rawLogit: winner.rawLogit,
        temperature: winner.temperature,
        calibratedProb: winner.calibratedProb,
        conformalSet: unionConformal,
        ...(nextDigest !== undefined ? { cartridgeDigest: nextDigest } : {})
      }
    } else {
      merged.push({
        ...next,
        conformalSet: canonicalizeConformalLabels(next.conformalSet, next.label)
      })
    }
  }

  return merged
}

export const unionByteSpans = unionModularByteSpans

// ============================================================================
// MM-06 (`openagents#15010`): 3-Class `openagents.executor.modular-manifest.v1`
// RFC 8785 JCS Codec & `kind:30212` Tag Binding (Coax `module-registry.coax` Lockstep)
// ============================================================================

export const MODULAR_MANIFEST_SCHEMA_ID = "openagents.executor.modular-manifest.v1" as const
export const MODULAR_MANIFEST_KIND = 30212 as const
export const MODULAR_REVOCATION_KIND = 3185 as const
export const MODULAR_MANIFEST_TOPIC_TAG = "oa:module-manifest:v1" as const
export const MODULAR_MANIFEST_ID_MAX = 64 as const
export const MODULAR_MANIFEST_VERSION_MAX = 32 as const
export const MODULAR_MIN_CONFORMANCE = 20 as const
export const MODULAR_MAX_EXACT_BYTES = 16_777_216 as const
export const MODULAR_MAX_CARTRIDGE_BYTES = 16_777_216 as const
export const MODULAR_MAX_ENGRAM_BYTES = 67_108_864 as const
export const MODULAR_MAX_NULLSPACE_RESID_PPB = 100 as const
export const MODULAR_MAX_ECE_BPS = 150 as const
export const MODULAR_MAX_HIGH_EFFORT_RO_BPS = 2_500 as const
export const MODULAR_JSON_MAX_BYTES = 65_536 as const

export const MODULAR_KEYS_EXACT = [
  "btmh_sha256",
  "compiler_hash",
  "conformance_passed",
  "conformance_total",
  "license_spdx",
  "module_class",
  "module_id",
  "replay_verified",
  "schema",
  "version",
  "weight_bytes",
  "weight_sha256"
] as const

export const MODULAR_KEYS_CARTRIDGE = [
  "bpe_sha256",
  "btmh_sha256",
  "ece_bps",
  "exposure_ledger_sha256",
  "high_effort_ro_bps",
  "license_spdx",
  "loco_ci95_lower_bps",
  "module_class",
  "module_id",
  "nullspace_resid_ppb",
  "parent_trunk_sha256",
  "restraint_spurious",
  "retained_drop_bps",
  "schema",
  "teacher_fence_clean",
  "version",
  "weight_bytes",
  "weight_sha256"
] as const

export const MODULAR_KEYS_ENGRAM = [
  "bpe_sha256",
  "btmh_sha256",
  "cross_cand_bleed_ppb",
  "exposure_ledger_sha256",
  "license_spdx",
  "module_class",
  "module_id",
  "recall_or_bpb_lift_bps",
  "schema",
  "version",
  "weight_bytes",
  "weight_sha256"
] as const

export const ModularModuleClass = Schema.Literals([
  "exact",
  "calibrated_cartridge",
  "memory_engram"
])
export type ModularModuleClass = typeof ModularModuleClass.Type

export const ModularLicenseSpdx = Schema.Literals(["Apache-2.0", "MIT"])
export type ModularLicenseSpdx = typeof ModularLicenseSpdx.Type

export type ModularManifestStatus =
  | "ok"
  | "bad_kind"
  | "bad_author"
  | "bad_schema"
  | "bad_d_tag"
  | "bad_size"
  | "digest_mismatch"
  | "conformance_failed"
  | "replay_failed"
  | "capacity"
  | "bad_class"
  | "bad_btmh"
  | "bad_module_id"
  | "bad_tags"
  | "bad_trunk_pin"
  | "bad_bpe_pin"
  | "bad_exposure_seal"
  | "bad_license"
  | "teacher_fence_failed"
  | "nullspace_exceeded"
  | "calibration_failed"
  | "quarantine_failed"
  | "bleed_detected"
  | "insufficient_lift"
  | "revoked"
  | "bad_blob"

export class ModularManifestWireError extends Schema.TaggedError<ModularManifestWireError>()(
  "ModularManifestWireError",
  {
    status: Schema.String,
    message: Schema.String
  }
) {}
const NonZeroSha256LowerHex = Sha256LowerHex.check(
  Schema.makeFilter((hex) =>
    hex === "0".repeat(64) ? "Expected non-zero lowercase 64-hex SHA-256 digest" : undefined
  )
)

const makeClosedManifestSchema = <S extends Schema.Top>(
  allowedKeys: ReadonlyArray<string>,
  baseStruct: S
) => {
  const keySet = new Set(allowedKeys)
  const validatedStruct = baseStruct.check(
    Schema.makeFilter((val) => {
      try {
        validateModularManifest(val)
        return undefined
      } catch (err) {
        return err instanceof Error ? err.message : String(err)
      }
    })
  )
  return Schema.Unknown.check(
    Schema.makeFilter((u) => {
      if (typeof u !== "object" || u === null || Array.isArray(u)) {
        return "Expected modular manifest JSON object"
      }
      const proto = Object.getPrototypeOf(u)
      if (proto !== Object.prototype && proto !== null) {
        return "Modular manifest must be a plain JSON object"
      }
      const ownKeys = Object.keys(u)
      for (const k of ownKeys) {
        if (!keySet.has(k)) return `Unexpected modular manifest key "${k}"`
      }
      if (
        ownKeys.length !== allowedKeys.length ||
        Object.getOwnPropertyNames(u).length !== allowedKeys.length ||
        Object.getOwnPropertySymbols(u).length !== 0
      ) {
        return `Expected ${allowedKeys.length} closed own keys`
      }
      return undefined
    })
  ).pipe(
    Schema.decodeTo(validatedStruct, {
      decode: SchemaGetter.passthrough({ strict: false }),
      encode: SchemaGetter.passthrough({ strict: false })
    })
  )
}

const ExactModularManifestBase = Schema.Struct({
  btmh_sha256: NonZeroSha256LowerHex,
  compiler_hash: NonZeroSha256LowerHex,
  conformance_passed: NonNegativeSafeInt,
  conformance_total: NonNegativeSafeInt,
  license_spdx: ModularLicenseSpdx,
  module_class: Schema.Literal("exact"),
  module_id: Schema.String,
  replay_verified: Schema.Literal(true),
  schema: Schema.Literal(MODULAR_MANIFEST_SCHEMA_ID),
  version: Schema.String,
  weight_bytes: NonNegativeSafeInt,
  weight_sha256: NonZeroSha256LowerHex
})
export const ExactModularManifestV1 = makeClosedManifestSchema(
  MODULAR_KEYS_EXACT,
  ExactModularManifestBase
)
export interface ExactModularManifestV1
  extends Schema.Schema.Type<typeof ExactModularManifestBase> {}

const CalibratedCartridgeManifestBase = Schema.Struct({
  bpe_sha256: NonZeroSha256LowerHex,
  btmh_sha256: NonZeroSha256LowerHex,
  ece_bps: NonNegativeSafeInt,
  exposure_ledger_sha256: NonZeroSha256LowerHex,
  high_effort_ro_bps: NonNegativeSafeInt,
  license_spdx: ModularLicenseSpdx,
  loco_ci95_lower_bps: NonNegativeSafeInt,
  module_class: Schema.Literal("calibrated_cartridge"),
  module_id: Schema.String,
  nullspace_resid_ppb: NonNegativeSafeInt,
  parent_trunk_sha256: NonZeroSha256LowerHex,
  restraint_spurious: Schema.Literal(0),
  retained_drop_bps: Schema.Literal(0),
  schema: Schema.Literal(MODULAR_MANIFEST_SCHEMA_ID),
  teacher_fence_clean: Schema.Literal(true),
  version: Schema.String,
  weight_bytes: NonNegativeSafeInt,
  weight_sha256: NonZeroSha256LowerHex
})
export const CalibratedCartridgeManifestV1 = makeClosedManifestSchema(
  MODULAR_KEYS_CARTRIDGE,
  CalibratedCartridgeManifestBase
)
export interface CalibratedCartridgeManifestV1
  extends Schema.Schema.Type<typeof CalibratedCartridgeManifestBase> {}

const MemoryEngramManifestBase = Schema.Struct({
  bpe_sha256: NonZeroSha256LowerHex,
  btmh_sha256: NonZeroSha256LowerHex,
  cross_cand_bleed_ppb: Schema.Literal(0),
  exposure_ledger_sha256: NonZeroSha256LowerHex,
  license_spdx: ModularLicenseSpdx,
  module_class: Schema.Literal("memory_engram"),
  module_id: Schema.String,
  recall_or_bpb_lift_bps: NonNegativeSafeInt,
  schema: Schema.Literal(MODULAR_MANIFEST_SCHEMA_ID),
  version: Schema.String,
  weight_bytes: NonNegativeSafeInt,
  weight_sha256: NonZeroSha256LowerHex
})
export const MemoryEngramManifestV1 = makeClosedManifestSchema(
  MODULAR_KEYS_ENGRAM,
  MemoryEngramManifestBase
)
export interface MemoryEngramManifestV1
  extends Schema.Schema.Type<typeof MemoryEngramManifestBase> {}

export const ModularManifestV1 = Schema.Union([
  ExactModularManifestV1,
  CalibratedCartridgeManifestV1,
  MemoryEngramManifestV1
]).check(
  Schema.makeFilter((val) => {
    try {
      validateModularManifest(val)
      return undefined
    } catch (err) {
      return err instanceof Error ? err.message : String(err)
    }
  })
)
export type ModularManifestV1 =
  | ExactModularManifestV1
  | CalibratedCartridgeManifestV1
  | MemoryEngramManifestV1

const MODULAR_SECRET_PREFIXES = ["lnbc", "lntb", "lnsb", "nsec1", "xprv", "tprv"] as const
const EXW_SECRET_PREFIXES = ["lnbc", "lntb", "lnsb", "lnbcrt", "nsec1", "xprv", "tprv"] as const
const MODULAR_MODULE_ID_RE = /^[a-z0-9][a-z0-9._:-]*$/
const MODULAR_VERSION_RE = /^[a-z0-9][a-z0-9._-]*$/

const makeModularError = (
  status: ModularManifestStatus,
  message: string
): ModularManifestWireError => new ModularManifestWireError({ status, message })

const isNonZeroHex64Local = (val: unknown): val is string =>
  typeof val === "string" && HEX64_RE.test(val) && val !== "0".repeat(64)

const isSafeCoaxInt = (val: unknown): val is number =>
  typeof val === "number" &&
  !Object.is(val, -0) &&
  Number.isSafeInteger(val) &&
  val >= -Number.MAX_SAFE_INTEGER &&
  val <= Number.MAX_SAFE_INTEGER

/** Exact parity with Coax `ma_module_id_ok` (`vendor/psionic/psionic/lib/peer/module-author.coax`). */
export function isValidModularModuleId(id: string): boolean {
  if (typeof id !== "string" || id.length < 1 || id.length > MODULAR_MANIFEST_ID_MAX) {
    return false
  }
  if (!MODULAR_MODULE_ID_RE.test(id)) {
    return false
  }
  for (const prefix of MODULAR_SECRET_PREFIXES) {
    if (id.startsWith(prefix)) return false
  }
  return true
}

/** Exact parity with Coax `exw_check_id(s, 32)` (`vendor/psionic/psionic/lib/executor-wire.coax`). */
export function isValidModularVersion(version: string): boolean {
  if (
    typeof version !== "string" ||
    version.length < 1 ||
    version.length > MODULAR_MANIFEST_VERSION_MAX
  ) {
    return false
  }
  if (!MODULAR_VERSION_RE.test(version)) {
    return false
  }
  for (const prefix of EXW_SECRET_PREFIXES) {
    if (version.startsWith(prefix)) return false
  }
  return true
}
function assertClosedKeySet(
  record: Readonly<Record<string, unknown>>,
  expectedSortedKeys: ReadonlyArray<string>
): void {
  const actualKeys = Object.keys(record)
  if (
    actualKeys.length !== expectedSortedKeys.length ||
    Object.getOwnPropertyNames(record).length !== expectedSortedKeys.length ||
    Object.getOwnPropertySymbols(record).length !== 0
  ) {
    throw makeModularError(
      "bad_schema",
      `Expected ${expectedSortedKeys.length} closed keys, got ${actualKeys.length}.`
    )
  }
  const expectedSet = new Set(expectedSortedKeys)
  for (const key of actualKeys) {
    if (!expectedSet.has(key)) {
      throw makeModularError("bad_schema", `Unexpected field "${key}" in modular manifest.`)
    }
  }
}

const assertStringField = (rec: Readonly<Record<string, unknown>>, key: string): string => {
  const v = rec[key]
  if (typeof v !== "string" || v.includes("\u0000")) {
    throw makeModularError("bad_schema", `Field "${key}" must be a UTF-8 string without NUL.`)
  }
  assertValidUtf16Surrogates(v)
  return v
}

const assertIntField = (rec: Readonly<Record<string, unknown>>, key: string): number => {
  const v = rec[key]
  if (!isSafeCoaxInt(v)) {
    throw makeModularError("bad_schema", `Field "${key}" must be an integer within safe bounds.`)
  }
  return v
}

const assertBoolField = (rec: Readonly<Record<string, unknown>>, key: string): boolean => {
  const v = rec[key]
  if (typeof v !== "boolean") {
    throw makeModularError("bad_schema", `Field "${key}" must be a boolean.`)
  }
  return v
}

/**
 * Validates any candidate object against Coax `mr_validate_modular_manifest` + `mv_admit_modular_spec`
 * across all 3 closed classes (`"exact"` [12 keys], `"calibrated_cartridge"` [18 keys], `"memory_engram"` [12 keys]).
 */
const EXW_FORBIDDEN_KEYS = new Set([
  "invoice",
  "bolt11",
  "preimage",
  "private_key",
  "nsec",
  "mnemonic"
])

export function validateModularManifest(input: unknown): ModularManifestV1 {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw makeModularError("bad_schema", "Modular manifest must be a JSON object.")
  }
  const proto = Object.getPrototypeOf(input)
  if (proto !== Object.prototype && proto !== null) {
    throw makeModularError("bad_schema", "Modular manifest must be a plain JSON object.")
  }
  const rec = input as Readonly<Record<string, unknown>>
  for (const k of Object.keys(rec)) {
    if (EXW_FORBIDDEN_KEYS.has(k)) {
      throw makeModularError("bad_schema", `Forbidden secret key "${k}" in modular manifest.`)
    }
  }
  if (rec.schema !== MODULAR_MANIFEST_SCHEMA_ID) {
    throw makeModularError(
      "bad_schema",
      `Expected schema === "${MODULAR_MANIFEST_SCHEMA_ID}".`
    )
  }
  const cls = rec.module_class
  if (cls !== "exact" && cls !== "calibrated_cartridge" && cls !== "memory_engram") {
    throw makeModularError("bad_class", `Unsupported module_class "${String(cls)}".`)
  }
  if (cls === "exact") {
    assertClosedKeySet(rec, MODULAR_KEYS_EXACT)
  } else if (cls === "calibrated_cartridge") {
    assertClosedKeySet(rec, MODULAR_KEYS_CARTRIDGE)
  } else {
    assertClosedKeySet(rec, MODULAR_KEYS_ENGRAM)
  }

  const module_id = assertStringField(rec, "module_id")
  const version = assertStringField(rec, "version")
  const licenseRaw = assertStringField(rec, "license_spdx")
  const weight_bytes = assertIntField(rec, "weight_bytes")
  const weight_sha256 = assertStringField(rec, "weight_sha256")
  const btmh_sha256 = assertStringField(rec, "btmh_sha256")

  if (cls === "exact") {
    const compiler_hash = assertStringField(rec, "compiler_hash")
    const conformance_passed = assertIntField(rec, "conformance_passed")
    const conformance_total = assertIntField(rec, "conformance_total")
    const replay_verified = assertBoolField(rec, "replay_verified")
    if (!isValidModularModuleId(module_id)) throw makeModularError("bad_module_id", "Invalid module_id.")
    if (!isValidModularVersion(version)) throw makeModularError("bad_schema", "Invalid version.")
    if (!isNonZeroHex64Local(btmh_sha256)) throw makeModularError("bad_btmh", "Invalid btmh_sha256.")
    if (weight_bytes < 1 || weight_bytes > MODULAR_MAX_EXACT_BYTES) {
      throw makeModularError("bad_size", "Exact module weight_bytes out of 1..16777216.")
    }
    if (!isNonZeroHex64Local(weight_sha256) || !isNonZeroHex64Local(compiler_hash)) {
      throw makeModularError("digest_mismatch", "Invalid weight_sha256 or compiler_hash.")
    }
    if (licenseRaw !== "Apache-2.0" && licenseRaw !== "MIT") {
      throw makeModularError("bad_license", "Disallowed SPDX license.")
    }
    if (
      conformance_total < MODULAR_MIN_CONFORMANCE ||
      conformance_passed !== conformance_total
    ) {
      throw makeModularError("conformance_failed", "Conformance vectors failed >= 20/20 gate.")
    }
    if (!replay_verified) {
      throw makeModularError("replay_failed", "Class-E exact core requires replay_verified === true.")
    }
    return {
      btmh_sha256,
      compiler_hash,
      conformance_passed,
      conformance_total,
      license_spdx: licenseRaw,
      module_class: "exact",
      module_id,
      replay_verified: true,
      schema: MODULAR_MANIFEST_SCHEMA_ID,
      version,
      weight_bytes,
      weight_sha256
    }
  }
  return validateNeuralOrEngramManifest(rec, cls, {
    module_id,
    version,
    licenseRaw,
    weight_bytes,
    weight_sha256,
    btmh_sha256
  })
}
function validateNeuralOrEngramManifest(
  rec: Readonly<Record<string, unknown>>,
  cls: "calibrated_cartridge" | "memory_engram",
  common: {
    readonly module_id: string
    readonly version: string
    readonly licenseRaw: string
    readonly weight_bytes: number
    readonly weight_sha256: string
    readonly btmh_sha256: string
  }
): CalibratedCartridgeManifestV1 | MemoryEngramManifestV1 {
  const { module_id, version, licenseRaw, weight_bytes, weight_sha256, btmh_sha256 } = common
  if (cls === "calibrated_cartridge") {
    const parent_trunk_sha256 = assertStringField(rec, "parent_trunk_sha256")
    const bpe_sha256 = assertStringField(rec, "bpe_sha256")
    const exposure_ledger_sha256 = assertStringField(rec, "exposure_ledger_sha256")
    const teacher_fence_clean = assertBoolField(rec, "teacher_fence_clean")
    const nullspace_resid_ppb = assertIntField(rec, "nullspace_resid_ppb")
    const ece_bps = assertIntField(rec, "ece_bps")
    const loco_ci95_lower_bps = assertIntField(rec, "loco_ci95_lower_bps")
    const restraint_spurious = assertIntField(rec, "restraint_spurious")
    const retained_drop_bps = assertIntField(rec, "retained_drop_bps")
    const high_effort_ro_bps = assertIntField(rec, "high_effort_ro_bps")

    if (!isValidModularModuleId(module_id)) throw makeModularError("bad_module_id", "Invalid module_id.")
    if (!isValidModularVersion(version)) throw makeModularError("bad_schema", "Invalid version.")
    if (!isNonZeroHex64Local(btmh_sha256)) throw makeModularError("bad_btmh", "Invalid btmh_sha256.")
    if (weight_bytes < 1 || weight_bytes > MODULAR_MAX_CARTRIDGE_BYTES) {
      throw makeModularError("bad_size", "ZCT1 cartridge weight_bytes out of 1..16777216.")
    }
    if (!isNonZeroHex64Local(weight_sha256)) throw makeModularError("digest_mismatch", "Invalid weight_sha256.")
    if (!isNonZeroHex64Local(parent_trunk_sha256)) throw makeModularError("bad_trunk_pin", "Invalid parent_trunk_sha256.")
    if (!isNonZeroHex64Local(bpe_sha256)) throw makeModularError("bad_bpe_pin", "Invalid bpe_sha256.")
    if (!isNonZeroHex64Local(exposure_ledger_sha256)) throw makeModularError("bad_exposure_seal", "Invalid ZLR1 seal.")
    if (licenseRaw !== "Apache-2.0" && licenseRaw !== "MIT") {
      throw makeModularError("bad_license", "Disallowed SPDX license.")
    }
    if (!teacher_fence_clean) throw makeModularError("teacher_fence_failed", "Teacher fence must be true.")
    if (nullspace_resid_ppb < 0 || nullspace_resid_ppb > MODULAR_MAX_NULLSPACE_RESID_PPB) {
      throw makeModularError("nullspace_exceeded", "Nullspace residual exceeds 100 ppb.")
    }
    if (ece_bps < 0 || ece_bps > MODULAR_MAX_ECE_BPS) {
      throw makeModularError("calibration_failed", "ECE exceeds 150 bps (0.015).")
    }
    if (loco_ci95_lower_bps < 1) {
      throw makeModularError("insufficient_lift", "LOCO ci95_lower_bps must be >= 1.")
    }
    if (
      restraint_spurious !== 0 ||
      retained_drop_bps !== 0 ||
      high_effort_ro_bps < 0 ||
      high_effort_ro_bps > MODULAR_MAX_HIGH_EFFORT_RO_BPS
    ) {
      throw makeModularError("quarantine_failed", "StackQuarantineGate restraint/drop/effort failed.")
    }
    return {
      bpe_sha256,
      btmh_sha256,
      ece_bps,
      exposure_ledger_sha256,
      high_effort_ro_bps,
      license_spdx: licenseRaw,
      loco_ci95_lower_bps,
      module_class: "calibrated_cartridge",
      module_id,
      nullspace_resid_ppb,
      parent_trunk_sha256,
      restraint_spurious: 0,
      retained_drop_bps: 0,
      schema: MODULAR_MANIFEST_SCHEMA_ID,
      teacher_fence_clean: true,
      version,
      weight_bytes,
      weight_sha256
    }
  }

  const bpe_sha256 = assertStringField(rec, "bpe_sha256")
  const exposure_ledger_sha256 = assertStringField(rec, "exposure_ledger_sha256")
  const cross_cand_bleed_ppb = assertIntField(rec, "cross_cand_bleed_ppb")
  const recall_or_bpb_lift_bps = assertIntField(rec, "recall_or_bpb_lift_bps")

  if (!isValidModularModuleId(module_id)) throw makeModularError("bad_module_id", "Invalid module_id.")
  if (!isValidModularVersion(version)) throw makeModularError("bad_schema", "Invalid version.")
  if (!isNonZeroHex64Local(btmh_sha256)) throw makeModularError("bad_btmh", "Invalid btmh_sha256.")
  if (weight_bytes < 1 || weight_bytes > MODULAR_MAX_ENGRAM_BYTES) {
    throw makeModularError("bad_size", "ZEG1 engram weight_bytes out of 1..67108864.")
  }
  if (!isNonZeroHex64Local(weight_sha256)) throw makeModularError("digest_mismatch", "Invalid weight_sha256.")
  if (!isNonZeroHex64Local(bpe_sha256)) throw makeModularError("bad_bpe_pin", "Invalid bpe_sha256.")
  if (!isNonZeroHex64Local(exposure_ledger_sha256)) throw makeModularError("bad_exposure_seal", "Invalid ZLR1 seal.")
  if (licenseRaw !== "Apache-2.0" && licenseRaw !== "MIT") {
    throw makeModularError("bad_license", "Disallowed SPDX license.")
  }
  if (cross_cand_bleed_ppb !== 0) {
    throw makeModularError("bleed_detected", "ZEG1 cross_cand_bleed_ppb must be 0.")
  }
  if (recall_or_bpb_lift_bps < 1) {
    throw makeModularError("insufficient_lift", "ZEG1 recall_or_bpb_lift_bps must be >= 1.")
  }
  return {
    bpe_sha256,
    btmh_sha256,
    cross_cand_bleed_ppb: 0,
    exposure_ledger_sha256,
    license_spdx: licenseRaw,
    module_class: "memory_engram",
    module_id,
    recall_or_bpb_lift_bps,
    schema: MODULAR_MANIFEST_SCHEMA_ID,
    version,
    weight_bytes,
    weight_sha256
  }
}
const MODULAR_MAX_SAFE_BIGINT = 9_007_199_254_740_991n
const MODULAR_INT_TOKEN_RE = /^-?(?:0|[1-9]\d*)$/
const MODULAR_JSON_NUM_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/

function parseStrictModularJsonObject(rawJson: string): Readonly<Record<string, unknown>> {
  if (typeof rawJson !== "string" || rawJson.length === 0) {
    throw makeModularError("bad_schema", "Manifest JSON must be a non-empty string.")
  }
  if (utf8Encode(rawJson).byteLength > MODULAR_JSON_MAX_BYTES) {
    throw makeModularError("bad_schema", "Manifest JSON exceeds 65536-byte EXW_JSON_MAX limit.")
  }
  if (rawJson.includes("\u0000")) {
    throw makeModularError("bad_schema", "NUL byte forbidden in manifest JSON.")
  }
  assertValidUtf16Surrogates(rawJson)

  const skipWs = (at: number): number => {
    let p = at
    while (p < rawJson.length) {
      const c = rawJson.charCodeAt(p)
      if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) break
      p += 1
    }
    return p
  }

  const readStringLiteral = (
    at: number
  ): { readonly value: string; readonly rawSlice: string; readonly end: number } => {
    let p = at + 1
    while (p < rawJson.length) {
      const c = rawJson.charCodeAt(p)
      if (c < 0x20) throw makeModularError("bad_schema", "Unescaped control char in JSON string.")
      if (c === 0x22) {
        const rawSlice = rawJson.slice(at + 1, p)
        const token = rawJson.slice(at, p + 1)
        const parsed = JSON.parse(token) as string
        if (parsed.includes("\u0000")) {
          throw makeModularError("bad_schema", "Escaped NUL byte forbidden in JSON string.")
        }
        assertValidUtf16Surrogates(parsed)
        return { value: parsed, rawSlice, end: p + 1 }
      }
      if (c === 0x5c) {
        p += 2
        continue
      }
      p += 1
    }
    throw makeModularError("bad_schema", "Unterminated JSON string literal.")
  }

  let cursor = skipWs(0)
  if (rawJson[cursor] !== "{") {
    throw makeModularError("bad_schema", "Manifest root must be a JSON object.")
  }
  cursor = skipWs(cursor + 1)
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>
  if (rawJson[cursor] === "}") {
    cursor = skipWs(cursor + 1)
    if (cursor !== rawJson.length) throw makeModularError("bad_schema", "Trailing JSON tokens.")
    return out
  }

  const seenKeys = new Set<string>()
  while (cursor < rawJson.length) {
    if (rawJson[cursor] !== '"') throw makeModularError("bad_schema", "Expected JSON object key.")
    const keyTok = readStringLiteral(cursor)
    if (keyTok.rawSlice !== keyTok.value) {
      throw makeModularError("bad_schema", `Escaped JSON object key "${keyTok.rawSlice}" forbidden.`)
    }
    if (keyTok.value === "__proto__") {
      throw makeModularError("bad_schema", 'Forbidden JSON key "__proto__" in modular manifest.')
    }
    if (seenKeys.has(keyTok.value)) {
      throw makeModularError("bad_schema", `Duplicate JSON key "${keyTok.value}".`)
    }
    seenKeys.add(keyTok.value)
    cursor = skipWs(keyTok.end)
    if (rawJson[cursor] !== ":") throw makeModularError("bad_schema", "Expected ':' after key.")
    cursor = skipWs(cursor + 1)

    const ch = rawJson[cursor]
    if (ch === '"') {
      const strTok = readStringLiteral(cursor)
      out[keyTok.value] = strTok.value
      cursor = strTok.end
    } else if (rawJson.startsWith("true", cursor)) {
      out[keyTok.value] = true
      cursor += 4
    } else if (rawJson.startsWith("false", cursor)) {
      out[keyTok.value] = false
      cursor += 5
    } else if (rawJson.startsWith("null", cursor)) {
      out[keyTok.value] = null
      cursor += 4
    } else if (ch === "-" || (ch !== undefined && ch >= "0" && ch <= "9")) {
      let endNum = cursor
      while (endNum < rawJson.length && !/[\s,}\]]/.test(rawJson[endNum]!)) endNum += 1
      const numRaw = rawJson.slice(cursor, endNum)
      if (!MODULAR_JSON_NUM_RE.test(numRaw)) {
        throw makeModularError("bad_schema", `Invalid JSON number "${numRaw}".`)
      }
      if (numRaw === "-0" || !MODULAR_INT_TOKEN_RE.test(numRaw)) {
        out[keyTok.value] = { __invalidIntToken: numRaw }
      } else {
        const big = BigInt(numRaw)
        out[keyTok.value] =
          big < -MODULAR_MAX_SAFE_BIGINT || big > MODULAR_MAX_SAFE_BIGINT
            ? { __overflowIntToken: numRaw }
            : Number(big)
      }
      cursor = endNum
    } else {
      throw makeModularError("bad_schema", `Unsupported JSON value for key "${keyTok.value}".`)
    }

    cursor = skipWs(cursor)
    if (rawJson[cursor] === ",") {
      cursor = skipWs(cursor + 1)
      if (rawJson[cursor] === "}") throw makeModularError("bad_schema", "Trailing comma.")
      continue
    }
    if (rawJson[cursor] === "}") {
      cursor = skipWs(cursor + 1)
      if (cursor !== rawJson.length) throw makeModularError("bad_schema", "Trailing JSON tokens.")
      return out
    }
    throw makeModularError("bad_schema", "Expected ',' or '}' in JSON object.")
  }
  throw makeModularError("bad_schema", "Unterminated JSON object.")
}
function serializeJcsString(s: string): string {
  return JSON.stringify(s)
}

/**
 * Encodes a validated `ModularManifestV1` into canonical RFC 8785 JCS compact JSON with
 * exact lexicographically sorted closed key order matching Coax `mr_write_modular_manifest`.
 */
export function encodeModularManifestJcs(manifest: ModularManifestV1): string {
  const valid = validateModularManifest(manifest)
  const keys: ReadonlyArray<string> =
    valid.module_class === "exact"
      ? MODULAR_KEYS_EXACT
      : valid.module_class === "calibrated_cartridge"
        ? MODULAR_KEYS_CARTRIDGE
        : MODULAR_KEYS_ENGRAM
  const rec = valid as unknown as Readonly<Record<string, string | number | boolean>>
  const pairs: Array<string> = []
  for (const key of keys) {
    const val = rec[key]
    if (typeof val === "string") {
      pairs.push(`${serializeJcsString(key)}:${serializeJcsString(val)}`)
    } else if (typeof val === "number") {
      pairs.push(`${serializeJcsString(key)}:${String(val)}`)
    } else if (typeof val === "boolean") {
      pairs.push(`${serializeJcsString(key)}:${val ? "true" : "false"}`)
    }
  }
  return `{${pairs.join(",")}}`
}

/**
 * Decodes and validates an `openagents.executor.modular-manifest.v1` JSON string with
 * full Coax `mr_read_modular_manifest` duplicate-key, integer-overflow, and closed-keyset parity.
 */
export function decodeModularManifestJcs(contentJson: string): ModularManifestV1 {
  let parsedRoot: unknown
  try {
    parsedRoot = parseStrictModularJsonObject(contentJson)
  } catch (err) {
    if (err instanceof ModularManifestWireError) throw err
    throw makeModularError("bad_schema", err instanceof Error ? err.message : String(err))
  }
  return validateModularManifest(parsedRoot)
}

export const decodeModularManifestEffect = Effect.fn("ModularManifest.decode")(function* (
  input: unknown
) {
  return yield* Effect.try({
    try: () =>
      typeof input === "string" ? decodeModularManifestJcs(input) : validateModularManifest(input),
    catch: (err) =>
      err instanceof ModularManifestWireError
        ? err
        : makeModularError("bad_schema", err instanceof Error ? err.message : String(err))
  })
})

/**
 * Builds the canonical Nostr `kind:30212` 5-tag array matching Coax `mr_build_modular_tags`:
 * `[["d", module_id], ["t", "oa:module-manifest:v1"], ["class", module_class], ["x", weight_sha256], ["btmh", btmh_sha256]]`.
 */
export function buildModularKind30212Tags(
  manifest: ModularManifestV1
): ReadonlyArray<readonly [string, string]> {
  const valid = validateModularManifest(manifest)
  return [
    ["d", valid.module_id],
    ["t", MODULAR_MANIFEST_TOPIC_TAG],
    ["class", valid.module_class],
    ["x", valid.weight_sha256],
    ["btmh", valid.btmh_sha256]
  ]
}

export function encodeModularKind30212TagsJson(manifest: ModularManifestV1): string {
  return JSON.stringify(buildModularKind30212Tags(manifest))
}

const DUP_OR_BAD_TAG = Symbol("modular.dup_or_bad_tag")
const MODULAR_TAGS_MAX_JV_NODES = 256
const MODULAR_TAGS_MAX_JV_DEPTH = 64

function hasInvalidTagUtf16OrNul(text: string): boolean {
  if (text.includes("\u0000")) return true
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0
      if (next < 0xdc00 || next > 0xdfff) return true
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

function validateRawTagsJsonCoaxLimits(raw: string): void {
  const skip = (at: number): number => {
    let p = at
    while (p < raw.length) {
      const c = raw.charCodeAt(p)
      if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) break
      p += 1
    }
    return p
  }
  const stack: Array<"arr" | "obj"> = []
  let expectKey = false
  let nodes = 0
  let i = skip(0)
  while (i < raw.length) {
    const ch = raw[i]!
    if (ch === "{" || ch === "[") {
      nodes += 1
      if (nodes > MODULAR_TAGS_MAX_JV_NODES || stack.length >= MODULAR_TAGS_MAX_JV_DEPTH) {
        throw makeModularError("bad_tags", "Tags JSON exceeds Coax 256-node or 64-depth bound.")
      }
      const close = ch === "{" ? "}" : "]"
      const next = skip(i + 1)
      if (raw[next] === close) {
        expectKey = false
        i = skip(next + 1)
      } else {
        stack.push(ch === "{" ? "obj" : "arr")
        expectKey = ch === "{"
        i = next
      }
    } else if (ch === "}" || ch === "]") {
      stack.pop()
      expectKey = false
      i = skip(i + 1)
    } else if (ch === ",") {
      expectKey = stack[stack.length - 1] === "obj"
      i = skip(i + 1)
    } else if (ch === ":") {
      expectKey = false
      i = skip(i + 1)
    } else if (ch === '"') {
      let end = i + 1
      while (end < raw.length && raw[end] !== '"') {
        end += raw[end] === "\\" ? 2 : 1
      }
      const unescaped = JSON.parse(raw.slice(i, end + 1)) as string
      if (hasInvalidTagUtf16OrNul(unescaped)) {
        throw makeModularError("bad_tags", "NUL or unpaired UTF-16 surrogate in tags JSON.")
      }
      if (!expectKey) {
        nodes += 1
        if (nodes > MODULAR_TAGS_MAX_JV_NODES) {
          throw makeModularError("bad_tags", "Tags JSON exceeds Coax 256-node bound.")
        }
      }
      i = skip(end + 1)
    } else {
      nodes += 1
      if (nodes > MODULAR_TAGS_MAX_JV_NODES) {
        throw makeModularError("bad_tags", "Tags JSON exceeds Coax 256-node bound.")
      }
      while (i < raw.length && !/[\s,}\]]/.test(raw[i]!)) i += 1
      i = skip(i)
    }
  }
}

function validateParsedTagsAstLimits(root: unknown): void {
  let nodes = 0
  const walk = (val: unknown, depth: number): void => {
    nodes += 1
    if (nodes > MODULAR_TAGS_MAX_JV_NODES) {
      throw makeModularError("bad_tags", "Tags exceed Coax 256-node bound.")
    }
    if (typeof val === "string") {
      if (hasInvalidTagUtf16OrNul(val)) {
        throw makeModularError("bad_tags", "NUL or unpaired UTF-16 surrogate in tags.")
      }
      return
    }
    if (Array.isArray(val)) {
      if (depth >= MODULAR_TAGS_MAX_JV_DEPTH) {
        throw makeModularError("bad_tags", "Tags exceed Coax 64-depth bound.")
      }
      for (const item of val) walk(item, depth + 1)
      return
    }
    if (typeof val === "object" && val !== null) {
      if (depth >= MODULAR_TAGS_MAX_JV_DEPTH) {
        throw makeModularError("bad_tags", "Tags exceed Coax 64-depth bound.")
      }
      for (const [k, v] of Object.entries(val)) {
        if (hasInvalidTagUtf16OrNul(k)) {
          throw makeModularError("bad_tags", "NUL or unpaired UTF-16 surrogate in tag key.")
        }
        walk(v, depth + 1)
      }
    }
  }
  walk(root, 0)
}

function findUniqueStringTag(
  tags: ReadonlyArray<unknown>,
  key: string
): string | null | typeof DUP_OR_BAD_TAG {
  let found: string | null = null
  for (const row of tags) {
    if (!Array.isArray(row) || row.length < 2) continue
    if (row[0] === key) {
      if (found !== null || typeof row[1] !== "string") return DUP_OR_BAD_TAG
      found = row[1]
    }
  }
  return found
}

/**
 * Full Nostr `kind:30212` event manifest + tag pin validator matching Coax `mr_read_modular_manifest`.
 */
export function decodeModularManifestEvent(input: {
  readonly kind: number
  readonly pubkey: string
  readonly tags: ReadonlyArray<ReadonlyArray<string>> | string
  readonly content: string
}): ModularManifestV1 {
  if (input.kind !== MODULAR_MANIFEST_KIND) {
    throw makeModularError("bad_kind", `Expected kind:${MODULAR_MANIFEST_KIND}, got ${input.kind}.`)
  }
  if (!isNonZeroHex64Local(input.pubkey)) {
    throw makeModularError("bad_author", "Expected non-zero lowercase 64-hex author pubkey.")
  }
  const manifest = decodeModularManifestJcs(input.content)

  let parsedTags: unknown
  if (typeof input.tags === "string") {
    if (utf8Encode(input.tags).byteLength > MODULAR_JSON_MAX_BYTES || hasInvalidTagUtf16OrNul(input.tags)) {
      throw makeModularError("bad_tags", "Invalid tags JSON.")
    }
    try {
      parsedTags = JSON.parse(input.tags)
    } catch {
      throw makeModularError("bad_tags", "Malformed tags JSON.")
    }
    validateRawTagsJsonCoaxLimits(input.tags)
  } else {
    parsedTags = input.tags
  }
  if (!Array.isArray(parsedTags)) {
    throw makeModularError("bad_tags", "Nostr tags must be an array.")
  }
  validateParsedTagsAstLimits(parsedTags)

  const dVal = findUniqueStringTag(parsedTags, "d")
  if (dVal === null || dVal === DUP_OR_BAD_TAG || dVal !== manifest.module_id) {
    throw makeModularError("bad_d_tag", "Missing, duplicate, or mismatched d tag.")
  }
  const hasTopic = parsedTags.some(
    (row) => Array.isArray(row) && row.length >= 2 && row[0] === "t" && row[1] === MODULAR_MANIFEST_TOPIC_TAG
  )
  if (!hasTopic) {
    throw makeModularError("bad_tags", `Missing ["t", "${MODULAR_MANIFEST_TOPIC_TAG}"] tag.`)
  }
  if (findUniqueStringTag(parsedTags, "class") !== manifest.module_class) {
    throw makeModularError("bad_tags", "Missing, duplicate, or mismatched class tag.")
  }
  if (findUniqueStringTag(parsedTags, "x") !== manifest.weight_sha256) {
    throw makeModularError("bad_tags", "Missing, duplicate, or mismatched x tag.")
  }
  if (findUniqueStringTag(parsedTags, "btmh") !== manifest.btmh_sha256) {
    throw makeModularError("bad_tags", "Missing, duplicate, or mismatched btmh tag.")
  }
  return manifest
}

// ============================================================================
// Pure Browser-Safe `ZCT1` (`Class-C`) & `ZEG1` (`Class-M`) Binary Codec Core
// ============================================================================

const ZCT1_MAGIC = new Uint8Array([0x5a, 0x43, 0x54, 0x31, 0, 0, 0, 0])
const ZEG1_MAGIC = new Uint8Array([0x5a, 0x45, 0x47, 0x31, 0, 0, 0, 0])
const ZCT1_HDR_BYTES = 256
const ZEG1_HDR_BYTES = 128
const ZC_MAX_SCALE_BITS = 0x49742400
const ZC_NEG0_BITS = 0x80000000

export interface Zct1TrunkSpecCore {
  readonly vocabSize: number
  readonly dModel: number
  readonly nLayers: number
  readonly nHeads: number
  readonly nKvHeads: number
  readonly dHead: number
}

export interface VerifiedZct1CartridgeHeaderCore {
  readonly cartridgeId: string
  readonly parentTrunkSha256: string
  readonly bpeSha256: string
  readonly exposureLedgerSha256: string
  readonly licenseSpdx: "Apache-2.0" | "MIT"
  readonly dModel: number
  readonly vocabSize: number
  readonly kPrefix: number
  readonly nLoraSlices: number
  readonly headKind: number
  readonly headRows: number
  readonly tCal: number
  readonly qAlpha: number
  readonly maxReadonlyHighEffortRate: number
  readonly totalBytes: number
  readonly weightSha256: string
}

export interface VerifyZct1BlobOptionsCore {
  readonly manifest?: ModularManifestV1 | undefined
  readonly expectedWeightSha256?: string | undefined
  readonly expectedTrunkSha256?: string | undefined
  readonly expectedBpeSha256?: string | undefined
  readonly expectedExposureLedgerSha256?: string | undefined
  readonly expectedModuleId?: string | undefined
  readonly expectedLicenseSpdx?: "Apache-2.0" | "MIT" | undefined
  readonly trunkSpec?: Zct1TrunkSpecCore | undefined
  readonly maxBytes?: number | undefined
}

export interface VerifiedZeg1EngramHeaderCore {
  readonly bpeSha256: string
  readonly exposureLedgerSha256: string
  readonly nHeads: number
  readonly dEmb: number
  readonly nRows: number
  readonly moduli: ReadonlyArray<number>
  readonly payloadBytes: number
  readonly totalBytes: number
  readonly weightSha256: string
}

export interface VerifyZeg1BlobOptionsCore {
  readonly manifest?: ModularManifestV1 | undefined
  readonly expectedWeightSha256?: string | undefined
  readonly expectedBpeSha256?: string | undefined
  readonly expectedExposureLedgerSha256?: string | undefined
  readonly maxBytes?: number | undefined
}

function hasMagicBytes(blob: Uint8Array, magic: Uint8Array): boolean {
  if (blob.byteLength < magic.byteLength) return false
  for (let i = 0; i < magic.byteLength; i += 1) {
    if (blob[i] !== magic[i]) return false
  }
  return true
}

function decodeAsciiBytes(slice: Uint8Array): string {
  let out = ""
  for (let i = 0; i < slice.byteLength; i += 1) out += String.fromCharCode(slice[i]!)
  return out
}

function zcHeadLayoutCore(dModel: number, vocabSize: number, headKind: number, headRows: number) {
  const bad = { valid: false, rows1: 0, cols1: 0, rows2: 0, cols2: 0, biasCount: 0 }
  if (dModel < 4 || dModel % 2 !== 0 || vocabSize < 4) return bad
  if (headKind === 0) return headRows >= 1 && headRows <= 256 ? { valid: true, rows1: headRows, cols1: dModel, rows2: 0, cols2: 0, biasCount: headRows } : bad
  if (headKind === 1) return headRows === 4 ? { valid: true, rows1: 4, cols1: dModel, rows2: 0, cols2: 0, biasCount: 4 } : bad
  if (headKind === 2) return headRows === 7 ? { valid: true, rows1: 14, cols1: dModel, rows2: 0, cols2: 0, biasCount: 7 } : bad
  if (headKind === 3) {
    if (dModel >= 128 ? headRows !== 128 : headRows < 4 || headRows % 2 !== 0 || headRows > dModel) return bad
    return { valid: true, rows1: headRows, cols1: dModel, rows2: vocabSize, cols2: headRows, biasCount: headRows }
  }
  if (headKind === 4) return headRows >= 1 && headRows <= 512 ? { valid: true, rows1: 8 * dModel + 1, cols1: dModel, rows2: 0, cols2: 0, biasCount: 3 } : bad
  return bad
}
function zcParamOk(bits: number): boolean {
  const u = bits >>> 0
  return u !== ZC_NEG0_BITS && (u & 0x7fffffff) <= ZC_MAX_SCALE_BITS
}

function zcQ8Ok(view: DataView, blob: Uint8Array, sOff: number, cOff: number, rows: number, cols: number): boolean {
  for (let r = 0; r < rows; r += 1) {
    const sb = view.getUint32(sOff + 4 * r, true)
    if ((sb >>> 0) > ZC_MAX_SCALE_BITS) return false
    const rowBase = cOff + r * cols
    for (let c = 0; c < cols; c += 1) {
      const b = blob[rowBase + c]!
      if (b === 128 || (sb === 0 && b !== 0)) return false
    }
  }
  return true
}

function zcBasisOk(view: DataView, vOff: number, dModel: number, rank: number): boolean {
  for (let i = 0; i < dModel * rank; i += 1) {
    if (!zcParamOk(view.getUint32(vOff + 4 * i, true))) return false
  }
  let errSq = 0
  for (let c1 = 0; c1 < rank; c1 += 1) {
    for (let c2 = 0; c2 < rank; c2 += 1) {
      let dot = 0
      for (let r = 0; r < dModel; r += 1) {
        dot += view.getFloat32(vOff + 4 * (r * rank + c1), true) * view.getFloat32(vOff + 4 * (r * rank + c2), true)
      }
      const d = dot - (c1 === c2 ? 1 : 0)
      errSq += d * d
    }
  }
  return Math.sqrt(errSq) <= 1e-5
}

function assertDualHexPinCore(
  actual: string,
  expected: string | undefined,
  manifestVal: string | undefined,
  status: ModularManifestStatus,
  message: string
): void {
  if (!isNonZeroHex64Local(actual)) throw makeModularError(status, message)
  if (expected !== undefined && actual !== expected.trim().toLowerCase()) {
    throw makeModularError(status, message)
  }
  if (manifestVal !== undefined && actual !== manifestVal.trim().toLowerCase()) {
    throw makeModularError(status, message)
  }
}

export function verifyZct1BinaryCore(
  blob: Uint8Array,
  options: VerifyZct1BlobOptionsCore = {}
): VerifiedZct1CartridgeHeaderCore {
  if (options.manifest !== undefined && options.manifest.module_class !== "calibrated_cartridge") {
    throw makeModularError("bad_class", "ZCT1 requires calibrated_cartridge manifest.")
  }
  const cManifest =
    options.manifest?.module_class === "calibrated_cartridge" ? options.manifest : undefined
  const maxB = Math.min(options.maxBytes ?? MODULAR_MAX_CARTRIDGE_BYTES, MODULAR_MAX_CARTRIDGE_BYTES)
  if (blob.byteLength < 1 || blob.byteLength > maxB) throw makeModularError("bad_size", "ZCT1 size out of bounds.")
  if (cManifest && blob.byteLength !== cManifest.weight_bytes) {
    throw makeModularError("bad_blob", "ZCT1 byteLength !== manifest.weight_bytes.")
  }
  const weightSha256 = sha256Hex(blob)
  assertDualHexPinCore(
    weightSha256,
    options.expectedWeightSha256,
    cManifest?.weight_sha256,
    "digest_mismatch",
    "ZCT1 SHA-256 mismatch."
  )
  if (blob.byteLength < ZCT1_HDR_BYTES || !hasMagicBytes(blob, ZCT1_MAGIC)) {
    throw makeModularError("bad_blob", "Invalid ZCT1 magic.")
  }
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength)
  if (view.getUint32(8, true) !== 1 || view.getUint32(220, true) !== 0 || view.getBigUint64(248, true) !== BigInt(blob.byteLength)) {
    throw makeModularError("bad_blob", "Invalid ZCT1 header version/reserved/total_bytes.")
  }
  const idLen = view.getUint32(12, true)
  if (idLen < 1 || idLen > 64) throw makeModularError("bad_blob", "Invalid ZCT1 idLen.")
  for (let i = idLen; i < 64; i += 1) if (blob[16 + i] !== 0) throw makeModularError("bad_blob", "Bad ZCT1 id pad.")
  const cartridgeId = decodeAsciiBytes(blob.subarray(16, 16 + idLen))
  if (!isValidModularModuleId(cartridgeId)) throw makeModularError("bad_blob", "Invalid ZCT1 cartridgeId.")
  if (
    (options.expectedModuleId !== undefined && cartridgeId !== options.expectedModuleId) ||
    (cManifest !== undefined && cartridgeId !== cManifest.module_id)
  ) {
    throw makeModularError("bad_blob", "ZCT1 module_id mismatch.")
  }

  const parentTrunkSha256 = bytesToHex(blob.subarray(80, 112))
  const bpeSha256 = bytesToHex(blob.subarray(112, 144))
  const exposureLedgerSha256 = bytesToHex(blob.subarray(144, 176))
  assertDualHexPinCore(
    parentTrunkSha256,
    options.expectedTrunkSha256,
    cManifest?.parent_trunk_sha256,
    "bad_trunk_pin",
    "ZCT1 parent_trunk_sha256 mismatch."
  )
  assertDualHexPinCore(
    bpeSha256,
    options.expectedBpeSha256,
    cManifest?.bpe_sha256,
    "bad_bpe_pin",
    "ZCT1 bpe_sha256 mismatch."
  )
  assertDualHexPinCore(
    exposureLedgerSha256,
    options.expectedExposureLedgerSha256,
    cManifest?.exposure_ledger_sha256,
    "bad_exposure_seal",
    "ZCT1 ZLR1 seal invalid."
  )
  const licLen = view.getUint32(176, true)
  if (licLen < 1 || licLen > 16) throw makeModularError("bad_license", "Bad ZCT1 license_len.")
  for (let i = licLen; i < 16; i += 1) if (blob[180 + i] !== 0) throw makeModularError("bad_license", "Bad ZCT1 lic pad.")
  const licenseSpdx = decodeAsciiBytes(blob.subarray(180, 180 + licLen))
  if (
    (licenseSpdx !== "Apache-2.0" && licenseSpdx !== "MIT") ||
    (options.expectedLicenseSpdx !== undefined && licenseSpdx !== options.expectedLicenseSpdx) ||
    (cManifest !== undefined && licenseSpdx !== cManifest.license_spdx)
  ) {
    throw makeModularError("bad_license", "Disallowed ZCT1 license.")
  }
  return verifyZct1PayloadSections(blob, view, {
    cartridgeId,
    parentTrunkSha256,
    bpeSha256,
    exposureLedgerSha256,
    licenseSpdx,
    weightSha256,
    trunkSpec: options.trunkSpec
  })
}
function verifyZct1PayloadSections(
  blob: Uint8Array,
  view: DataView,
  h: {
    readonly cartridgeId: string
    readonly parentTrunkSha256: string
    readonly bpeSha256: string
    readonly exposureLedgerSha256: string
    readonly licenseSpdx: "Apache-2.0" | "MIT"
    readonly weightSha256: string
    readonly trunkSpec: Zct1TrunkSpecCore | undefined
  }
): VerifiedZct1CartridgeHeaderCore {
  const dModel = view.getUint32(196, true)
  const vocabSize = view.getUint32(200, true)
  const kPrefix = view.getInt32(204, true)
  const nLoraSlices = view.getInt32(208, true)
  const headKind = view.getUint32(212, true)
  const headRows = view.getInt32(216, true)
  const tCal = view.getFloat64(224, true)
  const qAlpha = view.getFloat64(232, true)
  const maxRo = view.getFloat64(240, true)
  if (h.trunkSpec && (dModel !== h.trunkSpec.dModel || vocabSize !== h.trunkSpec.vocabSize)) {
    throw makeModularError("bad_blob", "ZCT1 trunk spec mismatch.")
  }
  if (
    kPrefix < 0 || kPrefix > 16 || nLoraSlices < 0 || nLoraSlices > 24 || headKind >= 5 ||
    !Number.isFinite(tCal) || tCal < 1e-4 || tCal > 1000 ||
    !Number.isFinite(qAlpha) || qAlpha < 0 || qAlpha > 1 ||
    !Number.isFinite(maxRo) || maxRo < 0 || maxRo > 0.25
  ) {
    throw makeModularError("bad_blob", "Invalid ZCT1 dims or calibration.")
  }
  const hl = zcHeadLayoutCore(dModel, vocabSize, headKind, headRows)
  const hdrDesc = ZCT1_HDR_BYTES + 16 * nLoraSlices
  if (!hl.valid || blob.byteLength < hdrDesc) throw makeModularError("bad_blob", "Invalid ZCT1 head/desc.")
  const spec: Zct1TrunkSpecCore =
    h.trunkSpec ??
    (dModel === 768 && vocabSize === 32_768
      ? { vocabSize: 32_768, dModel: 768, nLayers: 16, nHeads: 12, nKvHeads: 2, dHead: 64 }
      : { vocabSize, dModel, nLayers: 16, nHeads: 2, nKvHeads: 1, dHead: Math.max(2, Math.floor(dModel / 2)) })
  const kvDim = spec.nKvHeads * spec.dHead
  let f32Cnt = kPrefix + hl.rows1 + hl.rows2 + hl.biasCount
  let codeCnt = kPrefix * dModel + hl.rows1 * hl.cols1 + hl.rows2 * hl.cols2
  const seen = new Set<string>()
  const slices: Array<{ readonly rank: number; readonly dOut: number }> = []
  for (let s = 0; s < nLoraSlices; s += 1) {
    const off = ZCT1_HDR_BYTES + 16 * s
    const lay = view.getInt32(off, true)
    const tgt = view.getUint32(off + 4, true)
    const rk = view.getInt32(off + 8, true)
    const rsv = view.getUint32(off + 12, true)
    const layOk = spec.nLayers === 16 ? lay >= 4 && lay <= 14 : spec.nLayers >= 3 && lay >= 1 && lay <= spec.nLayers - 2
    const rkOk = rk === 0 || ((rk === 4 || rk === 8 || rk === 16) && rk <= dModel)
    const sk = `${lay}:${tgt}`
    if (tgt >= 2 || rsv !== 0 || !layOk || !rkOk || seen.has(sk)) throw makeModularError("bad_blob", "Bad LoRA slice.")
    seen.add(sk)
    const dOut = tgt === 0 ? dModel + 2 * kvDim : dModel
    slices.push({ rank: rk, dOut })
    if (rk !== 0) {
      f32Cnt += rk + dOut + dModel * rk
      codeCnt += rk * dModel + dOut * rk
    }
  }
  const totalBytes = hdrDesc + 4 * f32Cnt + codeCnt
  if (blob.byteLength !== totalBytes) throw makeModularError("bad_blob", "ZCT1 payload size mismatch.")
  let fCur = hdrDesc
  let cCur = hdrDesc + 4 * f32Cnt
  if (!zcQ8Ok(view, blob, fCur, cCur, kPrefix, dModel)) throw makeModularError("bad_blob", "Bad prefix Q8.")
  fCur += 4 * kPrefix
  cCur += kPrefix * dModel
  for (const sl of slices) {
    if (sl.rank !== 0) {
      if (!zcQ8Ok(view, blob, fCur, cCur, sl.rank, dModel)) throw makeModularError("bad_blob", "Bad LoRA A.")
      fCur += 4 * sl.rank
      cCur += sl.rank * dModel
      if (!zcQ8Ok(view, blob, fCur, cCur, sl.dOut, sl.rank)) throw makeModularError("bad_blob", "Bad LoRA B.")
      fCur += 4 * sl.dOut
      cCur += sl.dOut * sl.rank
      if (!zcBasisOk(view, fCur, dModel, sl.rank)) throw makeModularError("bad_blob", "Bad LoRA V basis.")
      fCur += 4 * dModel * sl.rank
    }
  }
  if (!zcQ8Ok(view, blob, fCur, cCur, hl.rows1, hl.cols1) || !zcQ8Ok(view, blob, fCur + 4 * hl.rows1, cCur + hl.rows1 * hl.cols1, hl.rows2, hl.cols2)) {
    throw makeModularError("bad_blob", "Bad head Q8.")
  }
  const biasOff = fCur + 4 * (hl.rows1 + hl.rows2)
  for (let b = 0; b < hl.biasCount; b += 1) {
    if (!zcParamOk(view.getUint32(biasOff + 4 * b, true))) throw makeModularError("bad_blob", "Bad head bias.")
  }
  return {
    cartridgeId: h.cartridgeId,
    parentTrunkSha256: h.parentTrunkSha256,
    bpeSha256: h.bpeSha256,
    exposureLedgerSha256: h.exposureLedgerSha256,
    licenseSpdx: h.licenseSpdx,
    dModel,
    vocabSize,
    kPrefix,
    nLoraSlices,
    headKind,
    headRows,
    tCal,
    qAlpha,
    maxReadonlyHighEffortRate: maxRo,
    totalBytes,
    weightSha256: h.weightSha256
  }
}
export function packMinimalZct1BinaryCore(input: {
  readonly cartridgeId: string
  readonly parentTrunkSha256: string
  readonly bpeSha256: string
  readonly exposureLedgerSha256: string
  readonly licenseSpdx: "Apache-2.0" | "MIT"
  readonly trunkSpec?: Zct1TrunkSpecCore | undefined
  readonly kPrefix?: number | undefined
  readonly headKind?: 0 | 1 | 2 | 3 | 4 | undefined
  readonly headRows?: number | undefined
  readonly tCal?: number | undefined
  readonly qAlpha?: number | undefined
  readonly maxReadonlyHighEffortRate?: number | undefined
  readonly f32Payload?: ReadonlyArray<number> | undefined
  readonly s8Payload?: ReadonlyArray<number> | undefined
}): Uint8Array {
  const spec = input.trunkSpec ?? { vocabSize: 16, dModel: 8, nLayers: 4, nHeads: 2, nKvHeads: 1, dHead: 4 }
  const kPrefix = input.kPrefix ?? 2
  const headKind = input.headKind ?? 0
  const headRows = input.headRows ?? 3
  const hl = zcHeadLayoutCore(spec.dModel, spec.vocabSize, headKind, headRows)
  if (!hl.valid) throw makeModularError("bad_blob", "Invalid ZCT1 pack head layout.")
  const f32Cnt = kPrefix + hl.rows1 + hl.rows2 + hl.biasCount
  const codeCnt = kPrefix * spec.dModel + hl.rows1 * hl.cols1 + hl.rows2 * hl.cols2
  const totalBytes = ZCT1_HDR_BYTES + 4 * f32Cnt + codeCnt
  const out = new Uint8Array(totalBytes)
  const view = new DataView(out.buffer)
  out.set(ZCT1_MAGIC, 0)
  view.setUint32(8, 1, true)
  const idBytes = utf8Encode(input.cartridgeId)
  view.setUint32(12, idBytes.byteLength, true)
  out.set(idBytes, 16)
  out.set(hexToBytes(input.parentTrunkSha256.trim().toLowerCase()), 80)
  out.set(hexToBytes(input.bpeSha256.trim().toLowerCase()), 112)
  out.set(hexToBytes(input.exposureLedgerSha256.trim().toLowerCase()), 144)
  const licBytes = utf8Encode(input.licenseSpdx)
  view.setUint32(176, licBytes.byteLength, true)
  out.set(licBytes, 180)
  view.setUint32(196, spec.dModel, true)
  view.setUint32(200, spec.vocabSize, true)
  view.setInt32(204, kPrefix, true)
  view.setInt32(208, 0, true)
  view.setUint32(212, headKind, true)
  view.setInt32(216, headRows, true)
  view.setUint32(220, 0, true)
  view.setFloat64(224, input.tCal ?? 1.25, true)
  view.setFloat64(232, input.qAlpha ?? 0.002, true)
  view.setFloat64(240, input.maxReadonlyHighEffortRate ?? 0.2, true)
  view.setBigUint64(248, BigInt(totalBytes), true)
  const scaleRows = kPrefix + hl.rows1 + hl.rows2
  for (let i = 0; i < f32Cnt; i += 1) {
    const val = input.f32Payload ? (input.f32Payload[i] ?? 0) : i < scaleRows ? 0.25 : 0
    view.setFloat32(ZCT1_HDR_BYTES + 4 * i, val === 0 ? 0 : val, true)
  }
  const codeBase = ZCT1_HDR_BYTES + 4 * f32Cnt
  for (let i = 0; i < codeCnt; i += 1) {
    const c = input.s8Payload ? (input.s8Payload[i] ?? 0) : (i % 9) - 4
    out[codeBase + i] = c & 0xff
  }
  verifyZct1BinaryCore(out, {
    expectedTrunkSha256: input.parentTrunkSha256,
    expectedBpeSha256: input.bpeSha256,
    expectedExposureLedgerSha256: input.exposureLedgerSha256,
    expectedModuleId: input.cartridgeId,
    expectedLicenseSpdx: input.licenseSpdx,
    trunkSpec: spec
  })
  return out
}

function isOddPrimeCore(n: number): boolean {
  if (!Number.isSafeInteger(n) || n < 3 || n % 2 === 0) return false
  for (let d = 3; d * d <= n; d += 2) if (n % d === 0) return false
  return true
}

export function verifyZeg1BinaryCore(
  blob: Uint8Array,
  options: VerifyZeg1BlobOptionsCore = {}
): VerifiedZeg1EngramHeaderCore {
  if (options.manifest !== undefined && options.manifest.module_class !== "memory_engram") {
    throw makeModularError("bad_class", "ZEG1 requires memory_engram manifest.")
  }
  const mManifest = options.manifest?.module_class === "memory_engram" ? options.manifest : undefined
  const maxB = Math.min(options.maxBytes ?? MODULAR_MAX_ENGRAM_BYTES, MODULAR_MAX_ENGRAM_BYTES)
  if (blob.byteLength < 1 || blob.byteLength > maxB) throw makeModularError("bad_size", "ZEG1 size out of bounds.")
  if (mManifest && blob.byteLength !== mManifest.weight_bytes) {
    throw makeModularError("bad_blob", "ZEG1 byteLength !== manifest.weight_bytes.")
  }
  const weightSha256 = sha256Hex(blob)
  assertDualHexPinCore(
    weightSha256,
    options.expectedWeightSha256,
    mManifest?.weight_sha256,
    "digest_mismatch",
    "ZEG1 SHA-256 mismatch."
  )
  if (blob.byteLength < ZEG1_HDR_BYTES || !hasMagicBytes(blob, ZEG1_MAGIC)) {
    throw makeModularError("bad_blob", "Invalid ZEG1 magic.")
  }
  for (let i = 120; i < 128; i += 1) if (blob[i] !== 0) throw makeModularError("bad_blob", "Bad ZEG1 reserved.")
  const bpeSha256 = bytesToHex(blob.subarray(8, 40))
  const exposureLedgerSha256 = bytesToHex(blob.subarray(40, 72))
  assertDualHexPinCore(
    bpeSha256,
    options.expectedBpeSha256,
    mManifest?.bpe_sha256,
    "bad_bpe_pin",
    "ZEG1 bpe_sha256 mismatch."
  )
  assertDualHexPinCore(
    exposureLedgerSha256,
    options.expectedExposureLedgerSha256,
    mManifest?.exposure_ledger_sha256,
    "bad_exposure_seal",
    "ZEG1 ZLR1 seal invalid."
  )
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength)
  const nHeads = view.getUint32(72, true)
  const dEmb = view.getUint32(76, true)
  const nRows = view.getUint32(80, true)
  const payloadBytes = view.getUint32(84, true)
  const moduli = Array.from({ length: 8 }, (_, h) => view.getUint32(88 + 4 * h, true))
  if (nHeads < 4 || nHeads > 8 || dEmb <= 0 || nRows <= 0 || payloadBytes < nRows * dEmb) {
    throw makeModularError("bad_blob", "Invalid ZEG1 dims.")
  }
  if (payloadBytes > MODULAR_MAX_ENGRAM_BYTES || nRows > Math.floor(MODULAR_MAX_ENGRAM_BYTES / dEmb)) {
    throw makeModularError("bad_size", "ZEG1 payload exceeds 64 MiB.")
  }
  let sumMod = 0
  for (let h = 0; h < nHeads; h += 1) {
    const m = moduli[h]!
    if (m > nRows - sumMod || !isOddPrimeCore(m)) throw makeModularError("bad_blob", "Bad ZEG1 prime modulus.")
    sumMod += m
  }
  for (let h = nHeads; h < 8; h += 1) if (moduli[h] !== 0) throw makeModularError("bad_blob", "Non-zero unused modulus.")
  const totalBytes = ZEG1_HDR_BYTES + nRows * (4 + dEmb)
  if (totalBytes > MODULAR_MAX_ENGRAM_BYTES || blob.byteLength !== totalBytes) {
    throw makeModularError("bad_blob", "ZEG1 totalBytes mismatch.")
  }
  for (let r = 0; r < nRows; r += 1) {
    if (view.getUint32(ZEG1_HDR_BYTES + 4 * r, true) >= 0x7f800000) throw makeModularError("bad_blob", "Bad ZEG1 scale.")
  }
  const codeBase = ZEG1_HDR_BYTES + 4 * nRows
  for (let i = 0; i < nRows * dEmb; i += 1) {
    if (blob[codeBase + i] === 128) throw makeModularError("bad_blob", "ZEG1 -128 code forbidden.")
  }
  return { bpeSha256, exposureLedgerSha256, nHeads, dEmb, nRows, moduli: moduli.slice(0, nHeads), payloadBytes, totalBytes, weightSha256 }
}

export function packZeg1BinaryCore(input: {
  readonly bpeSha256: string
  readonly exposureLedgerSha256: string
  readonly nHeads: number
  readonly dEmb: number
  readonly nRows: number
  readonly moduli: ReadonlyArray<number>
  readonly payloadBytes?: number | undefined
  readonly scales?: ReadonlyArray<number> | undefined
  readonly codes?: ReadonlyArray<number> | undefined
}): Uint8Array {
  const totalBytes = ZEG1_HDR_BYTES + input.nRows * (4 + input.dEmb)
  const out = new Uint8Array(totalBytes)
  const view = new DataView(out.buffer)
  out.set(ZEG1_MAGIC, 0)
  out.set(hexToBytes(input.bpeSha256.trim().toLowerCase()), 8)
  out.set(hexToBytes(input.exposureLedgerSha256.trim().toLowerCase()), 40)
  view.setUint32(72, input.nHeads, true)
  view.setUint32(76, input.dEmb, true)
  view.setUint32(80, input.nRows, true)
  view.setUint32(84, input.payloadBytes ?? input.nRows * input.dEmb, true)
  for (let h = 0; h < input.nHeads; h += 1) view.setUint32(88 + 4 * h, input.moduli[h] ?? 0, true)
  for (let r = 0; r < input.nRows; r += 1) {
    const sc = input.scales ? (input.scales[r] ?? 0.25) : 0.25
    view.setFloat32(ZEG1_HDR_BYTES + 4 * r, sc === 0 ? 0 : sc, true)
  }
  const codeBase = ZEG1_HDR_BYTES + 4 * input.nRows
  for (let i = 0; i < input.nRows * input.dEmb; i += 1) {
    const c = input.codes ? (input.codes[i] ?? 0) : (i % 7) - 3
    out[codeBase + i] = c & 0xff
  }
  verifyZeg1BinaryCore(out, { expectedBpeSha256: input.bpeSha256, expectedExposureLedgerSha256: input.exposureLedgerSha256 })
  return out
}
