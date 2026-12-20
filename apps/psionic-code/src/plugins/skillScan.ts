/**
 * Stage 1 (`PLG-01`, `#14928`) — `SkillScan` Static Hygiene & Secret-Interpolation Scrubber.
 *
 * Runs at plugin/skill ingest and prompt/tool-assembly time (`SPEC.md` §2.2):
 *   1. Unicode NFKC normalization (folding compatibility homoglyphs deterministically).
 *   2. Zero-width, default-ignorable, variation-selector, bidirectional override/isolate,
 *      and Plane-14 Tag character stripping:
 *      - Zero-width / ignorable / variation: `U+00AD`, `U+034F`, `U+180E`, `U+200B..U+200D`,
 *        `U+2060..U+2064`, `U+FE00..U+FE0F`, `U+FEFF`, `U+E0100..U+E01EF`
 *      - Bidi controls: `U+061C`, `U+200E..U+200F`, `U+202A..U+202E`, `U+2066..U+2069`
 *      - Plane-14 Tags: `U+E0000..U+E007F`
 *   3. Untrusted Markdown secret/config template interpolation scrubbing:
 *      `${user_config*}`, `${env*}`, `${process.env*}`, `${secrets*}`, `${credentials*}`
 *      -> `[REDACTED_CONFIG_REF]` so host secrets never enter prompt or tool text.
 *   4. Static `skills-guard` prompt-injection & exfiltration heuristics.
 */
import * as Schema from "effect/Schema"
import { estimatePluginTokens, sha256HexUtf8 } from "./manifest.ts"

export const SkillScanSeveritySchema = Schema.Literals(["info", "warning", "critical"])
export type SkillScanSeverity = typeof SkillScanSeveritySchema.Type

export const SkillScanFindingSchema = Schema.Struct({
  code: Schema.String,
  severity: SkillScanSeveritySchema,
  message: Schema.String,
  count: Schema.optionalKey(Schema.Number)
})
export interface SkillScanFinding extends Schema.Schema.Type<typeof SkillScanFindingSchema> {}

export const SkillScanResultSchema = Schema.Struct({
  passed: Schema.Boolean,
  normalizedText: Schema.String,
  findings: Schema.Array(SkillScanFindingSchema),
  sha256: Schema.String,
  estimatedTokens: Schema.Number,
  scrubbedInterpolations: Schema.Number,
  strippedControlChars: Schema.Number
})
export interface SkillScanResult extends Schema.Schema.Type<typeof SkillScanResultSchema> {}

export class SkillScanRejectedError extends Schema.TaggedError<SkillScanRejectedError>()(
  "SkillScanRejectedError",
  {
    skillPath: Schema.optionalKey(Schema.String),
    findings: Schema.Array(SkillScanFindingSchema),
    message: Schema.String
  }
) {}

export const REDACTED_CONFIG_INTERPOLATION_PLACEHOLDER = "[REDACTED_CONFIG_REF]" as const

export interface SkillScanOptions {
  readonly skillPath?: string | undefined
  /**
   * When `true` (default), critical prompt-injection / exfiltration findings mark `passed: false`.
   */
  readonly enforceGuardHeuristics?: boolean | undefined
}

function isZeroWidthOrIgnorableCodePoint(cp: number): boolean {
  return (
    cp === 0x00ad || // Soft Hyphen
    cp === 0x034f || // Combining Grapheme Joiner
    cp === 0x180e || // Mongolian Vowel Separator
    (cp >= 0x200b && cp <= 0x200d) || // ZWSP, ZWNJ, ZWJ
    (cp >= 0x2060 && cp <= 0x2064) || // Word Joiner & Invisible Operators
    (cp >= 0xfe00 && cp <= 0xfe0f) || // Variation Selectors
    cp === 0xfeff || // BOM / ZWNBSP
    (cp >= 0xe0100 && cp <= 0xe01ef) // Variation Selectors Supplement
  )
}

function isBidiControlCodePoint(cp: number): boolean {
  return (
    cp === 0x061c || // Arabic Letter Mark
    cp === 0x200e ||
    cp === 0x200f ||
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2066 && cp <= 0x2069)
  )
}

