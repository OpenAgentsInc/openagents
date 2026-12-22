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
import { sha256Hex, utf8Encode } from "./sha256.ts"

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
