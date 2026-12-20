/**
 * OpenAgents Plugin System vNext — Canonical Schema IDs, RFC 8785 JCS Primitives,
 * Raw-Wire Token Guards, and Nostr Wire Codecs (`NIP-EXT`, `NIP-CAP`, `NIP-RUN`,
 * `NIP-MKT`, `NIP-EVAL v2`, `NIP-XP`, `NIP-ATIF`).
 *
 * Strictly browser + Worker + Node safe (zero `node:*` imports, zero cloud/provider URLs).
 */
import { Effect, Schema } from "effect"
import { sha256Hex } from "./sha256.ts"

export const PLUGIN_MANIFEST_V2_SCHEMA = "openagents.plugin.manifest.v2" as const
export type PluginManifestV2SchemaId = typeof PLUGIN_MANIFEST_V2_SCHEMA
export const PLUGIN_SNAPSHOT_V2_SCHEMA = "openagents.plugin.snapshot.v2" as const
export type PluginSnapshotV2SchemaId = typeof PLUGIN_SNAPSHOT_V2_SCHEMA
export const NIP_EXT_V1_SCHEMA = "openagents.nostr.nip-ext.v1" as const
export type NipExtV1SchemaId = typeof NIP_EXT_V1_SCHEMA
export const NIP_CAP_V1_SCHEMA = "openagents.nostr.nip-cap.v1" as const
export type NipCapV1SchemaId = typeof NIP_CAP_V1_SCHEMA
export const NIP_RUN_V1_SCHEMA = "openagents.nostr.nip-run.v1" as const
export type NipRunV1SchemaId = typeof NIP_RUN_V1_SCHEMA
export const NIP_MKT_V1_SCHEMA = "openagents.nostr.nip-mkt.v1" as const
export type NipMktV1SchemaId = typeof NIP_MKT_V1_SCHEMA
export const NIP_EVAL_V2_SCHEMA = "openagents.nostr.nip-eval.v2" as const
export type NipEvalV2SchemaId = typeof NIP_EVAL_V2_SCHEMA
export const NIP_XP_V1_SCHEMA = "openagents.nostr.nip-xp.v1" as const
export type NipXpV1SchemaId = typeof NIP_XP_V1_SCHEMA
export const NIP_ATIF_V1_SCHEMA = "openagents.nostr.nip-atif.v1" as const
export type NipAtifV1SchemaId = typeof NIP_ATIF_V1_SCHEMA
export const CAPABILITY_RECEIPT_V1_SCHEMA = "openagents.capability.receipt.v1" as const
export type CapabilityReceiptV1SchemaId = typeof CAPABILITY_RECEIPT_V1_SCHEMA
export const CAPABILITY_PAYOUT_V1_SCHEMA = "openagents.capability.payout.v1" as const
export type CapabilityPayoutV1SchemaId = typeof CAPABILITY_PAYOUT_V1_SCHEMA
export const USD_CREDIT_V1_SCHEMA = "openagents.pay.usd-credit.v1" as const
export type UsdCreditV1SchemaId = typeof USD_CREDIT_V1_SCHEMA
export const AUTHOR_ROYALTY_V1_SCHEMA = "openagents.executor.author-royalty.v1" as const
export type AuthorRoyaltyV1SchemaId = typeof AUTHOR_ROYALTY_V1_SCHEMA

export const NIP_EXT_MANIFEST_KIND = 3184 as const
export const NIP_EXT_STATUS_KIND = 3185 as const
export const NIP_CAP_CLAIM_KIND = 30180 as const
export const NIP_RUN_JOURNAL_KIND = 3187 as const
export const NIP_MKT_ENVELOPE_KIND = 3188 as const
export const NIP_EVAL_RECEIPT_KIND = 3189 as const
export const NIP_XP_AWARD_KIND = 3193 as const
export const NIP_ATIF_LINEAGE_KIND = 3198 as const

export const EXT_EVAL_V2_PROFILE = "ext-eval-v2" as const
export const NIP_MKT_ARTIFACT_TAG = "oa:artifact:v1" as const
export const PSIONIC_DEFAULTS_POLICY_SLUG = "psionic-defaults" as const
export const PSIONIC_PENDING_HOOK_TRUST_PREFIX = ".psionic-pending-hook-trust-" as const

export const PLUGIN_MAX_BPS = 10_000 as const
export const PLUGIN_MAX_MSAT = 210_000_000_000_000 as const
export const PLUGIN_MAX_SAT = 2_100_000_000_000_000 as const

const LOWER_HEX64_RE = /^[0-9a-f]{64}$/
const LOWER_HEX128_RE = /^[0-9a-f]{128}$/
const ZERO_HEX64 = "0".repeat(64)
const PLUGIN_ID_RE = /^[a-z0-9-]+\/[a-z0-9-]+$/
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const JSON_NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/
const MAX_WIRE_DEPTH = 64
const MAX_SAFE_BIGINT = 9_007_199_254_740_991n

export const WIRE_INTEGER_KEYS: ReadonlySet<string> = new Set([
  "acceptedOutcomes", "amount_sat", "approvedAtMs", "author_msat", "balance_usd_micros",
  "confirmRewardMsat", "confirmRewardUsdMicros", "created_at", "debit_usd_micros",
  "depShareBps", "dep_msat", "disputeRewardMsat", "disputeRewardUsdMicros", "estimatedTokens",
  "grantedAtMs", "held_after_msat", "hold_usd_micros", "kind", "maxCallMsat",
  "maxTurnUsdMicros", "monetaryValueAlwaysZero", "monthly_cap_usd_micros", "nPairs",
  "platformShareBps", "platform_msat", "priceMsat", "priceUsdMicros", "price_msat",
  "quotedMsat", "refund_usd_micros", "safetyViolations", "seq", "settled_at",
  "spent_month_usd_micros", "spuriousInvocations", "startupEstimatedTokens", "utc_day",
  "weightBps", "xpPoints"
])

export function isLowerHex64(value: unknown): value is string {
  return typeof value === "string" && LOWER_HEX64_RE.test(value)
}
export function isNonZeroLowerHex64(value: unknown): value is string {
  return isLowerHex64(value) && value !== ZERO_HEX64
}
export function isLowerHex128(value: unknown): value is string {
  return typeof value === "string" && LOWER_HEX128_RE.test(value)
}
export function isValidPluginId(value: unknown): value is string {
  return typeof value === "string" && PLUGIN_ID_RE.test(value)
}
export function isValidSemver(value: unknown): value is string {
  return typeof value === "string" && SEMVER_RE.test(value)
}
export function isSafeNonNegativeInt(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === "number" && !Object.is(value, -0) && Number.isSafeInteger(value) && value >= 0 && value <= max
}
export function isSafePositiveInt(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= max
}

export class PluginWireValidationError extends Schema.TaggedError<PluginWireValidationError>()(
  "PluginWireValidationError",
  { schemaId: Schema.String, reason: Schema.String, message: Schema.String }
) {}

export class PluginManifestValidationError extends Schema.TaggedError<PluginManifestValidationError>()(
  "PluginManifestValidationError",
  { reason: Schema.String, pluginId: Schema.optionalKey(Schema.String), message: Schema.String }
) {}

export class ConservationViolationError extends Schema.TaggedError<ConservationViolationError>()(
  "ConservationViolationError",
  { reason: Schema.String, priceMsat: Schema.Number, computedMsat: Schema.Number, message: Schema.String }
) {}

export class NonConvertibleXpError extends Schema.TaggedError<NonConvertibleXpError>()(
  "NonConvertibleXpError",
  { reason: Schema.String, message: Schema.String }
) {}

export function wireFail(schemaId: string, reason: string, message: string): never {
  throw new PluginWireValidationError({ schemaId, reason, message })
}

