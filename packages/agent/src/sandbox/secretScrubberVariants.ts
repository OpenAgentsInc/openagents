/**
 * Interval-Merged Secret Variant Indexing & Built-In Regex Detectors (`#14391`, `#14906`, `#14929`).
 *
 * Extracted from `secretScrubber.ts` to keep every sandbox module well under the 1,500-line
 * architectural ceiling while adding comprehensive plaintext, URL-encoded (RFC 3986 +
 * `application/x-www-form-urlencoded` + full percent-encoded), Base64 (padded, unpadded,
 * newline-suffixed, line-wrapped, 3-byte-aligned), Base64url, JSON-escaped, and Hex secret
 * variant scrubbing for MCP/plugin outputs and `isError: true` traces (`PLG-02`).
 */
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

export interface ExactVariantEntry {
  readonly needle: string
  readonly needleLower: string
  readonly caseInsensitive: boolean
  readonly replacement: string
}

export interface RawRegisteredSecretEntry {
  readonly secret: string
  readonly secretBytes: Buffer
  readonly hasSpace: boolean
  readonly replacement: string
}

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
 * False-positive guard: identifies code expressions (`foo.bar()`, `${VAR}`, `$VAR`,
 * `process.env.KEY`, dotted identifier paths like `config.auth.token`) and placeholder
 * literals so they are never misclassified as literal credentials or JWTs.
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

export function replacementPriority(replacement: string): number {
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
 * Interval-merged occurrence masker (`_mask_occurrences`).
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

/**
 * Derives raw, Base64 (padded, unpadded, trailing-newline, line-wrapped, 3-byte-aligned),
 * Base64url, Hex, JSON-escaped, and URL-encoded (`encodeURIComponent`, form `+`, and full
 * percent-encoded) variants for exact credential redaction across outputs and `isError` traces.
 */
export function deriveExactVariantEntries(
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

    // All 3 Base64 and Base64URL byte-alignment phases (`offset % 3 = 0, 1, 2`, `C3-10`)
    for (const enc of ["base64", "base64url"] as const) {
      for (const phase of [0, 1, 2] as const) {
        const padded =
          phase === 0 ? rawBuf : Buffer.concat([Buffer.alloc(phase), rawBuf])
        const fullChars = Math.floor(padded.length / 3) * 4
        const skipChars = phase === 0 ? 0 : phase === 1 ? 2 : 3
        if (fullChars - skipChars >= 10) {
          const interiorSlice = padded.toString(enc).slice(skipChars, fullChars)
          addVariant(interiorSlice, false, 10)
        }
      }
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
      const formEncoded = uriEncoded.replace(/%20/g, "+")
      addVariant(formEncoded, false, minLen)
      const formLowerHex = uriLowerHex.replace(/%20/g, "+")
      addVariant(formLowerHex, false, minLen)
    }

    const jsonEscaped = JSON.stringify(secret).slice(1, -1)
    if (jsonEscaped !== secret) {
      addVariant(jsonEscaped, false, minLen)
    }
    const slashEscaped = secret.replace(/\//g, "\\/")
    if (slashEscaped !== secret) {
      addVariant(slashEscaped, false, minLen)
    }

    const pctUpper = fullPercentEncode(rawBuf, true)
    const pctLower = fullPercentEncode(rawBuf, false)
    addVariant(pctUpper, false, 12)
    addVariant(pctLower, false, 12)
  }

  return [...seen.values()]
}

interface PercentDecodedSourceMap {
  readonly decoded: string
  readonly charStart: Int32Array
  readonly charEnd: Int32Array
}

function isAsciiHexDigit(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x46) ||
    (code >= 0x61 && code <= 0x66)
  )
}

function percentDecodeWithSourceMap(
  input: string,
  plusAsSpace: boolean
): PercentDecodedSourceMap | undefined {
  if (!input.includes("%") && (!plusAsSpace || !input.includes("+"))) {
    return undefined
  }
  let out = ""
  const starts: Array<number> = []
  const ends: Array<number> = []
  let decodedAny = false
  let i = 0
  while (i < input.length) {
    if (
      input.charCodeAt(i) === 0x25 &&
      i + 2 < input.length &&
      isAsciiHexDigit(input.charCodeAt(i + 1)) &&
      isAsciiHexDigit(input.charCodeAt(i + 2))
    ) {
      const runStart = i
      const bytes: Array<number> = []
      const byteStarts: Array<number> = []
      const byteEnds: Array<number> = []
      while (
        i + 2 < input.length &&
        input.charCodeAt(i) === 0x25 &&
        isAsciiHexDigit(input.charCodeAt(i + 1)) &&
        isAsciiHexDigit(input.charCodeAt(i + 2))
      ) {
        bytes.push(Number.parseInt(input.slice(i + 1, i + 3), 16))
        byteStarts.push(i)
        byteEnds.push(i + 3)
        i += 3
      }
      decodedAny = true
      const runEnd = i
      const chunkStr = Buffer.from(bytes).toString("utf8")
      if (chunkStr.length === bytes.length) {
        for (let k = 0; k < chunkStr.length; k += 1) {
          out += chunkStr[k]!
          starts.push(byteStarts[k]!)
          ends.push(byteEnds[k]!)
        }
      } else {
        for (let k = 0; k < chunkStr.length; k += 1) {
          out += chunkStr[k]!
          starts.push(runStart)
          ends.push(runEnd)
        }
      }
      continue
    }
    if (plusAsSpace && input.charCodeAt(i) === 0x2b) {
      decodedAny = true
      out += " "
      starts.push(i)
      ends.push(i + 1)
      i += 1
      continue
    }
    out += input[i]!
    starts.push(i)
    ends.push(i + 1)
    i += 1
  }
  if (!decodedAny) return undefined
  return {
    decoded: out,
    charStart: Int32Array.from(starts),
    charEnd: Int32Array.from(ends)
  }
}