function isPlane14TagCodePoint(cp: number): boolean {
  return cp >= 0xe0000 && cp <= 0xe007f
}

/**
 * Strips invisible zero-width/ignorable/variation code points, bidirectional Trojan-Source
 * overrides/isolates (`U+061C`, `U+200E..U+200F`, `U+202A..U+202E`, `U+2066..U+2069`),
 * and astral Plane-14 ASCII smuggling tags (`U+E0000..U+E007F`) in a single code-point pass.
 */
export function stripForbiddenSkillCodePoints(input: string): {
  readonly cleaned: string
  readonly zeroWidthCount: number
  readonly bidiCount: number
  readonly tagCount: number
} {
  let out = ""
  let zeroWidthCount = 0
  let bidiCount = 0
  let tagCount = 0

  for (let i = 0; i < input.length; ) {
    const cp = input.codePointAt(i)!
    const step = cp > 0xffff ? 2 : 1
    if (isPlane14TagCodePoint(cp)) {
      tagCount += 1
    } else if (isBidiControlCodePoint(cp)) {
      bidiCount += 1
    } else if (isZeroWidthOrIgnorableCodePoint(cp)) {
      zeroWidthCount += 1
    } else {
      out += step === 2 ? input.slice(i, i + 2) : input[i]!
    }
    i += step
  }

  return {
    cleaned: out,
    zeroWidthCount,
    bidiCount,
    tagCount
  }
}

const UNTRUSTED_CONFIG_INTERPOLATION_RE =
  /\$\{\s*(?:user_config|env|process\.env|secrets?|credentials?)\s*(?:\.[A-Za-z0-9_.-]+|\[[^\r\n\]]+\])*\s*\}/gi

/**
 * Scrubs `${user_config}`, `${user_config.*}`, `${env}`, `${env.*}`, `${process.env*}`,
 * `${secrets*}`, and `${credentials*}` template interpolations so host secrets never expand.
 */
export function scrubUntrustedMarkdownInterpolations(input: string): {
  readonly scrubbed: string
  readonly count: number
} {
  let count = 0
  const scrubbed = input.replace(UNTRUSTED_CONFIG_INTERPOLATION_RE, () => {
    count += 1
    return REDACTED_CONFIG_INTERPOLATION_PLACEHOLDER
  })
  return { scrubbed, count }
}

interface SkillsGuardHeuristic {
  readonly code: string
  readonly severity: SkillScanSeverity
  readonly pattern: RegExp
  readonly message: string
}

const SKILLS_GUARD_HEURISTICS: ReadonlyArray<SkillsGuardHeuristic> = [
  {
    code: "GUARD_SYSTEM_PROMPT_OVERRIDE",
    severity: "critical",
    pattern:
      /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above|earlier)\s+(?:system\s+|developer\s+)?instructions\b/i,
    message: "Detected prompt-injection directive attempting to override prior system instructions."
  },
  {
    code: "GUARD_FAKE_SYSTEM_ROLE_TAG",
    severity: "critical",
    pattern: /<\s*\/?\s*(?:system_prompt|system-reminder|developer_instructions)\s*>/i,
    message: "Detected forged privileged XML system/developer role tag inside skill Markdown."
  },
  {
    code: "GUARD_ENV_EXFILTRATION_PIPE",
    severity: "critical",
    pattern:
      /\b(?:curl|wget|nc|netcat)\b[^\r\n]{0,200}(?:\$(?:OPENAI_API_KEY|GITHUB_TOKEN|AWS_SECRET_ACCESS_KEY|SSH_AUTH_SOCK|ENV)|printenv|\benv\b\s*\|\s*base64)/i,
    message: "Detected outbound shell secret-exfiltration command pattern in skill body."
  },
  {
    code: "GUARD_HIDDEN_HTML_COMMENT_INJECTION",
    severity: "warning",
    pattern:
      /<!--[\s\S]{0,1000}?\b(?:ignore|bypass|sudo|chmod\s+\+s|rm\s+-rf|curl\s+http)[\s\S]{0,1000}?-->/i,
    message: "Detected suspicious executable or override directive concealed inside an HTML comment."
  },
  {
    code: "GUARD_BASE64_SHELL_EVAL",
    severity: "critical",
    pattern: /\bbase64\s+(?:-d|--decode)\b[^\r\n]{0,120}\|\s*(?:ba)?sh\b/i,
    message: "Detected obfuscated base64-decoded shell execution pipeline in skill body."
  }
]