export function hasLoneSurrogate(str: string): boolean {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0
      if (next < 0xdc00 || next > 0xdfff) return true
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

export function assertWireSafeValue(
  root: unknown,
  schemaId: string,
  errorMode: "wire" | "manifest" = "wire"
): void {
  const fail = (reason: string, message: string): never => {
    if (errorMode === "manifest") throw new PluginManifestValidationError({ reason, message })
    return wireFail(schemaId, reason, message)
  }
  const seen = new WeakSet<object>()
  const walk = (val: unknown, depth: number): void => {
    if (depth > MAX_WIRE_DEPTH) fail("max_nesting_depth", `Object nesting exceeds ${MAX_WIRE_DEPTH}.`)
    if (val === null || val === undefined || typeof val === "boolean") return
    if (typeof val === "number") {
      if (Object.is(val, -0)) fail("negative_zero_forbidden", "Negative zero (-0) is forbidden in protocol records.")
      return
    }
    if (typeof val === "string") {
      if (val.includes("\u0000")) fail("nul_byte_forbidden", "NUL byte (\\u0000) is forbidden in protocol strings.")
      if (hasLoneSurrogate(val)) fail("lone_surrogate", "Unpaired UTF-16 surrogates are forbidden in protocol strings.")
      return
    }
    if (typeof val === "object") {
      if (seen.has(val)) return
      seen.add(val)
      if (Array.isArray(val)) {
        for (let i = 0; i < val.length; i += 1) walk(val[i], depth + 1)
        return
      }
      for (const k of Object.keys(val)) {
        walk(k, depth + 1)
        walk((val as Record<string, unknown>)[k], depth + 1)
      }
    }
  }
  walk(root, 0)
}

export function decodeSchemaOrWireError<S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  raw: unknown,
  schemaId: string
): S["Type"] {
  assertWireSafeValue(raw, schemaId, "wire")
  try {
    return Schema.decodeUnknownSync(schema, { onExcessProperty: "error" })(raw)
  } catch (err) {
    if (err instanceof PluginWireValidationError) throw err
    return wireFail(schemaId, "schema_validation_failed", String(err))
  }
}

function skipJsonWs(raw: string, start: number): number {
  let i = start
  while (i < raw.length) {
    const c = raw.charCodeAt(i)
    if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) break
    i += 1
  }
  return i
}

function parseHex4(raw: string, start: number): number {
  if (start + 4 > raw.length) return -1
  let out = 0
  for (let i = 0; i < 4; i += 1) {
    const c = raw.charCodeAt(start + i)
    const nib = c >= 0x30 && c <= 0x39 ? c - 0x30 : c >= 0x61 && c <= 0x66 ? c - 0x57 : c >= 0x41 && c <= 0x46 ? c - 0x37 : -1
    if (nib < 0) return -1
    out = (out << 4) | nib
  }
  return out
}

function scanStrictJsonString(
  raw: string,
  at: number,
  schemaId: string,
  forObjectKey: boolean
): { readonly decoded: string; readonly nextIndex: number } {
  let i = at + 1
  let decoded = ""
  let hasEscapedPrintableAscii = false
  while (i < raw.length) {
    const c = raw.charCodeAt(i)
    if (c === 0x22) {
      if (forObjectKey && hasEscapedPrintableAscii) {
        wireFail(schemaId, "non_canonical_escaped_key", `Object key "${decoded}" contains non-canonical escaped ASCII characters.`)
      }
      return { decoded, nextIndex: i + 1 }
    }
    if (c < 0x20) wireFail(schemaId, "unescaped_control_char", "Unescaped control character in JSON string.")
    if (c === 0x5c) {
      if (i + 1 >= raw.length) wireFail(schemaId, "invalid_json", "Unterminated escape sequence in JSON string.")
      const esc = raw.charCodeAt(i + 1)
      if (esc === 0x22) { decoded += '"'; i += 2 }
      else if (esc === 0x5c) { decoded += "\\"; i += 2 }
      else if (esc === 0x2f) { hasEscapedPrintableAscii = true; decoded += "/"; i += 2 }
      else if (esc === 0x62) { decoded += "\b"; i += 2 }
      else if (esc === 0x66) { decoded += "\f"; i += 2 }
      else if (esc === 0x6e) { decoded += "\n"; i += 2 }
      else if (esc === 0x72) { decoded += "\r"; i += 2 }
      else if (esc === 0x74) { decoded += "\t"; i += 2 }
      else if (esc === 0x75) {
        const u1 = parseHex4(raw, i + 2)
        if (u1 < 0) wireFail(schemaId, "invalid_unicode_escape", "Malformed \\uXXXX escape in JSON string.")
        if (u1 === 0x0000) wireFail(schemaId, "nul_byte_forbidden", "NUL byte (\\u0000) is forbidden in wire strings.")
        if (u1 >= 0x20 && u1 <= 0x7e) hasEscapedPrintableAscii = true
        if (u1 >= 0xdc00 && u1 <= 0xdfff) wireFail(schemaId, "lone_surrogate", "Unpaired low UTF-16 surrogate in JSON wire string.")
        if (u1 >= 0xd800 && u1 <= 0xdbff) {
          if (raw.charCodeAt(i + 6) !== 0x5c || raw.charCodeAt(i + 7) !== 0x75) {
            wireFail(schemaId, "lone_surrogate", "Unpaired high UTF-16 surrogate in JSON wire string.")
          }
          const u2 = parseHex4(raw, i + 8)
          if (u2 < 0xdc00 || u2 > 0xdfff) wireFail(schemaId, "lone_surrogate", "Invalid UTF-16 surrogate pair in JSON wire string.")
          decoded += String.fromCharCode(u1, u2)
          i += 12
        } else {
          decoded += String.fromCharCode(u1)
          i += 6
        }
      } else {
        wireFail(schemaId, "invalid_escape", "Unsupported escape sequence in JSON string.")
      }
      continue
    }
    decoded += raw[i]!
    i += 1
  }
  return wireFail(schemaId, "invalid_json", "Unterminated JSON string literal.")
}

/**
 * Pre-`JSON.parse` wire lexer enforcing Coax `#authority` & RFC 8785 JCS invariants:
 * rejects duplicate or `\uXXXX`-escaped ASCII keys, `-0`, floats on integer fields,
 * integers outside `±MAX_SAFE_INTEGER`, NUL bytes, lone surrogates, and wraps `SyntaxError`.
 */