function composePercentMaps(
  first: PercentDecodedSourceMap,
  second: PercentDecodedSourceMap
): PercentDecodedSourceMap {
  const len = second.decoded.length
  const charStart = new Int32Array(len)
  const charEnd = new Int32Array(len)
  for (let i = 0; i < len; i += 1) {
    const s1 = second.charStart[i]!
    const e1 = Math.max(s1, second.charEnd[i]! - 1)
    charStart[i] = first.charStart[s1] ?? 0
    charEnd[i] = first.charEnd[e1] ?? first.decoded.length
  }
  return { decoded: second.decoded, charStart, charEnd }
}

const BASE64_CANDIDATE_TOKEN_RE = /[A-Za-z0-9+/_-]{12,}={0,2}/g

function findDecodedBase64ByteSpans(
  text: string,
  rawSecrets: ReadonlyArray<RawRegisteredSecretEntry>,
  out: Array<SecretInterval>
): void {
  if (rawSecrets.length === 0 || text.length < 12) return
  BASE64_CANDIDATE_TOKEN_RE.lastIndex = 0
  let match = BASE64_CANDIDATE_TOKEN_RE.exec(text)
  while (match !== null) {
    const tok = match[0]!
    const tokStart = match.index
    const normalizedB64 = tok.replace(/-/g, "+").replace(/_/g, "/")
    const nonPadLen = normalizedB64.replace(/=+$/, "").length
    if (nonPadLen >= 10 && nonPadLen % 4 !== 1) {
      const padded =
        nonPadLen % 4 === 0
          ? normalizedB64.slice(0, nonPadLen)
          : `${normalizedB64.slice(0, nonPadLen)}${"=".repeat(4 - (nonPadLen % 4))}`
      const decodedBuf = Buffer.from(padded, "base64")
      if (decodedBuf.byteLength >= 6) {
        for (const entry of rawSecrets) {
          if (decodedBuf.byteLength < entry.secretBytes.byteLength) continue
          let bIdx = decodedBuf.indexOf(entry.secretBytes, 0)
          while (bIdx !== -1) {
            const bEnd = bIdx + entry.secretBytes.byteLength
            const charStart = Math.floor((bIdx * 4) / 3)
            let charEnd = Math.min(tok.length, Math.ceil((bEnd * 4) / 3))
            if (charEnd >= nonPadLen) {
              charEnd = tok.length
            }
            if (charEnd > charStart) {
              out.push({
                start: tokStart + charStart,
                end: tokStart + charEnd,
                replacement: entry.replacement
              })
            }
            bIdx = decodedBuf.indexOf(entry.secretBytes, bIdx + 1)
          }
        }
      }
    }
    match = BASE64_CANDIDATE_TOKEN_RE.exec(text)
  }
}

export class ExactVariantIndex {
  private readonly entries: Array<ExactVariantEntry> = []
  private readonly rawSecrets: Array<RawRegisteredSecretEntry> = []
  private readonly seenKeys = new Set<string>()
  private readonly seenRawKeys = new Set<string>()
  private readonly prefixSet = new Set<string>()
  private readonly longEntries: Array<ExactVariantEntry> = []
  private detectEncodedEnabled = false
  private maxLen = 0