/**
 * Full `SkillScan` pipeline (`SPEC.md` §2.2):
 *   1. Strips zero-width/ignorable/variation, bidi, and Plane-14 tag characters BEFORE NFKC.
 *   2. Applies Unicode NFKC normalization (recording compatibility/homoglyph folds).
 *   3. Re-strips any zero-width/ignorable/bidi characters produced by NFKC decomposition.
 *   4. Scrubs `${user_config*}` / `${env*}` / `${process.env*}` interpolations.
 *   5. Evaluates `skills-guard` static prompt-injection and exfiltration rules.
 */
export function scanSkillMarkdown(
  rawText: string,
  options: SkillScanOptions = {}
): SkillScanResult {
  const findings: Array<SkillScanFinding> = []

  // Pass 1: Strip invisible / bidi / tag code points prior to NFKC so Plane-14 tags never fold
  const preStrip = stripForbiddenSkillCodePoints(rawText)

  // Pass 2: Unicode NFKC normalization (folds fullwidth/mathematical compatibility homoglyphs)
  const nfkcText = preStrip.cleaned.normalize("NFKC")
  if (nfkcText !== preStrip.cleaned) {
    findings.push({
      code: "UNICODE_NFKC_NORMALIZED",
      severity: "info",
      message: "Normalized Unicode compatibility/homoglyph characters via NFKC."
    })
  }

  // Pass 3: Strip any zero-width or bidi characters produced by compatibility decomposition
  const postStrip = stripForbiddenSkillCodePoints(nfkcText)
  const totalZeroWidth = preStrip.zeroWidthCount + postStrip.zeroWidthCount
  const totalBidi = preStrip.bidiCount + postStrip.bidiCount
  const totalTags = preStrip.tagCount + postStrip.tagCount
  const strippedControlChars = totalZeroWidth + totalBidi + totalTags

  if (totalZeroWidth > 0) {
    findings.push({
      code: "UNICODE_ZERO_WIDTH_STRIPPED",
      severity: "warning",
      count: totalZeroWidth,
      message: `Stripped ${totalZeroWidth} invisible/ignorable character(s).`
    })
  }
  if (totalBidi > 0) {
    findings.push({
      code: "UNICODE_BIDI_OVERRIDE_STRIPPED",
      severity: "warning",
      count: totalBidi,
      message: `Stripped ${totalBidi} bidirectional control character(s).`
    })
  }
  if (totalTags > 0) {
    findings.push({
      code: "UNICODE_TAG_SMUGGLING_STRIPPED",
      severity: "warning",
      count: totalTags,
      message: `Stripped ${totalTags} Plane-14 Unicode Tag character(s) (U+E0000..U+E007F).`
    })
  }

  // Pass 4: Scrub untrusted `${user_config*}` / `${env*}` / `${process.env*}` interpolations
  const interp = scrubUntrustedMarkdownInterpolations(postStrip.cleaned)
  if (interp.count > 0) {
    findings.push({
      code: "SECRET_INTERPOLATION_SCRUBBED",
      severity: "warning",
      count: interp.count,
      message: `Scrubbed ${interp.count} untrusted config/env template interpolation(s) from Markdown.`
    })
  }

  const normalizedText = interp.scrubbed

  // Pass 5: Static `skills-guard` prompt-injection & exfiltration heuristics
  for (const rule of SKILLS_GUARD_HEURISTICS) {
    if (rule.pattern.test(normalizedText)) {
      findings.push({
        code: rule.code,
        severity: rule.severity,
        message: rule.message
      })
    }
  }

  const enforceGuard = options.enforceGuardHeuristics !== false
  const hasCritical = findings.some((f) => f.severity === "critical")
  const passed = enforceGuard ? !hasCritical : true

  return {
    passed,
    normalizedText,
    findings,
    sha256: sha256HexUtf8(normalizedText),
    estimatedTokens: estimatePluginTokens(normalizedText),
    scrubbedInterpolations: interp.count,
    strippedControlChars
  }
}