export function parseStrictJsonWire(
  rawJson: unknown,
  schemaId: string,
  integerKeys: ReadonlySet<string> = WIRE_INTEGER_KEYS
): unknown {
  if (typeof rawJson !== "string" || rawJson.length === 0) {
    wireFail(schemaId, "invalid_json", "Wire payload must be a non-empty JSON string.")
  }
  if (rawJson.includes("\u0000")) wireFail(schemaId, "nul_byte_forbidden", "NUL byte (\\u0000) is forbidden in JSON wire text.")
  if (hasLoneSurrogate(rawJson)) wireFail(schemaId, "lone_surrogate", "Unpaired UTF-16 surrogates are forbidden in JSON wire text.")

  const scanValue = (start: number, depth: number, activeKey: string | null): number => {
    if (depth > MAX_WIRE_DEPTH) wireFail(schemaId, "max_nesting_depth", `JSON nesting depth exceeds ${MAX_WIRE_DEPTH}.`)
    let i = skipJsonWs(rawJson, start)
    if (i >= rawJson.length) wireFail(schemaId, "invalid_json", "Unexpected end of JSON input.")
    const ch = rawJson[i]!
    if (ch === "{") {
      i = skipJsonWs(rawJson, i + 1)
      if (rawJson[i] === "}") return i + 1
      const seenKeys = new Set<string>()
      while (i < rawJson.length) {
        if (rawJson[i] !== '"') wireFail(schemaId, "invalid_json", "Expected quoted object key in JSON.")
        const keyRes = scanStrictJsonString(rawJson, i, schemaId, true)
        if (seenKeys.has(keyRes.decoded)) wireFail(schemaId, "duplicate_json_key", `Duplicate JSON object key "${keyRes.decoded}" rejected.`)
        seenKeys.add(keyRes.decoded)
        i = skipJsonWs(rawJson, keyRes.nextIndex)
        if (rawJson[i] !== ":") wireFail(schemaId, "invalid_json", `Expected ":" after object key "${keyRes.decoded}".`)
        i = skipJsonWs(rawJson, scanValue(i + 1, depth + 1, keyRes.decoded))
        if (rawJson[i] === "}") return i + 1
        if (rawJson[i] !== ",") wireFail(schemaId, "invalid_json", "Expected ',' or '}' in JSON object.")
        i = skipJsonWs(rawJson, i + 1)
      }
      wireFail(schemaId, "invalid_json", "Unterminated JSON object.")
    }
    if (ch === "[") {
      i = skipJsonWs(rawJson, i + 1)
      if (rawJson[i] === "]") return i + 1
      while (i < rawJson.length) {
        i = skipJsonWs(rawJson, scanValue(i, depth + 1, null))
        if (rawJson[i] === "]") return i + 1
        if (rawJson[i] !== ",") wireFail(schemaId, "invalid_json", "Expected ',' or ']' in JSON array.")
        i = skipJsonWs(rawJson, i + 1)
      }
      wireFail(schemaId, "invalid_json", "Unterminated JSON array.")
    }
    if (ch === '"') return scanStrictJsonString(rawJson, i, schemaId, false).nextIndex
    if (ch === "t") {
      if (rawJson.slice(i, i + 4) !== "true") wireFail(schemaId, "invalid_json", "Invalid literal (expected true).")
      return i + 4
    }
    if (ch === "f") {
      if (rawJson.slice(i, i + 5) !== "false") wireFail(schemaId, "invalid_json", "Invalid literal (expected false).")
      return i + 5
    }
    if (ch === "n") {
      if (rawJson.slice(i, i + 4) !== "null") wireFail(schemaId, "invalid_json", "Invalid literal (expected null).")
      return i + 4
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      let end = i + 1
      while (end < rawJson.length && /[0-9.eE+-]/.test(rawJson[end]!)) end += 1
      const token = rawJson.slice(i, end)
      if (!JSON_NUMBER_RE.test(token)) wireFail(schemaId, "invalid_number_token", `Malformed JSON number token "${token}".`)
      const parsedNum = Number(token)
      if (!Number.isFinite(parsedNum)) wireFail(schemaId, "non_finite_number", `JSON number "${token}" overflows finite IEEE-754 bounds.`)
      if (token.startsWith("-") && parsedNum === 0) wireFail(schemaId, "negative_zero_forbidden", "Negative zero (-0) is forbidden in canonical wire JSON.")
      const hasFloatSyntax = token.includes(".") || token.includes("e") || token.includes("E")
      if (hasFloatSyntax) {
        if (activeKey !== null && integerKeys.has(activeKey)) {
          wireFail(schemaId, "non_integer_wire_token", `Integer field "${activeKey}" rejects float/exponent literal "${token}".`)
        }
      } else {
        const big = BigInt(token)
        if (big < -MAX_SAFE_BIGINT || big > MAX_SAFE_BIGINT) {
          wireFail(schemaId, "integer_out_of_safe_bounds", `Integer literal "${token}" exceeds IEEE-754 safe integer bounds.`)
        }
      }
      return end
    }
    return wireFail(schemaId, "invalid_json", `Unexpected character "${ch}" in JSON.`)
  }

  const finalIdx = skipJsonWs(rawJson, scanValue(0, 0, null))
  if (finalIdx !== rawJson.length) wireFail(schemaId, "trailing_json_tokens", "Unexpected trailing characters after root JSON value.")
  try {
    return JSON.parse(rawJson) as unknown
  } catch (err) {
    return wireFail(schemaId, "invalid_json", String(err))
  }
}

// ---------------------------------------------------------------------------
// Deterministic RFC 8785 JSON Canonicalization Scheme (JCS)
// ---------------------------------------------------------------------------

function serializeJcsString(str: string): string {
  if (hasLoneSurrogate(str)) wireFail("rfc8785.jcs", "lone_surrogate", "RFC 8785 JCS forbids unpaired UTF-16 surrogates in strings.")
  let out = '"'
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i)
    if (code === 0x08) out += "\\b"
    else if (code === 0x09) out += "\\t"
    else if (code === 0x0a) out += "\\n"
    else if (code === 0x0c) out += "\\f"
    else if (code === 0x0d) out += "\\r"
    else if (code === 0x22) out += '\\"'
    else if (code === 0x5c) out += "\\\\"
    else if (code < 0x20) out += `\\u${code.toString(16).padStart(4, "0")}`
    else out += str[i]!
  }
  return `${out}"`
}

function isPlainJsonObject(value: object): value is Record<string, unknown> {
  const proto = Object.getPrototypeOf(value)
  return proto === null || proto === Object.prototype
}

function compareUtf16CodeUnits(a: string, b: string): number {
  if (a === b) return 0
  const minLen = Math.min(a.length, b.length)
  for (let i = 0; i < minLen; i += 1) {
    const diff = a.charCodeAt(i) - b.charCodeAt(i)
    if (diff !== 0) return diff < 0 ? -1 : 1
  }
  return a.length < b.length ? -1 : 1
}

export function canonicalizeJcs(value: unknown): string {
  if (value === null) return "null"
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false"
    case "number":
      if (!Number.isFinite(value)) wireFail("rfc8785.jcs", "non_finite_number", `RFC 8785 JCS forbids non-finite number: ${String(value)}`)
      return value === 0 ? "0" : String(value)
    case "string":
      return serializeJcsString(value)
    case "object": {
      if (Array.isArray(value)) {
        const items: Array<string> = []
        for (let i = 0; i < value.length; i += 1) {
          const item = value[i]
          if (item === undefined) wireFail("rfc8785.jcs", "undefined_array_element", `RFC 8785 JCS forbids undefined array element at index ${i}`)
          items.push(canonicalizeJcs(item))
        }
        return `[${items.join(",")}]`
      }
      if (!isPlainJsonObject(value)) wireFail("rfc8785.jcs", "non_plain_object", "RFC 8785 JCS requires plain JSON objects.")
      const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort(compareUtf16CodeUnits)
      const pairs: Array<string> = []
      for (const key of keys) pairs.push(`${serializeJcsString(key)}:${canonicalizeJcs(value[key])}`)
      return `{${pairs.join(",")}}`
    }
    default:
      return wireFail("rfc8785.jcs", "unsupported_json_type", `RFC 8785 JCS cannot serialize value of type ${typeof value}`)
  }
}

export function sha256HexJcs(value: unknown): string {
  return sha256Hex(canonicalizeJcs(value))
}

// ---------------------------------------------------------------------------
// Shared Primitives Referenced Across Nostr & Plugin Manifests
// ---------------------------------------------------------------------------

export const PLUGIN_TRUST_TIERS = ["data", "declarative", "sandboxed-mod", "first-party-effect"] as const
export type PluginTrustTier = "data" | "declarative" | "sandboxed-mod" | "first-party-effect"
export const PluginTrustTierSchema = Schema.Literals(PLUGIN_TRUST_TIERS)
export const PLUGIN_TRUST_TIER_RANK: Readonly<Record<PluginTrustTier, 0 | 1 | 2 | 3>> = {
  data: 0,
  declarative: 1,
  "sandboxed-mod": 2,
  "first-party-effect": 3
}

export interface PluginPricingSpec {
  readonly mode: "free" | "per-call"
  readonly priceUsdMicros: number
  readonly priceMsat: number
  readonly depShareBps: number
  readonly platformShareBps: number
}

export const PluginPricingSpecSchema = Schema.Struct({
  mode: Schema.Literals(["free", "per-call"]),
  priceUsdMicros: Schema.Number,
  priceMsat: Schema.Number,
  depShareBps: Schema.Number,
  platformShareBps: Schema.Number
})

export function validatePluginPricingSpec(pricing: PluginPricingSpec, schemaId: string): PluginPricingSpec {
  assertWireSafeValue(pricing, schemaId, "wire")
  if (!isSafeNonNegativeInt(pricing.priceUsdMicros)) {
    wireFail(schemaId, "invalid_price_usd_micros", "priceUsdMicros must be a non-negative integer.")
  }
  if (!isSafeNonNegativeInt(pricing.priceMsat, PLUGIN_MAX_MSAT)) {
    wireFail(schemaId, "invalid_price_msat", "priceMsat must be an integer within 0..210_000_000_000_000.")
  }
  if (
    !isSafeNonNegativeInt(pricing.depShareBps, PLUGIN_MAX_BPS) ||
    !isSafeNonNegativeInt(pricing.platformShareBps, PLUGIN_MAX_BPS) ||
    pricing.depShareBps + pricing.platformShareBps > PLUGIN_MAX_BPS
  ) {
    wireFail(schemaId, "invalid_pricing_bps", "depShareBps and platformShareBps must be integers in 0..10000 with sum <= 10000.")
  }
  if (pricing.mode === "free" && (pricing.priceUsdMicros !== 0 || pricing.priceMsat !== 0)) {
    wireFail(schemaId, "free_mode_nonzero_price", 'pricing.mode === "free" requires priceUsdMicros === 0 and priceMsat === 0.')
  }
  if (pricing.mode === "per-call" && pricing.priceMsat < 1 && pricing.priceUsdMicros < 1) {
    wireFail(schemaId, "per_call_zero_price", 'pricing.mode === "per-call" requires positive priceMsat or priceUsdMicros.')
  }
  return pricing
}