  addSecret(
    secret: string,
    replacement: string,
    detectEncoded: boolean,
    minLen: number
  ): boolean {
    if (detectEncoded) {
      this.detectEncodedEnabled = true
    }
    if (
      detectEncoded &&
      secret.length >= minLen &&
      !isCodeExpressionLikeSecret(secret)
    ) {
      const rawKey = `${secret}\0${replacement}`
      if (!this.seenRawKeys.has(rawKey)) {
        this.seenRawKeys.add(rawKey)
        this.rawSecrets.push({
          secret,
          secretBytes: Buffer.from(secret, "utf8"),
          hasSpace: secret.includes(" "),
          replacement
        })
      }
    }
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

    if (this.detectEncodedEnabled && this.rawSecrets.length > 0) {
      // Exact byte-aligned Base64 / Base64URL token decoding across all prefix alignments (`C3-10`)
      findDecodedBase64ByteSpans(text, this.rawSecrets, intervals)

      // Streaming source-mapped percent-decoding (1-pass and 2-pass double-encoding, Python/Go/mixed-case/partial `%XX`)
      const anyHasSpace = this.rawSecrets.some((s) => s.hasSpace)
      const passModes = anyHasSpace ? [false, true] : [false]
      for (const plusAsSpace of passModes) {
        const map1 = percentDecodeWithSourceMap(text, plusAsSpace)
        if (!map1) continue
        const maps: Array<PercentDecodedSourceMap> = [map1]
        const map2 = percentDecodeWithSourceMap(map1.decoded, plusAsSpace)
        if (map2) {
          maps.push(composePercentMaps(map1, map2))
        }
        for (const m of maps) {
          for (const rawEntry of this.rawSecrets) {
            let dPos = m.decoded.indexOf(rawEntry.secret, 0)
            while (dPos !== -1) {
              const dEnd = dPos + rawEntry.secret.length - 1
              const srcStart = m.charStart[dPos]
              const srcEnd = m.charEnd[dEnd]
              if (srcStart !== undefined && srcEnd !== undefined && srcEnd > srcStart) {
                intervals.push({
                  start: srcStart,
                  end: srcEnd,
                  replacement: rawEntry.replacement
                })
              }
              dPos = m.decoded.indexOf(rawEntry.secret, dPos + 1)
            }
          }
        }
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

export function isLearnableSecretKeyName(key: string): boolean {
  if (isSensitiveEnvKey(key)) return true
  return /(?:TOKEN|API_KEY|APIKEY|SECRET|PASSWORD|PASSWD|PRIVATE_KEY|ACCESS_KEY|CLIENT_SECRET|SIGNING_KEY|PASSKEY|CREDENTIAL|BEARER)/i.test(
    key
  )
}

export function learnKeyValueTokensIntoIndex(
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

export function findBuiltinRegexSecretIntervals(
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

  collectRegexMatchIntervals(scanText, offset, PEM_COMPLETE_RE, wholeSpan("[REDACTED_PEM_KEY]"), out)
  collectRegexMatchIntervals(
    scanText,
    offset,
    PEM_TRUNCATED_RE,
    wholeSpan("[REDACTED_PEM_KEY]"),
    out
  )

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

export function findPercentEncodedBuiltinSecretIntervals(
  targetText: string,
  leftContext = ""
): Array<SecretInterval> {
  if (!targetText.includes("%")) return []
  const scanText = leftContext.length > 0 ? `${leftContext}${targetText}` : targetText
  const offset = leftContext.length
  const map1 = percentDecodeWithSourceMap(scanText, false)
  if (!map1) return []
  const out: Array<SecretInterval> = []
  const maps: Array<PercentDecodedSourceMap> = [map1]
  const map2 = percentDecodeWithSourceMap(map1.decoded, false)
  if (map2) maps.push(composePercentMaps(map1, map2))
  for (const m of maps) {
    const inner = findBuiltinRegexSecretIntervals(m.decoded)
    for (const hit of inner) {
      if (hit.end <= hit.start) continue
      const rawStart = m.charStart[hit.start]
      const rawEnd = m.charEnd[hit.end - 1]
      if (rawStart !== undefined && rawEnd !== undefined && rawEnd > rawStart) {
        const adjStart = rawStart - offset
        const adjEnd = rawEnd - offset
        if (adjEnd > 0 && adjEnd > adjStart) {
          out.push({
            start: Math.max(0, adjStart),
            end: adjEnd,
            replacement: hit.replacement
          })
        }
      }
    }
  }
  return out
}

const OPEN_HEADER_TAIL_RE = /(?:authorization|(?:set-)?cookie)\s*(?::[^\r\n",}]*)?$/i
const OPEN_BEARER_TAIL_RE = /\bbearer\s+$/i
const OPEN_ENV_ASSIGN_TAIL_RE =
  /\b[A-Za-z0-9_]*(?:token|api_key|apikey|secret|password|passwd|cookie|private_key|secret_key|access_key|auth_token|api_token|client_secret|signing_key|passkey|credential)\s*(?:[:=]\s*(?:["'][^\r\n"']*)?)?$/i
const OPEN_JSON_SECRET_TAIL_RE =
  /"(?:token|secret|apiKey|api_key|password|cookie|authorization|accessToken|refreshToken)"\s*(?::\s*(?:"(?:\\.|[^"\\])*)?)?$/i
const PARTIAL_PEM_DASH_TAIL_RE = /-{1,5}(?:B(?:E(?:G(?:I(?:N(?: [A-Z0-9 ]*)?)?)?)?)?)?$/i

export const MAX_EXTENDED_CONSTRUCT_HOLDBACK_CHARS = 16_384

export function hasUnclosedPemBlock(text: string): boolean {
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

export function hasDanglingMultiTokenConstructAtTail(candidatePrefix: string): boolean {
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
  if (/%[0-9A-Fa-f]?$/.test(tailWindow)) return true
  return false
}

export function isHighSurrogateCode(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}
