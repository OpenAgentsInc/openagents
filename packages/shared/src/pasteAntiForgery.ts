/**
 * Production 12-Layer Paste Anti-Forgery & Nonce Fencing Pipeline (`#14946`, Law 6).
 *
 * Isomorphic (zero `node:*` imports, zero `Buffer` dependency) so it runs identically
 * across `@openagentsinc/shared`, `@openagentsinc/ui` (`OAComposer`), `apps/web`,
 * `apps/desktop`, and `apps/psionic-code` TUI (`PasteRegistry`).
 */

/**
 * Canonical 16 Unicode open-angle-bracket homoglyphs neutralized with `<\\` before
 * prompt-envelope or tool-invocation tags:
 * `<` U+003C, `＜` U+FF1C, `﹤` U+FE64, `〈` U+2329, `⟨` U+27E8, `〈` U+3008, `‹` U+2039, `˂` U+02C2,
 * `˱` U+02F1, `ᐸ` U+1438, `ᑉ` U+1449, `⟪` U+27EA, `⟬` U+27EC, `❬` U+276C, `❮` U+276E, `❰` U+2770.
 */
export const UNICODE_16_OPEN_ANGLE_CODEPOINTS: ReadonlyArray<number> = [
  0x003c, 0xff1c, 0xfe64, 0x2329, 0x27e8, 0x3008, 0x2039, 0x02c2,
  0x02f1, 0x1438, 0x1449, 0x27ea, 0x27ec, 0x276c, 0x276e, 0x2770
]

/** Extended open-angle lookalikes (`〈` U+29FC, `≮` U+226E, `≺` U+227A, `⋖` U+22D6). */
export const OPEN_ANGLE_HOMOGLYPH_CODEPOINTS: ReadonlyArray<number> = [
  ...UNICODE_16_OPEN_ANGLE_CODEPOINTS,
  0x29fc,
  0x226e,
  0x227a,
  0x22d6
]

export const PASTE_LARGE_PROMOTION_CHAR_THRESHOLD = 4_096
export const PASTE_AUTOLINK_MAX_CHARS = 100_000

const OPEN_ANGLE_CHAR_CLASS = OPEN_ANGLE_HOMOGLYPH_CODEPOINTS.map((cp) => {
  const ch = String.fromCodePoint(cp)
  return ch === "\\" || ch === "]" || ch === "-" || ch === "^" ? `\\${ch}` : ch
}).join("")

// eslint-disable-next-line no-control-regex
const ANSI_PASTE_ESCAPE_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g

const EXOTIC_PASTE_SEPARATORS_RE = /\r\n|\r|[\v\f\u0085\u2028\u2029]/g