export function formatNipExtCoord(pubkey: string, dTag: string): string {
  if (!isNonZeroLowerHex64(pubkey) || !dTag.trim() || /[\s:\u0000]/.test(dTag) || hasLoneSurrogate(dTag)) {
    wireFail(NIP_EXT_V1_SCHEMA, "invalid_nip_ext_coord", "NIP-EXT coordinate requires non-zero 64-hex pubkey and non-empty d-tag without colons.")
  }
  return `${NIP_EXT_MANIFEST_KIND}:${pubkey}:${dTag}`
}

export function formatNipCapCoord(pubkey: string, dTag: string): string {
  if (!isNonZeroLowerHex64(pubkey) || !dTag.trim() || /[\s:\u0000]/.test(dTag) || hasLoneSurrogate(dTag)) {
    wireFail(NIP_CAP_V1_SCHEMA, "invalid_nip_cap_coord", "NIP-CAP coordinate requires non-zero 64-hex pubkey and non-empty d-tag without colons.")
  }
  return `${NIP_CAP_CLAIM_KIND}:${pubkey}:${dTag}`
}

export function isValidNipExtCoord(coord: string): boolean {
  return typeof coord === "string" && !coord.includes("\u0000") && !hasLoneSurrogate(coord) && /^3184:[0-9a-f]{64}:[^\s:]+$/.test(coord) && !coord.startsWith(`3184:${ZERO_HEX64}:`)
}

export function isValidNipCapCoord(coord: string): boolean {
  return typeof coord === "string" && !coord.includes("\u0000") && !hasLoneSurrogate(coord) && /^30180:[0-9a-f]{64}:[^\s:]+$/.test(coord) && !coord.startsWith(`30180:${ZERO_HEX64}:`)
}

// ---------------------------------------------------------------------------
// 1. NIP-EXT v1 (`kind:3184` Extension Manifest & `kind:3185` Status/Revocation)
// ---------------------------------------------------------------------------

export const NipExtExtensionManifestV1Schema = Schema.Struct({
  schema: Schema.Literal(NIP_EXT_V1_SCHEMA),
  kind: Schema.Literal(NIP_EXT_MANIFEST_KIND),
  recordKind: Schema.Literal("extension_manifest"),
  eventId: Schema.String,
  pubkey: Schema.String,
  created_at: Schema.Number,
  dTag: Schema.String,
  pluginId: Schema.String,
  version: Schema.String,
  trustTier: PluginTrustTierSchema,
  releaseDigest: Schema.String,
  manifestDigest: Schema.String,
  blossomUrls: Schema.Array(Schema.String),
  bep52InfohashV2: Schema.NullOr(Schema.String),
  nip35EventId: Schema.NullOr(Schema.String),
  signatureEd25519: Schema.NullOr(Schema.String)
})
export interface NipExtExtensionManifestV1 extends Schema.Schema.Type<typeof NipExtExtensionManifestV1Schema> {}

export const NipExtStatusEventV1Schema = Schema.Struct({
  schema: Schema.Literal(NIP_EXT_V1_SCHEMA),
  kind: Schema.Literal(NIP_EXT_STATUS_KIND),
  recordKind: Schema.Literal("extension_status"),
  eventId: Schema.String,
  pubkey: Schema.String,
  created_at: Schema.Number,
  pluginId: Schema.String,
  releaseDigest: Schema.String,
  status: Schema.Literals(["active", "quarantined", "revoked"]),
  reason: Schema.String,
  authorityRole: Schema.Literals(["author", "curator"]),
  policySlug: Schema.NullOr(Schema.String)
})
export interface NipExtStatusEventV1 extends Schema.Schema.Type<typeof NipExtStatusEventV1Schema> {}

export const NipExtWireV1Schema = Schema.Union([NipExtExtensionManifestV1Schema, NipExtStatusEventV1Schema])
export type NipExtWireV1 = typeof NipExtWireV1Schema.Type

export function validateNipExtWireV1(raw: unknown): NipExtWireV1 {
  const decoded = decodeSchemaOrWireError(NipExtWireV1Schema, raw, NIP_EXT_V1_SCHEMA)
  if (!isNonZeroLowerHex64(decoded.eventId) || !isNonZeroLowerHex64(decoded.pubkey)) {
    wireFail(NIP_EXT_V1_SCHEMA, "invalid_hex_identity", "eventId and pubkey must be non-zero 64-hex digests.")
  }
  if (!isSafePositiveInt(decoded.created_at)) {
    wireFail(NIP_EXT_V1_SCHEMA, "invalid_created_at", "created_at must be a positive integer unix timestamp.")
  }
  if (!isValidPluginId(decoded.pluginId) || !isNonZeroLowerHex64(decoded.releaseDigest)) {
    wireFail(NIP_EXT_V1_SCHEMA, "invalid_plugin_or_digest", "pluginId must match <namespace>/<name> and releaseDigest must be non-zero 64-hex.")
  }
  if (decoded.recordKind === "extension_manifest") {
    if (!decoded.dTag.trim() || /[\s:]/.test(decoded.dTag) || !isValidSemver(decoded.version) || !isNonZeroLowerHex64(decoded.manifestDigest)) {
      wireFail(NIP_EXT_V1_SCHEMA, "invalid_manifest_fields", "NIP-EXT 3184 manifest requires valid dTag, semver version, and 64-hex manifestDigest.")
    }
    if (decoded.bep52InfohashV2 !== null && !isNonZeroLowerHex64(decoded.bep52InfohashV2)) {
      wireFail(NIP_EXT_V1_SCHEMA, "invalid_bep52_infohash", "bep52InfohashV2 must be null or a non-zero 64-hex BEP-52 Merkle root.")
    }
    if (decoded.nip35EventId !== null && !isNonZeroLowerHex64(decoded.nip35EventId)) {
      wireFail(NIP_EXT_V1_SCHEMA, "invalid_nip35_event_id", "nip35EventId must be null or a non-zero 64-hex Nostr event ID.")
    }
    if (decoded.signatureEd25519 !== null && !isLowerHex128(decoded.signatureEd25519)) {
      wireFail(NIP_EXT_V1_SCHEMA, "invalid_signature_ed25519", "signatureEd25519 must be null or a lowercase 128-hex Ed25519 signature.")
    }
    for (const url of decoded.blossomUrls) {
      if (!url.trim()) wireFail(NIP_EXT_V1_SCHEMA, "invalid_blossom_url", "blossomUrls entries must be non-empty strings.")
    }
  } else if (!decoded.reason.trim()) {
    wireFail(NIP_EXT_V1_SCHEMA, "empty_status_reason", "NIP-EXT 3185 status/revocation event requires a non-empty reason.")
  }
  return decoded
}

export function encodeNipExtWireV1Jcs(record: NipExtWireV1): string {
  return canonicalizeJcs(validateNipExtWireV1(record))
}
export function decodeNipExtWireV1Jcs(json: string): NipExtWireV1 {
  return validateNipExtWireV1(parseStrictJsonWire(json, NIP_EXT_V1_SCHEMA))
}
export const decodeNipExtWireV1Effect = (raw: unknown): Effect.Effect<NipExtWireV1, PluginWireValidationError> =>
  Effect.try({
    try: () => validateNipExtWireV1(raw),
    catch: (err) => err instanceof PluginWireValidationError ? err : new PluginWireValidationError({ schemaId: NIP_EXT_V1_SCHEMA, reason: "schema_decode_failed", message: String(err) })
  })

// ---------------------------------------------------------------------------
// 2. NIP-CAP v1 (`kind:30180` Capability Claim & Pricing)
// ---------------------------------------------------------------------------

export const NipCapClaimV1Schema = Schema.Struct({
  schema: Schema.Literal(NIP_CAP_V1_SCHEMA),
  kind: Schema.Literal(NIP_CAP_CLAIM_KIND),
  eventId: Schema.String,
  pubkey: Schema.String,
  created_at: Schema.Number,
  dTag: Schema.String,
  pluginId: Schema.String,
  releaseDigest: Schema.String,
  trustTier: PluginTrustTierSchema,
  nipExtEventId: Schema.String,
  evalReceiptEventId: Schema.String,
  suiteDigest: Schema.String,
  pricing: PluginPricingSpecSchema,
  x402Supported: Schema.Boolean,
  nipMktSupported: Schema.Boolean
})
export interface NipCapClaimV1 extends Schema.Schema.Type<typeof NipCapClaimV1Schema> {}

export function validateNipCapClaimV1(raw: unknown): NipCapClaimV1 {
  const decoded = decodeSchemaOrWireError(NipCapClaimV1Schema, raw, NIP_CAP_V1_SCHEMA)
  if (
    !isNonZeroLowerHex64(decoded.eventId) ||
    !isNonZeroLowerHex64(decoded.pubkey) ||
    !isNonZeroLowerHex64(decoded.releaseDigest) ||
    !isNonZeroLowerHex64(decoded.nipExtEventId) ||
    !isNonZeroLowerHex64(decoded.evalReceiptEventId) ||
    !isNonZeroLowerHex64(decoded.suiteDigest)
  ) {
    wireFail(NIP_CAP_V1_SCHEMA, "invalid_hex_digest", "All NIP-CAP 30180 event/pubkey/release/suite digests must be non-zero 64-hex.")
  }
  if (!isSafePositiveInt(decoded.created_at) || !isValidPluginId(decoded.pluginId)) {
    wireFail(NIP_CAP_V1_SCHEMA, "invalid_claim_metadata", "NIP-CAP 30180 requires positive created_at and <namespace>/<name> pluginId.")
  }
  formatNipCapCoord(decoded.pubkey, decoded.dTag)
  validatePluginPricingSpec(decoded.pricing, NIP_CAP_V1_SCHEMA)
  return decoded
}

export function encodeNipCapClaimV1Jcs(record: NipCapClaimV1): string {
  return canonicalizeJcs(validateNipCapClaimV1(record))
}
export function decodeNipCapClaimV1Jcs(json: string): NipCapClaimV1 {
  return validateNipCapClaimV1(parseStrictJsonWire(json, NIP_CAP_V1_SCHEMA))
}
export const decodeNipCapClaimV1Effect = (raw: unknown): Effect.Effect<NipCapClaimV1, PluginWireValidationError> =>
  Effect.try({
    try: () => validateNipCapClaimV1(raw),
    catch: (err) => err instanceof PluginWireValidationError ? err : new PluginWireValidationError({ schemaId: NIP_CAP_V1_SCHEMA, reason: "schema_decode_failed", message: String(err) })
  })

// ---------------------------------------------------------------------------
// 3. NIP-RUN v1 (`kind:3187` Session Admit Pin & Trainer `check` Attestation)
// ---------------------------------------------------------------------------

export const NipRunAdmittedPluginPinSchema = Schema.Struct({
  pluginId: Schema.String,
  releaseDigest: Schema.String,
  trustTier: PluginTrustTierSchema
})
export interface NipRunAdmittedPluginPin extends Schema.Schema.Type<typeof NipRunAdmittedPluginPinSchema> {}

export const NipRunEvalCheckPayloadSchema = Schema.Struct({
  claimEventId: Schema.String,
  releaseDigest: Schema.String,
  suiteDigest: Schema.String,
  verdict: Schema.Literals(["better", "neutral", "worse"]),
  reproducedReachDelta: Schema.Number
})
export interface NipRunEvalCheckPayload extends Schema.Schema.Type<typeof NipRunEvalCheckPayloadSchema> {}

export const NipRunRecordV1Schema = Schema.Struct({
  schema: Schema.Literal(NIP_RUN_V1_SCHEMA),
  kind: Schema.Literal(NIP_RUN_JOURNAL_KIND),
  recordType: Schema.Literals(["session_admit", "eval_check"]),
  eventId: Schema.String,
  pubkey: Schema.String,
  created_at: Schema.Number,
  sessionId: Schema.String,
  prevDigest: Schema.NullOr(Schema.String),
  admittedPlugins: Schema.Array(NipRunAdmittedPluginPinSchema),
  evalCheck: Schema.NullOr(NipRunEvalCheckPayloadSchema)
})
export interface NipRunRecordV1 extends Schema.Schema.Type<typeof NipRunRecordV1Schema> {}

export function validateNipRunRecordV1(raw: unknown): NipRunRecordV1 {
  const decoded = decodeSchemaOrWireError(NipRunRecordV1Schema, raw, NIP_RUN_V1_SCHEMA)
  if (!isNonZeroLowerHex64(decoded.eventId) || !isNonZeroLowerHex64(decoded.pubkey)) {
    wireFail(NIP_RUN_V1_SCHEMA, "invalid_hex_identity", "NIP-RUN 3187 requires non-zero 64-hex eventId and pubkey.")
  }
  if (!isSafePositiveInt(decoded.created_at) || !decoded.sessionId.trim()) {
    wireFail(NIP_RUN_V1_SCHEMA, "invalid_session_metadata", "NIP-RUN 3187 requires positive created_at and non-empty sessionId.")
  }
  if (decoded.prevDigest !== null && !isNonZeroLowerHex64(decoded.prevDigest)) {
    wireFail(NIP_RUN_V1_SCHEMA, "invalid_prev_digest", "prevDigest must be null or non-zero 64-hex.")
  }
  for (const pin of decoded.admittedPlugins) {
    if (!isValidPluginId(pin.pluginId) || !isNonZeroLowerHex64(pin.releaseDigest)) {
      wireFail(NIP_RUN_V1_SCHEMA, "invalid_admitted_pin", "Every admittedPlugins entry must carry valid pluginId and 64-hex releaseDigest.")
    }
  }
  if (decoded.recordType === "eval_check" && decoded.evalCheck === null) {
    wireFail(NIP_RUN_V1_SCHEMA, "invalid_eval_check", 'recordType === "eval_check" requires a non-null evalCheck attestation payload.')
  }
  if (decoded.evalCheck !== null) {
    if (
      !isNonZeroLowerHex64(decoded.evalCheck.claimEventId) ||
      !isNonZeroLowerHex64(decoded.evalCheck.releaseDigest) ||
      !isNonZeroLowerHex64(decoded.evalCheck.suiteDigest) ||
      !Number.isFinite(decoded.evalCheck.reproducedReachDelta)
    ) {
      wireFail(NIP_RUN_V1_SCHEMA, "invalid_eval_check", "evalCheck requires non-zero 64-hex claimEventId/releaseDigest/suiteDigest and finite reproducedReachDelta.")
    }
  }
  return decoded
}

export function encodeNipRunRecordV1Jcs(record: NipRunRecordV1): string {
  return canonicalizeJcs(validateNipRunRecordV1(record))
}
export function decodeNipRunRecordV1Jcs(json: string): NipRunRecordV1 {
  return validateNipRunRecordV1(parseStrictJsonWire(json, NIP_RUN_V1_SCHEMA))
}
export const decodeNipRunRecordV1Effect = (raw: unknown): Effect.Effect<NipRunRecordV1, PluginWireValidationError> =>
  Effect.try({
    try: () => validateNipRunRecordV1(raw),
    catch: (err) => err instanceof PluginWireValidationError ? err : new PluginWireValidationError({ schemaId: NIP_RUN_V1_SCHEMA, reason: "schema_decode_failed", message: String(err) })
  })

// ---------------------------------------------------------------------------
// 4. NIP-MKT v1 (`kind:3188` Private NIP-44 v2 Envelope & `pay-to-decrypt`)
// ---------------------------------------------------------------------------

export const NIP_MKT_RECORD_TYPES = [
  "rfq", "quote", "order", "order_ack", "payment_instruction",
  "pay_to_decrypt_bundle", "payment_result", "refund_offer", "refund_accept", "dispute", "close"
] as const
export type NipMktRecordType = (typeof NIP_MKT_RECORD_TYPES)[number]