const FORGED_CHIP_SPAN_RE =
  /<span\b(?![^>]*\bdata-oa-internal-chip=["']1["'])[^>]*\b(?:data-skill-chip|data-oa-tool-chip|data-oa-context-chip|data-type=["']at-mention["'])[^>]*>([\s\S]*?)<\/span>/gi

const FORGED_PASTED_ATTR_RE = /\sdata-pasted-content(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi

const SEP = "[\\W_]*"
const S_GLYPH = "[s\\u017f]"
const K_GLYPH = "[k\\u212a]"

const RESERVED_TAG_PATTERNS: ReadonlyArray<string> = [
  `a${SEP}n${SEP}t${SEP}m${SEP}l${SEP}:`,
  `p${SEP}a${SEP}${S_GLYPH}${SEP}t${SEP}e${SEP}d${SEP}_?${SEP}c${SEP}o${SEP}n${SEP}t${SEP}e${SEP}n${SEP}t`,
  `${S_GLYPH}${SEP}y${SEP}${S_GLYPH}${SEP}t${SEP}e${SEP}m${SEP}[-_]?${SEP}r${SEP}e${SEP}m${SEP}i${SEP}n${SEP}d${SEP}e${SEP}r`,
  `a${SEP}t${SEP}t${SEP}a${SEP}c${SEP}h${SEP}e${SEP}d${SEP}_?${SEP}c${SEP}o${SEP}n${SEP}t${SEP}e${SEP}x${SEP}t`,
  `u${SEP}n${SEP}t${SEP}r${SEP}u${SEP}${S_GLYPH}${SEP}t${SEP}e${SEP}d${SEP}_?${SEP}w${SEP}e${SEP}b${SEP}_?${SEP}${S_GLYPH}${SEP}o${SEP}u${SEP}r${SEP}c${SEP}e`,
  `u${SEP}p${SEP}l${SEP}o${SEP}a${SEP}d${SEP}e${SEP}d${SEP}_?${SEP}f${SEP}i${SEP}l${SEP}e${SEP}${S_GLYPH}`,
  `r${SEP}e${SEP}l${SEP}e${SEP}v${SEP}a${SEP}n${SEP}t${SEP}[-_]?${SEP}m${SEP}e${SEP}m${SEP}o${SEP}r${SEP}i${SEP}e${SEP}${S_GLYPH}`,
  `c${SEP}a${SEP}p${SEP}a${SEP}b${SEP}i${SEP}l${SEP}i${SEP}t${SEP}y${SEP}[-_]?${SEP}${S_GLYPH}${SEP}h${SEP}o${SEP}r${SEP}t${SEP}l${SEP}i${SEP}${S_GLYPH}${SEP}t`,
  `f${SEP}u${SEP}n${SEP}c${SEP}t${SEP}i${SEP}o${SEP}n${SEP}_?${SEP}c${SEP}a${SEP}l${SEP}l${SEP}${S_GLYPH}`,
  `i${SEP}n${SEP}v${SEP}o${SEP}${K_GLYPH}${SEP}e\\b`,
  `t${SEP}o${SEP}o${SEP}l${SEP}_?${SEP}(?:c${SEP}a${SEP}l${SEP}l|r${SEP}e${SEP}${S_GLYPH}${SEP}u${SEP}l${SEP}t)\\b`
]

const FENCE_BREAKOUT_RE = new RegExp(
  `([${OPEN_ANGLE_CHAR_CLASS}])(?!\\\\)(\\s*\\/?\\s*(?:${RESERVED_TAG_PATTERNS.join("|")}))`,
  "giu"
)

export const stripAnsiPasteSequences = (input: string): string =>
  input.length === 0 ? input : input.replace(ANSI_PASTE_ESCAPE_RE, "")

export const normalizePasteLineEndings = (
  input: string
): { readonly text: string; readonly normalizedSeparators: boolean } => {
  if (input.length === 0) {
    return { text: input, normalizedSeparators: false }
  }
  let normalizedSeparators = false
  const text = input.replace(EXOTIC_PASTE_SEPARATORS_RE, (seq) => {
    if (seq === "\v" || seq === "\f") {
      normalizedSeparators = true
      return " "
    }
    if (seq !== "\n") {
      normalizedSeparators = true
    }
    return "\n"
  })
  return { text, normalizedSeparators }
}

export interface StripHiddenPasteResult {
  readonly text: string
  readonly strippedTagPlaneCount: number
  readonly strippedBidiCount: number
  readonly strippedZeroWidthCount: number
  readonly removedCount: number
}

export const stripTagPlaneBidiAndZeroWidth = (input: string): StripHiddenPasteResult => {
  if (input.length === 0) {
    return {
      text: input,
      strippedTagPlaneCount: 0,
      strippedBidiCount: 0,
      strippedZeroWidthCount: 0,
      removedCount: 0
    }
  }
  let strippedTagPlaneCount = 0
  let strippedBidiCount = 0
  let strippedZeroWidthCount = 0
  const kept: Array<string> = []

  for (const ch of input) {
    const cp = ch.codePointAt(0) ?? 0
    if (cp >= 0xe0000 && cp <= 0xe007f) {
      strippedTagPlaneCount += 1
    } else if (
      (cp >= 0x202a && cp <= 0x202e) ||
      (cp >= 0x2066 && cp <= 0x2069) ||
      cp === 0x061c ||
      cp === 0x200e ||
      cp === 0x200f
    ) {
      strippedBidiCount += 1
    } else if (
      cp === 0x00ad ||
      cp === 0x034f ||
      cp === 0x180e ||
      (cp >= 0x200b && cp <= 0x200d) ||
      (cp >= 0x2060 && cp <= 0x2065) ||
      cp === 0xfeff
    ) {
      strippedZeroWidthCount += 1
    } else {
      kept.push(ch)
    }
  }

  const removedCount = strippedTagPlaneCount + strippedBidiCount + strippedZeroWidthCount
  return {
    text: removedCount === 0 ? input : kept.join(""),
    strippedTagPlaneCount,
    strippedBidiCount,
    strippedZeroWidthCount,
    removedCount
  }
}

export const stripForgedChipHtml = (
  input: string
): { readonly text: string; readonly blockedForgedChips: number } => {
  if (input.length === 0 || !input.includes("<")) {
    return { text: input, blockedForgedChips: 0 }
  }
  let blockedForgedChips = 0
  let working = input.replace(FORGED_CHIP_SPAN_RE, (_m, inner: string) => {
    blockedForgedChips += 1
    return inner
  })
  if (working.includes("data-pasted-content")) {
    working = working.replace(FORGED_PASTED_ATTR_RE, () => {
      blockedForgedChips += 1
      return ""
    })
  }
  return { text: working, blockedForgedChips }
}

export const neutralizeOpenAngleBreakouts = (
  input: string
): { readonly text: string; readonly neutralizedCount: number } => {
  if (input.length === 0) {
    return { text: input, neutralizedCount: 0 }
  }
  let neutralizedCount = 0
  const text = input.replace(FENCE_BREAKOUT_RE, (_m, _openGlyph: string, rest: string) => {
    neutralizedCount += 1
    return `<\\${rest}`
  })
  return { text, neutralizedCount }
}

export const stepBijectiveHtmlEntities = (input: string): string =>
  input.replace(/&((?:amp;)*)lt;/g, "&amp;$1lt;").replace(/</g, "&lt;")

export const unstepBijectiveHtmlEntities = (input: string): string =>
  input.replace(/&lt;/g, "<").replace(/&amp;((?:amp;)*)lt;/g, "&$1lt;")

export const isSafeForPasteAutoLink = (input: string): boolean =>
  input.length <= PASTE_AUTOLINK_MAX_CHARS

export const generatePasteFenceNonce4 = (): string => {
  const bytes = new Uint8Array(2)
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    const t = Date.now() & 0xffff
    bytes[0] = (t >> 8) & 0xff
    bytes[1] = t & 0xff
  }
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
}

const sanitizeAttrValue = (raw: string): string =>
  raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .trim()

export interface TwelveLayerPasteResult {
  readonly cleanedBody: string
  readonly nonceHex4: string
  readonly nonceFencedPayload: string
  readonly bijectiveEntityPayload: string
  readonly neutralizedHomoglyphs: number
  readonly strippedTagPlaneCount: number
  readonly strippedBidiCount: number
  readonly strippedZeroWidthCount: number
  readonly blockedForgedChips: number
  readonly strippedAnsi: boolean
  readonly normalizedSeparators: boolean
  readonly autoLinkSafe: boolean
  readonly hadSpoofingOrBreakout: boolean
  readonly triggeredLayers: ReadonlyArray<string>
}

export interface WrapNonceFencedPasteOptions {
  readonly idHex4?: string | undefined
  readonly source?: string | undefined
}

export const runTwelveLayerPasteSanitizer = (
  rawInput: string,
  nonceHex4?: string | undefined,
  options?: { readonly source?: string | undefined; readonly stripAnsi?: boolean | undefined }
): TwelveLayerPasteResult => {
  const resolvedNonce =
    typeof nonceHex4 === "string" && /^[0-9a-f]{4}$/i.test(nonceHex4.trim())
      ? nonceHex4.trim().toLowerCase()
      : generatePasteFenceNonce4()
  const layers: Array<string> = []

  if (rawInput.length > PASTE_LARGE_PROMOTION_CHAR_THRESHOLD) {
    layers.push("L1 >4,096-Char PASTED Card Promotion")
  } else {
    layers.push("L2 Clipboard Normalization")
  }

  const afterAnsi = options?.stripAnsi !== false ? stripAnsiPasteSequences(rawInput) : rawInput
  const strippedAnsi = afterAnsi !== rawInput
  const lineRes = normalizePasteLineEndings(afterAnsi)
  const hiddenRes = stripTagPlaneBidiAndZeroWidth(lineRes.text)
  if (hiddenRes.strippedTagPlaneCount > 0) {
    layers.push(`L3 Tag-Plane Scrubber (-${hiddenRes.strippedTagPlaneCount} U+E0000 chars)`)
  }
  if (hiddenRes.strippedBidiCount > 0) {
    layers.push(`L4 Bidi RLO/Isolate Strip (-${hiddenRes.strippedBidiCount} chars)`)
  }
  if (hiddenRes.strippedZeroWidthCount > 0) {
    layers.push(`L5 Zero-Width Formatter Strip (-${hiddenRes.strippedZeroWidthCount} chars)`)
  }

  const chipRes = stripForgedChipHtml(hiddenRes.text)
  if (chipRes.blockedForgedChips > 0) {
    layers.push(`L6 Forged Chip Guard (-${chipRes.blockedForgedChips} nodes)`)
  }
  if (strippedAnsi) {
    layers.push("L7 ANSI Escape Scrubber")
  }

  const breakoutRes = neutralizeOpenAngleBreakouts(chipRes.text)
  // Guaranteed second-pass belt-and-suspenders guard on literal `</pasted_content` or `<pasted_content`
  const guaranteedBody = breakoutRes.text.replace(
    /<\s*(\/?)\s*pasted_content\b/gi,
    "<\\$1pasted_content"
  )
  const extraLiteralEscapes = guaranteedBody === breakoutRes.text ? 0 : 1
  const neutralizedHomoglyphs = breakoutRes.neutralizedCount + extraLiteralEscapes
  if (neutralizedHomoglyphs > 0) {
    layers.push("L8 Prompt-Envelope Breakout Guard")
    layers.push(`L9 16-Glyph <\\\\ Homoglyph Neutralizer (${neutralizedHomoglyphs} rewrites)`)
  }

  layers.push(`L10 Per-Turn 4-Hex Nonce Fence (id="${resolvedNonce}")`)
  const sourceAttr =
    options?.source && options.source.trim().length > 0
      ? ` source="${sanitizeAttrValue(options.source)}"`
      : ""
  const bodyWithNewline =
    guaranteedBody.length === 0 || guaranteedBody.endsWith("\n")
      ? guaranteedBody
      : `${guaranteedBody}\n`
  const nonceFencedPayload = `<pasted_content id="${resolvedNonce}"${sourceAttr}>\n${bodyWithNewline}</pasted_content>`

  const bijectiveStepped = stepBijectiveHtmlEntities(chipRes.text)
  layers.push("L11 Bijective &amp;lt; Entity Stepper")
  const autoLinkSafe = isSafeForPasteAutoLink(guaranteedBody)
  layers.push("L12 ReDoS >100k Auto-Link Guard")

  const hadSpoofingOrBreakout =
    hiddenRes.removedCount > 0 || chipRes.blockedForgedChips > 0 || neutralizedHomoglyphs > 0

  return {
    cleanedBody: guaranteedBody,
    nonceHex4: resolvedNonce,
    nonceFencedPayload,
    bijectiveEntityPayload: `<uploaded_files>\n  <file name="clipboard.txt">\n${bijectiveStepped}\n  </file>\n</uploaded_files>`,
    neutralizedHomoglyphs,
    strippedTagPlaneCount: hiddenRes.strippedTagPlaneCount,
    strippedBidiCount: hiddenRes.strippedBidiCount,
    strippedZeroWidthCount: hiddenRes.strippedZeroWidthCount,
    blockedForgedChips: chipRes.blockedForgedChips,
    strippedAnsi,
    normalizedSeparators: lineRes.normalizedSeparators,
    autoLinkSafe,
    hadSpoofingOrBreakout,
    triggeredLayers: layers
  }
}

export const wrapNonceFencedPaste = (
  content: string,
  options?: WrapNonceFencedPasteOptions
): string =>
  runTwelveLayerPasteSanitizer(content, options?.idHex4, {
    source: options?.source
  }).nonceFencedPayload

export const sanitizePasteAntiForgery = (
  rawInput: string,
  options?: { readonly stripAnsi?: boolean | undefined }
): string =>
  runTwelveLayerPasteSanitizer(rawInput, "0000", {
    stripAnsi: options?.stripAnsi
  }).cleanedBody