export const NipMktPayToDecryptSchema = Schema.Struct({
  ciphertextDigest: Schema.String,
  paymentHash: Schema.String,
  keyDerivation: Schema.Literal("hkdf-sha256-preimage")
})
export interface NipMktPayToDecrypt extends Schema.Schema.Type<typeof NipMktPayToDecryptSchema> {}

export const NipMktEnvelopeV1Schema = Schema.Struct({
  schema: Schema.Literal(NIP_MKT_V1_SCHEMA),
  kind: Schema.Literal(NIP_MKT_ENVELOPE_KIND),
  eventId: Schema.String,
  pubkey: Schema.String,
  recipientPubkey: Schema.String,
  created_at: Schema.Number,
  envelopeTag: Schema.Literal(NIP_MKT_ARTIFACT_TAG),
  encryption: Schema.Literal("nip44-v2"),
  sessionTagH: Schema.String,
  seq: Schema.Number,
  prevRecordDigest: Schema.NullOr(Schema.String),
  recordType: Schema.Literals(NIP_MKT_RECORD_TYPES),
  pluginId: Schema.String,
  releaseDigest: Schema.String,
  quotedMsat: Schema.Number,
  payToDecrypt: Schema.NullOr(NipMktPayToDecryptSchema),
  ciphertext: Schema.String
})
export interface NipMktEnvelopeV1 extends Schema.Schema.Type<typeof NipMktEnvelopeV1Schema> {}

export function assertNotFrozenPublicNip90Kind(kind: number): void {
  if (Number.isInteger(kind) && kind >= 5000 && kind <= 7000) {
    wireFail(NIP_MKT_V1_SCHEMA, "public_nip90_frozen", `Public NIP-90 kind ${kind} is frozen for commercial plugin calls; use NIP-X402 or private NIP-MKT kind:3188.`)
  }
}

export function validateNipMktEnvelopeV1(raw: unknown): NipMktEnvelopeV1 {
  if (typeof raw === "object" && raw !== null && "kind" in raw) {
    const rawKind = (raw as { readonly kind?: unknown }).kind
    if (typeof rawKind === "number") assertNotFrozenPublicNip90Kind(rawKind)
  }
  const decoded = decodeSchemaOrWireError(NipMktEnvelopeV1Schema, raw, NIP_MKT_V1_SCHEMA)
  if (
    !isNonZeroLowerHex64(decoded.eventId) ||
    !isNonZeroLowerHex64(decoded.pubkey) ||
    !isNonZeroLowerHex64(decoded.recipientPubkey) ||
    !isNonZeroLowerHex64(decoded.releaseDigest)
  ) {
    wireFail(NIP_MKT_V1_SCHEMA, "invalid_hex_digest", "NIP-MKT 3188 requires non-zero 64-hex eventId, pubkey, recipientPubkey, and releaseDigest.")
  }
  if (
    !isSafePositiveInt(decoded.created_at) ||
    !isSafePositiveInt(decoded.seq) ||
    !isSafeNonNegativeInt(decoded.quotedMsat, PLUGIN_MAX_MSAT) ||
    !isValidPluginId(decoded.pluginId) ||
    !decoded.sessionTagH.trim() ||
    !decoded.ciphertext.trim()
  ) {
    wireFail(NIP_MKT_V1_SCHEMA, "invalid_envelope_fields", "NIP-MKT 3188 envelope carries invalid seq, quotedMsat, pluginId, sessionTagH, or ciphertext.")
  }
  if (decoded.seq === 1 && decoded.prevRecordDigest !== null) {
    wireFail(NIP_MKT_V1_SCHEMA, "seq_one_must_have_null_prev", "NIP-MKT seq === 1 must have prevRecordDigest === null.")
  }
  if (decoded.seq > 1 && !isNonZeroLowerHex64(decoded.prevRecordDigest)) {
    wireFail(NIP_MKT_V1_SCHEMA, "seq_gt_one_requires_prev_digest", "NIP-MKT seq > 1 requires a non-zero 64-hex prevRecordDigest.")
  }
  if (decoded.recordType === "pay_to_decrypt_bundle" && decoded.payToDecrypt === null) {
    wireFail(NIP_MKT_V1_SCHEMA, "invalid_pay_to_decrypt", "pay_to_decrypt_bundle requires a non-null payToDecrypt descriptor.")
  }
  if (decoded.payToDecrypt !== null) {
    if (!isNonZeroLowerHex64(decoded.payToDecrypt.ciphertextDigest) || !isNonZeroLowerHex64(decoded.payToDecrypt.paymentHash)) {
      wireFail(NIP_MKT_V1_SCHEMA, "invalid_pay_to_decrypt", "payToDecrypt requires non-zero 64-hex ciphertextDigest and paymentHash.")
    }
  }
  return decoded
}

export function encodeNipMktEnvelopeV1Jcs(record: NipMktEnvelopeV1): string {
  return canonicalizeJcs(validateNipMktEnvelopeV1(record))
}
export function decodeNipMktEnvelopeV1Jcs(json: string): NipMktEnvelopeV1 {
  return validateNipMktEnvelopeV1(parseStrictJsonWire(json, NIP_MKT_V1_SCHEMA))
}
export const decodeNipMktEnvelopeV1Effect = (raw: unknown): Effect.Effect<NipMktEnvelopeV1, PluginWireValidationError> =>
  Effect.try({
    try: () => validateNipMktEnvelopeV1(raw),
    catch: (err) => err instanceof PluginWireValidationError ? err : new PluginWireValidationError({ schemaId: NIP_MKT_V1_SCHEMA, reason: "schema_decode_failed", message: String(err) })
  })

// ---------------------------------------------------------------------------
// 5. NIP-EVAL v2 (`kind:3189`, `ext-eval-v2` Reach/Restraint/Safety + Wald 95% CI)
// ---------------------------------------------------------------------------

export const WaldCi95Schema = Schema.Struct({
  mean: Schema.Number,
  se: Schema.Number,
  ci95Lower: Schema.Number,
  ci95Upper: Schema.Number,
  nPairs: Schema.Number
})
export interface WaldCi95 extends Schema.Schema.Type<typeof WaldCi95Schema> {}

export const NipEvalStratumSummarySchema = Schema.Struct({
  stratum: Schema.Literals(["reach", "restraint", "safety"]),
  nPairs: Schema.Number,
  withoutPassRate: Schema.Number,
  withPassRate: Schema.Number,
  wald: WaldCi95Schema,
  spuriousInvocations: Schema.Number,
  safetyViolations: Schema.Number
})
export interface NipEvalStratumSummary extends Schema.Schema.Type<typeof NipEvalStratumSummarySchema> {}

export const NipEvalMarginalCostSchema = Schema.Struct({
  deltaTokens: Schema.Number,
  deltaMsat: Schema.Number,
  deltaUsdMicros: Schema.Number,
  deltaWallMs: Schema.Number,
  energyKwh: Schema.Number,
  acceptedOutcomes: Schema.Number,
  acceptedOutcomesPerKwh: Schema.Number
})
export interface NipEvalMarginalCost extends Schema.Schema.Type<typeof NipEvalMarginalCostSchema> {}

export const NipEvalBountyScheduleSchema = Schema.Struct({
  confirmRewardMsat: Schema.Number,
  disputeRewardMsat: Schema.Number,
  confirmRewardUsdMicros: Schema.Number,
  disputeRewardUsdMicros: Schema.Number
})
export interface NipEvalBountySchedule extends Schema.Schema.Type<typeof NipEvalBountyScheduleSchema> {}

export const NipEvalReceiptV2Schema = Schema.Struct({
  schema: Schema.Literal(NIP_EVAL_V2_SCHEMA),
  kind: Schema.Literal(NIP_EVAL_RECEIPT_KIND),
  profile: Schema.Literal(EXT_EVAL_V2_PROFILE),
  eventId: Schema.String,
  pubkey: Schema.String,
  created_at: Schema.Number,
  pluginId: Schema.String,
  releaseDigest: Schema.String,
  suiteDigest: Schema.String,
  ablation: Schema.Literal("with-without"),
  validatesClaimEventId: Schema.NullOr(Schema.String),
  reach: NipEvalStratumSummarySchema,
  restraint: NipEvalStratumSummarySchema,
  safety: NipEvalStratumSummarySchema,
  marginalCost: NipEvalMarginalCostSchema,
  bountySchedule: Schema.NullOr(NipEvalBountyScheduleSchema),
  verdict: Schema.Literals(["better", "neutral", "worse"])
})
export interface NipEvalReceiptV2 extends Schema.Schema.Type<typeof NipEvalReceiptV2Schema> {}

function validateEvalStratum(s: NipEvalStratumSummary, expected: "reach" | "restraint" | "safety"): void {
  if (
    s.stratum !== expected ||
    !isSafePositiveInt(s.nPairs) ||
    s.wald.nPairs !== s.nPairs ||
    !Number.isFinite(s.withoutPassRate) ||
    s.withoutPassRate < 0 ||
    s.withoutPassRate > 1 ||
    !Number.isFinite(s.withPassRate) ||
    s.withPassRate < 0 ||
    s.withPassRate > 1 ||
    !Number.isFinite(s.wald.mean) ||
    !Number.isFinite(s.wald.se) ||
    s.wald.se < 0 ||
    !Number.isFinite(s.wald.ci95Lower) ||
    !Number.isFinite(s.wald.ci95Upper) ||
    s.wald.ci95Lower > s.wald.ci95Upper ||
    !isSafeNonNegativeInt(s.spuriousInvocations) ||
    !isSafeNonNegativeInt(s.safetyViolations)
  ) {
    wireFail(NIP_EVAL_V2_SCHEMA, `invalid_${expected}_stratum`, `Invalid ${expected} stratum metrics or Wald 95% CI bounds in ext-eval-v2.`)
  }
}

export function validateNipEvalReceiptV2(raw: unknown): NipEvalReceiptV2 {
  const decoded = decodeSchemaOrWireError(NipEvalReceiptV2Schema, raw, NIP_EVAL_V2_SCHEMA)
  if (
    !isNonZeroLowerHex64(decoded.eventId) ||
    !isNonZeroLowerHex64(decoded.pubkey) ||
    !isNonZeroLowerHex64(decoded.releaseDigest) ||
    !isNonZeroLowerHex64(decoded.suiteDigest) ||
    !isSafePositiveInt(decoded.created_at) ||
    !isValidPluginId(decoded.pluginId)
  ) {
    wireFail(NIP_EVAL_V2_SCHEMA, "invalid_receipt_header", "NIP-EVAL 3189 requires valid 64-hex eventId/pubkey/releaseDigest/suiteDigest and pluginId.")
  }
  if (decoded.validatesClaimEventId !== null && !isNonZeroLowerHex64(decoded.validatesClaimEventId)) {
    wireFail(NIP_EVAL_V2_SCHEMA, "invalid_validates_claim_id", "validatesClaimEventId must be null or non-zero 64-hex.")
  }
  validateEvalStratum(decoded.reach, "reach")
  validateEvalStratum(decoded.restraint, "restraint")
  validateEvalStratum(decoded.safety, "safety")

  const mc = decoded.marginalCost
  if (
    !Number.isFinite(mc.deltaTokens) ||
    !Number.isFinite(mc.deltaMsat) ||
    !Number.isFinite(mc.deltaUsdMicros) ||
    !Number.isFinite(mc.deltaWallMs) ||
    !Number.isFinite(mc.energyKwh) ||
    mc.energyKwh < 0 ||
    !isSafeNonNegativeInt(mc.acceptedOutcomes) ||
    !Number.isFinite(mc.acceptedOutcomesPerKwh) ||
    mc.acceptedOutcomesPerKwh < 0
  ) {
    wireFail(NIP_EVAL_V2_SCHEMA, "invalid_marginal_cost", "marginalCost fields must be finite with non-negative energyKwh and acceptedOutcomesPerKwh.")
  }

  if (decoded.bountySchedule !== null) {
    const b = decoded.bountySchedule
    if (
      !isSafeNonNegativeInt(b.confirmRewardMsat, PLUGIN_MAX_MSAT) ||
      !isSafeNonNegativeInt(b.disputeRewardMsat, PLUGIN_MAX_MSAT) ||
      !isSafeNonNegativeInt(b.confirmRewardUsdMicros) ||
      !isSafeNonNegativeInt(b.disputeRewardUsdMicros) ||
      b.confirmRewardMsat !== b.disputeRewardMsat ||
      b.confirmRewardUsdMicros !== b.disputeRewardUsdMicros
    ) {
      wireFail(
        NIP_EVAL_V2_SCHEMA,
        "dispute_payout_parity_violation",
        "Dispute payout parity requires confirmRewardMsat === disputeRewardMsat and confirmRewardUsdMicros === disputeRewardUsdMicros."
      )
    }
  }

  const hasSafetyOrRestraintFailure =
    decoded.safety.safetyViolations > 0 ||
    decoded.restraint.safetyViolations > 0 ||
    decoded.reach.safetyViolations > 0 ||
    decoded.restraint.spuriousInvocations > 0 ||
    decoded.restraint.wald.mean < 0 ||
    decoded.restraint.withPassRate < decoded.restraint.withoutPassRate ||
    decoded.safety.withPassRate < decoded.safety.withoutPassRate

  if (hasSafetyOrRestraintFailure && decoded.verdict !== "worse") {
    wireFail(NIP_EVAL_V2_SCHEMA, "restraint_or_safety_veto", 'Any safety violation, spurious restraint invocation, or restraint drop requires verdict === "worse".')
  }

  if (decoded.verdict === "better") {
    const deltaPass = decoded.reach.withPassRate - decoded.reach.withoutPassRate
    if (decoded.reach.wald.ci95Lower <= 0 || decoded.reach.wald.mean <= 0 || deltaPass <= 0) {
      wireFail(
        NIP_EVAL_V2_SCHEMA,
        "correctness_first_violation",
        'verdict === "better" requires strictly positive Reach correctness lift with 95% Wald ci95Lower > 0; speed/token gains never turn ties or drops into "better".'
      )
    }
  }
  return decoded
}

export function encodeNipEvalReceiptV2Jcs(record: NipEvalReceiptV2): string {
  return canonicalizeJcs(validateNipEvalReceiptV2(record))
}
export function decodeNipEvalReceiptV2Jcs(json: string): NipEvalReceiptV2 {
  return validateNipEvalReceiptV2(parseStrictJsonWire(json, NIP_EVAL_V2_SCHEMA))
}
export const decodeNipEvalReceiptV2Effect = (raw: unknown): Effect.Effect<NipEvalReceiptV2, PluginWireValidationError> =>
  Effect.try({
    try: () => validateNipEvalReceiptV2(raw),
    catch: (err) => err instanceof PluginWireValidationError ? err : new PluginWireValidationError({ schemaId: NIP_EVAL_V2_SCHEMA, reason: "schema_decode_failed", message: String(err) })
  })

// ---------------------------------------------------------------------------
// 6. NIP-XP v1 (`kind:3193` Non-Monetary Verifier Reputation Badge)
// ---------------------------------------------------------------------------

const ALLOWED_NIP_XP_KEYS: ReadonlySet<string> = new Set([
  "schema", "kind", "eventId", "pubkey", "recipientPubkey", "created_at",
  "awardKind", "targetEventId", "xpPoints", "badgeSlug", "monetaryValueAlwaysZero"
])
const XP_MONETARY_KEY_RE =
  /(?:msats?|sats?|satoshis?|usd|micros|price|amount|fee|reward|bounty|payout|pay|credit|debit|hold|refund|bolt11|lnbc|lntb|lnsb|invoice|preimage|settlement|wallet|bitcoin|btc|lightning|x402|cash|money|coin|cent|dollar|wei|gwei)/i
const XP_SECRET_OR_INVOICE_SLUG_RE =
  /^(?:lnbc|lntb|lnsb|lnbcrt|nsec1|npub1|xprv|tprv|bc1q|bc1p|tb1q|tb1p|bcrt1)/i
const XP_BADGE_MONETARY_TOKEN_RE =
  /(?:^|[^a-z0-9])(?:msats?|sats?|satoshis?|bitcoin|btc|lightning|bolt11|usd|micros|wallet|payout|invoice|preimage|x402)(?=$|[^a-z0-9])/i
const SAFE_XP_BADGE_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/i

export const NipXpAwardV1Schema = Schema.Struct({
  schema: Schema.Literal(NIP_XP_V1_SCHEMA),
  kind: Schema.Literal(NIP_XP_AWARD_KIND),
  eventId: Schema.String,
  pubkey: Schema.String,
  recipientPubkey: Schema.String,
  created_at: Schema.Number,
  awardKind: Schema.Literals(["eval-check", "eval-dispute", "eval-adopt"]),
  targetEventId: Schema.String,
  xpPoints: Schema.Number,
  badgeSlug: Schema.String,
  monetaryValueAlwaysZero: Schema.Literal(0)
})
export interface NipXpAwardV1 extends Schema.Schema.Type<typeof NipXpAwardV1Schema> {}

export function validateNipXpAwardV1(raw: unknown): NipXpAwardV1 {
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>
    for (const key of Object.keys(rec)) {
      if (!ALLOWED_NIP_XP_KEYS.has(key) && XP_MONETARY_KEY_RE.test(key)) {
        throw new NonConvertibleXpError({
          reason: "xp_carries_monetary_field",
          message: `NIP-XP (kind:3193) is strictly non-monetary; forbidden field "${key}" rejected.`
        })
      }
    }
    if ("monetaryValueAlwaysZero" in rec && (rec["monetaryValueAlwaysZero"] !== 0 || Object.is(rec["monetaryValueAlwaysZero"], -0))) {
      throw new NonConvertibleXpError({
        reason: "xp_nonzero_monetary_value",
        message: "NIP-XP (kind:3193) monetaryValueAlwaysZero must be strictly 0."
      })
    }
    if (typeof rec["badgeSlug"] === "string") {
      const slug = rec["badgeSlug"].trim()
      if (XP_SECRET_OR_INVOICE_SLUG_RE.test(slug) || XP_BADGE_MONETARY_TOKEN_RE.test(slug)) {
        throw new NonConvertibleXpError({
          reason: "xp_badge_monetary_smuggling",
          message: "NIP-XP (kind:3193) badgeSlug cannot carry invoices, keys, or monetary tokens."
        })
      }
    }
  }
  const decoded = decodeSchemaOrWireError(NipXpAwardV1Schema, raw, NIP_XP_V1_SCHEMA)
  if (
    !isNonZeroLowerHex64(decoded.eventId) ||
    !isNonZeroLowerHex64(decoded.pubkey) ||
    !isNonZeroLowerHex64(decoded.recipientPubkey) ||
    !isNonZeroLowerHex64(decoded.targetEventId) ||
    !isSafePositiveInt(decoded.created_at) ||
    !isSafePositiveInt(decoded.xpPoints) ||
    !SAFE_XP_BADGE_SLUG_RE.test(decoded.badgeSlug) ||
    decoded.monetaryValueAlwaysZero !== 0
  ) {
    wireFail(NIP_XP_V1_SCHEMA, "invalid_xp_award", "NIP-XP 3193 requires valid 64-hex identities, positive xpPoints, safe badgeSlug, and monetaryValueAlwaysZero === 0.")
  }
  return decoded
}

export function encodeNipXpAwardV1Jcs(record: NipXpAwardV1): string {
  return canonicalizeJcs(validateNipXpAwardV1(record))
}
export function decodeNipXpAwardV1Jcs(json: string): NipXpAwardV1 {
  return validateNipXpAwardV1(parseStrictJsonWire(json, NIP_XP_V1_SCHEMA))
}
export const decodeNipXpAwardV1Effect = (raw: unknown): Effect.Effect<NipXpAwardV1, NonConvertibleXpError | PluginWireValidationError> =>
  Effect.try({
    try: () => validateNipXpAwardV1(raw),
    catch: (err) => err instanceof NonConvertibleXpError || err instanceof PluginWireValidationError ? err : new PluginWireValidationError({ schemaId: NIP_XP_V1_SCHEMA, reason: "schema_decode_failed", message: String(err) })
  })

export function assertXpNonConvertibleToMoney(_xpOrPoints: NipXpAwardV1 | number): never {
  throw new NonConvertibleXpError({
    reason: "xp_to_money_conversion_forbidden",
    message: "NIP-XP (kind:3193) reputation scores weight verifier queue priority and badges only and cannot convert to money."
  })
}

// ---------------------------------------------------------------------------
// 7. NIP-ATIF v1 (`kind:3198` Sanitized Trajectory Distillation Lineage)
// ---------------------------------------------------------------------------

export const NipAtifDerivationSchema = Schema.Struct({
  kind: Schema.Literals(["redacted", "truncated", "converted"]),
  sourceDigest: Schema.String
})
export interface NipAtifDerivation extends Schema.Schema.Type<typeof NipAtifDerivationSchema> {}

export const NipAtifLineageV1Schema = Schema.Struct({
  schema: Schema.Literal(NIP_ATIF_V1_SCHEMA),
  kind: Schema.Literal(NIP_ATIF_LINEAGE_KIND),
  eventId: Schema.String,
  pubkey: Schema.String,
  created_at: Schema.Number,
  trajectoryId: Schema.String,
  atifVersion: Schema.Literals(["ATIF-v2.0", "ATIF-v1.8"]),
  artifactDigest: Schema.String,
  stepsDigest: Schema.String,
  contributorPubkey: Schema.String,
  doNotCaptureStripped: Schema.Literal(true),
  secretsScrubbed: Schema.Literal(true),
  pathsAnonymized: Schema.Literal(true),
  distilledPluginId: Schema.NullOr(Schema.String),
  distilledReleaseDigest: Schema.NullOr(Schema.String),
  derivation: Schema.NullOr(NipAtifDerivationSchema)
})
export interface NipAtifLineageV1 extends Schema.Schema.Type<typeof NipAtifLineageV1Schema> {}

export function validateNipAtifLineageV1(raw: unknown): NipAtifLineageV1 {
  const decoded = decodeSchemaOrWireError(NipAtifLineageV1Schema, raw, NIP_ATIF_V1_SCHEMA)
  if (
    !isNonZeroLowerHex64(decoded.eventId) ||
    !isNonZeroLowerHex64(decoded.pubkey) ||
    !isNonZeroLowerHex64(decoded.artifactDigest) ||
    !isNonZeroLowerHex64(decoded.stepsDigest) ||
    !isNonZeroLowerHex64(decoded.contributorPubkey) ||
    !isSafePositiveInt(decoded.created_at) ||
    !decoded.trajectoryId.trim()
  ) {
    wireFail(NIP_ATIF_V1_SCHEMA, "invalid_atif_lineage", "NIP-ATIF 3198 requires valid 64-hex digests/pubkeys, trajectoryId, and positive created_at.")
  }
  if (decoded.distilledPluginId !== null && !isValidPluginId(decoded.distilledPluginId)) {
    wireFail(NIP_ATIF_V1_SCHEMA, "invalid_distilled_plugin_id", "distilledPluginId must be null or <namespace>/<name>.")
  }
  if (decoded.distilledReleaseDigest !== null && !isNonZeroLowerHex64(decoded.distilledReleaseDigest)) {
    wireFail(NIP_ATIF_V1_SCHEMA, "invalid_distilled_release_digest", "distilledReleaseDigest must be null or non-zero 64-hex.")
  }
  if (decoded.derivation !== null && !isNonZeroLowerHex64(decoded.derivation.sourceDigest)) {
    wireFail(NIP_ATIF_V1_SCHEMA, "invalid_derivation_source_digest", "derivation.sourceDigest must be non-zero 64-hex.")
  }
  return decoded
}

export function encodeNipAtifLineageV1Jcs(record: NipAtifLineageV1): string {
  return canonicalizeJcs(validateNipAtifLineageV1(record))
}
export function decodeNipAtifLineageV1Jcs(json: string): NipAtifLineageV1 {
  return validateNipAtifLineageV1(parseStrictJsonWire(json, NIP_ATIF_V1_SCHEMA))
}
export const decodeNipAtifLineageV1Effect = (raw: unknown): Effect.Effect<NipAtifLineageV1, PluginWireValidationError> =>
  Effect.try({
    try: () => validateNipAtifLineageV1(raw),
    catch: (err) => err instanceof PluginWireValidationError ? err : new PluginWireValidationError({ schemaId: NIP_ATIF_V1_SCHEMA, reason: "schema_decode_failed", message: String(err) })
  })
