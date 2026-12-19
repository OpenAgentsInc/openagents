/**
 * CS-03 — Pure, zero-dependency inline `$skill` & `[$skill](skill:///...)` mention parser
 * and deterministic resolver.
 *
 * Intentionally uses pure structural types (`MentionableSkill`, structurally compatible
 * with discovered skill entries) with zero imports from sibling skill loader or chat
 * modules so TUI autocomplete, ACP/Desktop/Web structured mentions, and turn dispatch
 * can all share deterministic parsing and disambiguation.
 */
import fs from "node:fs"
import path from "node:path"

export interface MentionableSkill {
  readonly name: string
  readonly skillPath: string
  readonly realPath?: string | undefined
  readonly enabled?: boolean | undefined
  readonly userInvocable?: boolean | undefined
  readonly scope?: string | undefined
  readonly source?: string | undefined
  readonly description?: string | undefined
}

export interface UserSkillMention {
  readonly name: string
  readonly path?: string | undefined
}

export interface ParsedPlainSkillMentionToken {
  readonly kind: "plain"
  readonly name: string
  readonly rawText: string
  readonly startOffset: number
  readonly endOffset: number
  readonly target?: undefined
  readonly path?: undefined
}

export interface ParsedLinkedSkillMentionToken {
  readonly kind: "linked"
  readonly name: string
  readonly target: string
  readonly path: string
  readonly rawText: string
  readonly startOffset: number
  readonly endOffset: number
}

export type ParsedSkillMentionToken =
  | ParsedPlainSkillMentionToken
  | ParsedLinkedSkillMentionToken

export interface AmbiguousSkillMention<TSkill extends MentionableSkill = MentionableSkill> {
  readonly name: string
  readonly rawText: string
  readonly candidates: ReadonlyArray<TSkill>
  readonly disambiguationHint: string
}

export interface ResolvedSkillMention<TSkill extends MentionableSkill = MentionableSkill> {
  readonly skill: TSkill
  readonly mentionKind: "plain" | "linked" | "structured"
  readonly rawText?: string | undefined
}

export interface ResolveSkillMentionsOptions {
  readonly structuredMentions?: ReadonlyArray<UserSkillMention> | undefined
  readonly mcpConnectorSlugs?: ReadonlySet<string> | ReadonlyArray<string> | undefined
  readonly includeNonUserInvocable?: boolean | undefined
}

export interface ResolveSkillMentionsResult<TSkill extends MentionableSkill = MentionableSkill> {
  readonly resolved: ReadonlyArray<ResolvedSkillMention<TSkill>>
  readonly ambiguous: ReadonlyArray<AmbiguousSkillMention<TSkill>>
  readonly unresolvedStructured: ReadonlyArray<UserSkillMention>
  readonly parsedTokens: ReadonlyArray<ParsedSkillMentionToken>
}

// ---------------------------------------------------------------------------
// Constants & Character Guards
// ---------------------------------------------------------------------------

const PLAIN_SKILL_SLUG_RE = /^[a-z0-9][a-z0-9._-]*$/
const LINKED_SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const LOWERCASE_ASCII_RE = /[a-z]/
const ALL_CAPS_ENV_RE = /^[A-Z][A-Z0-9_]*$/
const DIGIT_START_RE = /^[0-9]/
const NUMERIC_OR_UNIT_LITERAL_RE = /^\d+(?:[.,_]\d+)*(?:[kmgtb]i?b?|[kmb])?$/i
const HEX_BIN_OCT_LITERAL_RE = /^0[xob][0-9a-f_]+$/i
const SCIENTIFIC_NUMBER_RE = /^\d+(?:\.\d+)?e\d+$/i
const WINDOWS_DRIVE_PATH_RE = /^[A-Za-z]:[\\/]/

const BLOCKED_SHELL_VARS = new Set<string>([
  "0",
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "ARGUMENTS",
  "HOME",
  "PATH",
  "USER",
  "PWD",
  "SHELL",
  "TMPDIR",
  "TERM",
  "LANG",
  "EDITOR",
  "NODE_OPTIONS",
  "SSH_CONNECTION"
])

const ALLOWED_PLAIN_PREFIX_PUNCT = new Set<string>(["(", "[", "{", '"', "'", ",", ";", ":"])
const DISALLOWED_PLAIN_SUFFIX_CHARS = new Set<string>(["/", "\\", "=", "(", "$", "@", "`", "{", "["])

// ---------------------------------------------------------------------------
// Safe Path & URI Helpers
// ---------------------------------------------------------------------------

function safeRealpath(filePath: string): string {
  try {
    return fs.realpathSync(filePath)
  } catch {
    return path.resolve(filePath)
  }
}

function safeDecodeUri(raw: string): string {
  if (!raw.includes("%")) return raw
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw.replace(/%([0-9A-Fa-f]{2})/g, (_match, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16))
    )
  }
}

function encodePathForSkillUri(normalizedPath: string): string {
  return normalizedPath.replace(/[\s%()[\]#?]/g, (ch) =>
    `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`
  )
}

function normalizeBundledTarget(rawBody: string): string | undefined {
  const cleaned = safeDecodeUri(rawBody).trim().replace(/^\/+/, "").replace(/\/+$/, "")
  if (cleaned.length === 0) return undefined
  const lower = cleaned.toLowerCase()
  if (lower.endsWith("/skill.md")) {
    const skillName = cleaned.slice(0, -"/skill.md".length).trim()
    return skillName.length > 0 ? `<bundled>:${skillName}/SKILL.md` : undefined
  }
  if (cleaned.includes("/")) {
    return `<bundled>:${cleaned}`
  }
  return `<bundled>:${cleaned}/SKILL.md`
}

function normalizeWindowsSlashes(p: string): string {
  return p.replace(/\\/g, "/")
}

function stripTrailingSeparators(p: string): string {
  if (p === "/") return "/"
  if (/^[A-Za-z]:\/$/.test(p)) return p
  return p.replace(/\/+$/, "")
}

/**
 * Normalize an explicit skill target (`skill:///abs/path/SKILL.md`, `file:///...`,
 * `<bundled>:name/SKILL.md`, `bundled://...`, or `/abs/path/to/SKILL.md`) into a
 * canonical comparable path string. Returns `undefined` for non-skill URLs (e.g. `https://`).
 */
export function normalizeSkillMentionPath(rawTarget: string): string | undefined {
  let trimmed = rawTarget.trim()
  if (trimmed.length === 0) return undefined

  if (
    trimmed.startsWith("<") &&
    trimmed.endsWith(">") &&
    !trimmed.toLowerCase().startsWith("<bundled>:")
  ) {
    trimmed = trimmed.slice(1, -1).trim()
    if (trimmed.length === 0) return undefined
  }

  const lower = trimmed.toLowerCase()

  if (lower.startsWith("<bundled>:")) {
    return normalizeBundledTarget(trimmed.slice("<bundled>:".length))
  }

  if (lower.startsWith("bundled://")) {
    return normalizeBundledTarget(trimmed.slice("bundled://".length))
  }

  if (lower.startsWith("skill://")) {
    const restRaw = trimmed.slice("skill://".length)
    const restDecoded = safeDecodeUri(restRaw).trim()
    if (restDecoded.length === 0) return undefined
    const restLower = restDecoded.toLowerCase()

    if (restLower.startsWith("<bundled>:")) {
      return normalizeBundledTarget(restDecoded.slice("<bundled>:".length))
    }
    if (restLower.startsWith("/<bundled>:")) {
      return normalizeBundledTarget(restDecoded.slice("/<bundled>:".length))
    }
    if (restLower === "bundled" || restLower.startsWith("bundled/")) {
      return normalizeBundledTarget(restDecoded.slice("bundled".length))
    }

    let pathPart = restDecoded
    if (restLower.startsWith("localhost/")) {
      pathPart = restDecoded.slice("localhost".length)
    } else if (/^\/[A-Za-z]:[\\/]/.test(pathPart)) {
      pathPart = pathPart.slice(1)
    } else if (!pathPart.startsWith("/") && !WINDOWS_DRIVE_PATH_RE.test(pathPart)) {
      pathPart = `/${pathPart}`
    }

    if (WINDOWS_DRIVE_PATH_RE.test(pathPart)) {
      return stripTrailingSeparators(path.posix.normalize(normalizeWindowsSlashes(pathPart)))
    }
    return stripTrailingSeparators(path.posix.normalize(pathPart))
  }

  if (lower.startsWith("file://")) {
    const restDecoded = safeDecodeUri(trimmed.slice("file://".length)).trim()
    if (restDecoded.length === 0) return undefined
    let pathPart = restDecoded
    if (pathPart.toLowerCase().startsWith("localhost/")) {
      pathPart = pathPart.slice("localhost".length)
    }
    if (/^\/[A-Za-z]:[\\/]/.test(pathPart)) {
      pathPart = pathPart.slice(1)
    }
    if (WINDOWS_DRIVE_PATH_RE.test(pathPart)) {
      return stripTrailingSeparators(path.posix.normalize(normalizeWindowsSlashes(pathPart)))
    }
    if (!pathPart.startsWith("/")) return undefined
    return stripTrailingSeparators(path.posix.normalize(pathPart))
  }

  if (WINDOWS_DRIVE_PATH_RE.test(trimmed)) {
    const decoded = safeDecodeUri(trimmed)
    return stripTrailingSeparators(path.posix.normalize(normalizeWindowsSlashes(decoded)))
  }

  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    const decoded = safeDecodeUri(trimmed)
    return stripTrailingSeparators(path.posix.normalize(decoded))
  }

  return undefined
}

/**
 * Format a `skillPath` as a canonical mention target URI (`skill:///abs/path/SKILL.md`
 * or `<bundled>:name/SKILL.md`).
 */
export function toSkillMentionUri(skillPath: string): string {
  const trimmed = skillPath.trim()
  if (trimmed.startsWith("<bundled>:") || trimmed.startsWith("bundled://")) {
    return normalizeBundledTarget(
      trimmed.startsWith("<bundled>:")
        ? trimmed.slice("<bundled>:".length)
        : trimmed.slice("bundled://".length)
    ) ?? trimmed
  }
  if (trimmed.startsWith("skill://")) {
    const norm = normalizeSkillMentionPath(trimmed)
    if (norm === undefined) return trimmed
    if (norm.startsWith("<bundled>:")) return norm
    const encoded = encodePathForSkillUri(norm)
    return encoded.startsWith("/") ? `skill://${encoded}` : `skill:///${encoded}`
  }
  const normalized = WINDOWS_DRIVE_PATH_RE.test(trimmed)
    ? stripTrailingSeparators(path.posix.normalize(normalizeWindowsSlashes(trimmed)))
    : stripTrailingSeparators(path.posix.normalize(trimmed))
  const encoded = encodePathForSkillUri(normalized)
  return encoded.startsWith("/") ? `skill://${encoded}` : `skill:///${encoded}`
}

// ---------------------------------------------------------------------------
// Slug Validation & Markdown / Shell False-Positive Guards
// ---------------------------------------------------------------------------

export function isValidPlainSkillSlug(candidate: string): boolean {
  if (candidate.length === 0) return false
  if (BLOCKED_SHELL_VARS.has(candidate) || ALL_CAPS_ENV_RE.test(candidate)) {
    return false
  }
  if (!PLAIN_SKILL_SLUG_RE.test(candidate)) {
    return false
  }
  if (!LOWERCASE_ASCII_RE.test(candidate)) {
    return false
  }
  if (DIGIT_START_RE.test(candidate)) {
    if (
      NUMERIC_OR_UNIT_LITERAL_RE.test(candidate) ||
      HEX_BIN_OCT_LITERAL_RE.test(candidate) ||
      SCIENTIFIC_NUMBER_RE.test(candidate)
    ) {
      return false
    }
  }
  return true
}

function isAllowedPlainMentionPrefix(prev: string | undefined): boolean {
  if (prev === undefined) return true
  if (/\s/.test(prev)) return true
  return ALLOWED_PLAIN_PREFIX_PUNCT.has(prev)
}

function isEscapedByBackslash(text: string, boundStart: number, index: number): boolean {
  let backslashes = 0
  let p = index - 1
  while (p >= boundStart && text[p] === "\\") {
    backslashes += 1
    p -= 1
  }
  return backslashes % 2 === 1
}

interface LineSpan {
  readonly content: string
  readonly startOffset: number
  readonly endOffset: number
}

function splitLinesWithOffsets(prompt: string): ReadonlyArray<LineSpan> {
  const lines: Array<LineSpan> = []
  let lineStart = 0
  for (let i = 0; i < prompt.length; i += 1) {
    if (prompt[i] === "\n") {
      const hasCr = i > lineStart && prompt[i - 1] === "\r"
      const lineEnd = hasCr ? i - 1 : i
      lines.push({
        content: prompt.slice(lineStart, lineEnd),
        startOffset: lineStart,
        endOffset: lineEnd
      })
      lineStart = i + 1
    }
  }
  lines.push({
    content: prompt.slice(lineStart),
    startOffset: lineStart,
    endOffset: prompt.length
  })
  return lines
}

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
const BLOCKQUOTE_LINE_RE = /^\s*>/
const BLANK_LINE_RE = /^[ \t]*$/

interface TryLinkedResult {
  readonly token?: ParsedLinkedSkillMentionToken | undefined
  readonly nextIndex: number
}

function tryParseLinkedMentionOrWebLink(
  prompt: string,
  openBracketIdx: number,
  paraEnd: number
): TryLinkedResult | undefined {
  // Must begin with `[$`
  if (openBracketIdx + 2 >= paraEnd || prompt[openBracketIdx + 1] !== "$") {
    return undefined
  }
  let cursor = openBracketIdx + 2
  while (cursor < paraEnd && /[A-Za-z0-9._-]/.test(prompt[cursor]!)) {
    cursor += 1
  }
  const rawName = prompt.slice(openBracketIdx + 2, cursor)
  if (!LINKED_SKILL_NAME_RE.test(rawName)) {
    return undefined
  }
  if (cursor + 1 >= paraEnd || prompt[cursor] !== "]" || prompt[cursor + 1] !== "(") {
    return undefined
  }

  const targetStart = cursor + 2
  let scan = targetStart

  // Handle optional CommonMark `<...>` destination (excluding `<bundled>:...` which has no closing `>`)
  let closeParenIdx = -1
  if (
    scan < paraEnd &&
    prompt[scan] === "<" &&
    !prompt.slice(scan, Math.min(paraEnd, scan + 10)).toLowerCase().startsWith("<bundled>:")
  ) {
    let angleEnd = scan + 1
    while (angleEnd < paraEnd && prompt[angleEnd] !== ">" && prompt[angleEnd] !== "\n" && prompt[angleEnd] !== "\r") {
      angleEnd += 1
    }
    if (angleEnd < paraEnd && prompt[angleEnd] === ">" && angleEnd + 1 < paraEnd && prompt[angleEnd + 1] === ")") {
      closeParenIdx = angleEnd + 1
    }
  }

  if (closeParenIdx === -1) {
    let parenDepth = 1
    while (scan < paraEnd) {
      const ch = prompt[scan]!
      if (ch === "\n" || ch === "\r") {
        return undefined
      }
      if (ch === "\\" && scan + 1 < paraEnd && (prompt[scan + 1] === "(" || prompt[scan + 1] === ")")) {
        scan += 2
        continue
      }
      if (ch === "(") {
        parenDepth += 1
      } else if (ch === ")") {
        parenDepth -= 1
        if (parenDepth === 0) {
          closeParenIdx = scan
          break
        }
      }
      scan += 1
    }
  }

  if (closeParenIdx === -1) {
    return undefined
  }

  const rawTarget = prompt.slice(targetStart, closeParenIdx).trim()
  const normalizedPath = normalizeSkillMentionPath(rawTarget)
  if (normalizedPath === undefined) {
    // Valid `[$-label](non-skill-url)` (e.g. `[$pricing](https://...)`) — skip over the link cleanly.
    return { nextIndex: closeParenIdx + 1 }
  }

  return {
    token: {
      kind: "linked",
      name: rawName,
      target: rawTarget,
      path: normalizedPath,
      rawText: prompt.slice(openBracketIdx, closeParenIdx + 1),
      startOffset: openBracketIdx,
      endOffset: closeParenIdx + 1
    },
    nextIndex: closeParenIdx + 1
  }
}

function scanParagraphForSkillTokens(
  prompt: string,
  paraStart: number,
  paraEnd: number,
  out: Array<ParsedSkillMentionToken>
): void {
  let i = paraStart
  while (i < paraEnd) {
    const ch = prompt[i]!

    // 1. Inline backtick code spans (matching exact N opening & closing backticks in paragraph)
    if (ch === "`" && !isEscapedByBackslash(prompt, paraStart, i)) {
      let tickEnd = i
      while (tickEnd < paraEnd && prompt[tickEnd] === "`") {
        tickEnd += 1
      }
      const tickLen = tickEnd - i
      let search = tickEnd
      let closingEnd = -1
      while (search < paraEnd) {
        if (prompt[search] === "`") {
          let runEnd = search
          while (runEnd < paraEnd && prompt[runEnd] === "`") {
            runEnd += 1
          }
          if (runEnd - search === tickLen) {
            closingEnd = runEnd
            break
          }
          search = runEnd
          continue
        }
        search += 1
      }
      i = closingEnd !== -1 ? closingEnd : tickEnd
      continue
    }

    // 2. Explicit linked mention `[$name](skill:///...)`
    if (
      ch === "[" &&
      !isEscapedByBackslash(prompt, paraStart, i) &&
      (i === 0 || prompt[i - 1] !== "!")
    ) {
      const linked = tryParseLinkedMentionOrWebLink(prompt, i, paraEnd)
      if (linked !== undefined) {
        if (linked.token !== undefined) {
          out.push(linked.token)
        }
        i = linked.nextIndex
        continue
      }
    }

    // 3. Plain `$skill-name` mention
    if (ch === "$") {
      const prev = i > 0 ? prompt[i - 1] : undefined
      if (!isAllowedPlainMentionPrefix(prev)) {
        i += 1
        continue
      }
      const bodyStart = i + 1
      if (bodyStart >= paraEnd || !/[A-Za-z0-9]/.test(prompt[bodyStart]!)) {
        i += 1
        continue
      }

      let rawEnd = bodyStart
      while (rawEnd < paraEnd) {
        const c = prompt[rawEnd]!
        if (/[A-Za-z0-9._-]/.test(c)) {
          rawEnd += 1
          continue
        }
        // Keep comma-grouped numbers together so `$1,000.50` is rejected as a single numeric token
        if (
          c === "," &&
          rawEnd > bodyStart &&
          DIGIT_START_RE.test(prompt[rawEnd - 1]!) &&
          rawEnd + 1 < paraEnd &&
          DIGIT_START_RE.test(prompt[rawEnd + 1]!)
        ) {
          rawEnd += 1
          continue
        }
        break
      }

      let trimmedEnd = rawEnd
      while (trimmedEnd > bodyStart && prompt[trimmedEnd - 1] === ".") {
        trimmedEnd -= 1
      }

      const nextChar = trimmedEnd < paraEnd ? prompt[trimmedEnd] : undefined
      if (nextChar !== undefined && DISALLOWED_PLAIN_SUFFIX_CHARS.has(nextChar)) {
        i = rawEnd
        continue
      }

      const candidate = prompt.slice(bodyStart, trimmedEnd)
      if (isValidPlainSkillSlug(candidate)) {
        out.push({
          kind: "plain",
          name: candidate,
          rawText: prompt.slice(i, trimmedEnd),
          startOffset: i,
          endOffset: trimmedEnd
        })
      }

      i = rawEnd
      continue
    }

    i += 1
  }
}

/**
 * Extract all inline `$skill` and `[$skill](skill:///...)` tokens from `prompt`,
 * skipping fenced code blocks, inline code spans, Markdown blockquotes, shell
 * variables (`$PATH`, `$0`..`$9`, `$ARGUMENTS`, `ALL_CAPS`), and currency/numeric literals.
 */
export function extractSkillMentionTokens(prompt: string): ReadonlyArray<ParsedSkillMentionToken> {
  if (prompt.length === 0 || !prompt.includes("$")) {
    return []
  }

  const lines = splitLinesWithOffsets(prompt)
  const tokens: Array<ParsedSkillMentionToken> = []

  let openFence: { readonly char: string; readonly length: number } | undefined
  let paraStart: number | undefined
  let paraEnd: number | undefined

  const flushParagraph = (): void => {
    if (paraStart !== undefined && paraEnd !== undefined && paraEnd > paraStart) {
      scanParagraphForSkillTokens(prompt, paraStart, paraEnd, tokens)
    }
    paraStart = undefined
    paraEnd = undefined
  }

  for (const line of lines) {
    if (openFence !== undefined) {
      const closeMatch = FENCE_CLOSE_RE.exec(line.content)
      if (
        closeMatch?.[1] !== undefined &&
        closeMatch[1][0] === openFence.char &&
        closeMatch[1].length >= openFence.length
      ) {
        openFence = undefined
      }
      continue
    }

    if (BLOCKQUOTE_LINE_RE.test(line.content)) {
      flushParagraph()
      continue
    }

    const fenceMatch = FENCE_OPEN_RE.exec(line.content)
    if (fenceMatch?.[1] !== undefined) {
      const fenceRun = fenceMatch[1]
      const fenceChar = fenceRun[0]!
      const infoString = fenceMatch[2] ?? ""
      // CommonMark §4.5: backtick code fence info strings cannot contain backticks
      if (fenceChar !== "`" || !infoString.includes("`")) {
        flushParagraph()
        openFence = { char: fenceChar, length: fenceRun.length }
        continue
      }
    }

    if (BLANK_LINE_RE.test(line.content)) {
      flushParagraph()
      continue
    }

    if (paraStart === undefined) {
      paraStart = line.startOffset
    }
    paraEnd = line.endOffset
  }

  flushParagraph()
  return tokens
}

// ---------------------------------------------------------------------------
// Canonical Identity & Deterministic Skill Resolution
// ---------------------------------------------------------------------------

function isVirtualBundledPath(p: string): boolean {
  const lower = p.trim().toLowerCase()
  return lower.startsWith("<bundled>:") || lower.startsWith("bundled://")
}

function expandPathForms(normalizedPath: string): ReadonlyArray<string> {
  if (isVirtualBundledPath(normalizedPath)) {
    const normBundled =
      normalizeSkillMentionPath(normalizedPath) ?? normalizedPath.trim()
    return [normBundled, normBundled.toLowerCase()]
  }

  const clean = stripTrailingSeparators(normalizedPath)
  const forms = new Set<string>()

  const addFileAndDir = (p: string): void => {
    const stripped = stripTrailingSeparators(p)
    forms.add(stripped)
    if (stripped.toLowerCase().endsWith("/skill.md")) {
      const dir = stripTrailingSeparators(stripped.slice(0, -"/skill.md".length))
      if (dir.length > 0) forms.add(dir)
    } else {
      forms.add(`${stripped}/SKILL.md`)
    }
  }

  addFileAndDir(clean)

  if (!WINDOWS_DRIVE_PATH_RE.test(clean) && clean.startsWith("/")) {
    const fileCandidate = clean.toLowerCase().endsWith("/skill.md") ? clean : `${clean}/SKILL.md`
    const dirCandidate = clean.toLowerCase().endsWith("/skill.md")
      ? stripTrailingSeparators(clean.slice(0, -"/skill.md".length))
      : clean
    addFileAndDir(safeRealpath(fileCandidate))
    if (dirCandidate.length > 0) {
      const realDir = safeRealpath(dirCandidate)
      addFileAndDir(realDir)
    }
  }

  return Array.from(forms)
}

function canonicalSkillIdentity(skill: MentionableSkill): string {
  const rawPrimary =
    skill.realPath !== undefined && skill.realPath.trim().length > 0
      ? skill.realPath.trim()
      : skill.skillPath.trim()

  if (rawPrimary.length === 0) {
    return `${skill.name.trim().toLowerCase()}::`
  }

  if (isVirtualBundledPath(rawPrimary)) {
    const norm = normalizeSkillMentionPath(rawPrimary) ?? rawPrimary
    return norm.toLowerCase()
  }

  const normalized = normalizeSkillMentionPath(rawPrimary)
  if (normalized !== undefined) {
    const fileCandidate = normalized.toLowerCase().endsWith("/skill.md")
      ? normalized
      : `${normalized}/SKILL.md`
    if (WINDOWS_DRIVE_PATH_RE.test(fileCandidate)) {
      return fileCandidate.toLowerCase()
    }
    return safeRealpath(fileCandidate)
  }

  return `${skill.name.trim().toLowerCase()}::${rawPrimary}`
}

function isSkillEligible(
  skill: MentionableSkill,
  includeNonUserInvocable: boolean
): boolean {
  if (skill.enabled === false) return false
  if (!includeNonUserInvocable && skill.userInvocable === false) return false
  return skill.name.trim().length > 0
}

function collectSkillLookupKeys(skill: MentionableSkill): ReadonlyArray<string> {
  const keys = new Set<string>()
  for (const raw of [skill.skillPath, skill.realPath]) {
    if (raw === undefined || raw.trim().length === 0) continue
    const norm = normalizeSkillMentionPath(raw)
    if (norm !== undefined) {
      for (const form of expandPathForms(norm)) {
        keys.add(form)
      }
    } else {
      keys.add(raw.trim())
    }
  }
  return Array.from(keys)
}

function normalizeMcpSlugs(
  raw: ReadonlySet<string> | ReadonlyArray<string> | undefined
): ReadonlySet<string> {
  const set = new Set<string>()
  if (!raw) return set
  for (const slug of raw) {
    const clean = slug.trim().toLowerCase()
    if (clean.length > 0) set.add(clean)
  }
  return set
}

/**
 * Resolve inline `$skill` / `[$skill](skill:///...)` tokens and optional structured
 * `UserSkillMention` items deterministically against discovered skills.
 */
export function resolveSkillMentions<TSkill extends MentionableSkill = MentionableSkill>(
  prompt: string,
  skills: ReadonlyArray<TSkill>,
  options: ResolveSkillMentionsOptions = {}
): ResolveSkillMentionsResult<TSkill> {
  const includeNonUserInvocable = options.includeNonUserInvocable === true
  const mcpSlugs = normalizeMcpSlugs(options.mcpConnectorSlugs)
  const parsedTokens = extractSkillMentionTokens(prompt)

  // Deduplicate eligible skills by canonical identity (preserving discovery precedence order)
  const eligibleSkills: Array<{ readonly skill: TSkill; readonly identity: string }> = []
  const seenEligibleIdentities = new Set<string>()
  for (const skill of skills) {
    if (!isSkillEligible(skill, includeNonUserInvocable)) continue
    const identity = canonicalSkillIdentity(skill)
    if (seenEligibleIdentities.has(identity)) continue
    seenEligibleIdentities.add(identity)
    eligibleSkills.push({ skill, identity })
  }

  // Index by path forms and by lowercase name
  const byPathKey = new Map<string, { readonly skill: TSkill; readonly identity: string }>()
  const byLowerName = new Map<
    string,
    Array<{ readonly skill: TSkill; readonly identity: string }>
  >()

  for (const entry of eligibleSkills) {
    for (const key of collectSkillLookupKeys(entry.skill)) {
      if (!byPathKey.has(key)) {
        byPathKey.set(key, entry)
      }
    }
    const nameKey = entry.skill.name.trim().toLowerCase()
    const bucket = byLowerName.get(nameKey)
    if (bucket !== undefined) {
      bucket.push(entry)
    } else {
      byLowerName.set(nameKey, [entry])
    }
  }

  const findByTargetPath = (
    rawTarget: string
  ): { readonly skill: TSkill; readonly identity: string } | undefined => {
    const norm = normalizeSkillMentionPath(rawTarget)
    if (norm !== undefined) {
      for (const form of expandPathForms(norm)) {
        const hit = byPathKey.get(form)
        if (hit !== undefined) return hit
      }
      return undefined
    }
    return byPathKey.get(rawTarget.trim())
  }

  const resolved: Array<ResolvedSkillMention<TSkill>> = []
  const resolvedIdentities = new Set<string>()
  const explicitlyDisambiguatedNames = new Set<string>()
  const ambiguous: Array<AmbiguousSkillMention<TSkill>> = []
  const seenAmbiguousNames = new Set<string>()
  const unresolvedStructured: Array<UserSkillMention> = []

  const pushResolved = (
    entry: { readonly skill: TSkill; readonly identity: string },
    mentionKind: "plain" | "linked" | "structured",
    rawText?: string
  ): void => {
    if (resolvedIdentities.has(entry.identity)) return
    resolvedIdentities.add(entry.identity)
    resolved.push({
      skill: entry.skill,
      mentionKind,
      ...(rawText !== undefined ? { rawText } : {})
    })
  }

  // 1. Resolve structured mentions first (preserving client-specified order)
  if (options.structuredMentions !== undefined) {
    for (const item of options.structuredMentions) {
      const hasPath = item.path !== undefined && item.path.trim().length > 0
      if (hasPath) {
        const matched = findByTargetPath(item.path!)
        if (matched !== undefined) {
          explicitlyDisambiguatedNames.add(matched.skill.name.trim().toLowerCase())
          pushResolved(matched, "structured")
        } else {
          unresolvedStructured.push(item)
        }
        continue
      }

      const nameKey = item.name.replace(/^\$/, "").trim().toLowerCase()
      if (nameKey.length === 0) {
        unresolvedStructured.push(item)
        continue
      }
      const candidates = byLowerName.get(nameKey)
      if (candidates === undefined || candidates.length !== 1) {
        unresolvedStructured.push(item)
        continue
      }
      pushResolved(candidates[0]!, "structured")
    }
  }

  // 2. Resolve inline tokens in left-to-right prompt order
  for (const token of parsedTokens) {
    if (token.kind === "linked") {
      const matched = findByTargetPath(token.path)
      if (matched !== undefined) {
        pushResolved(matched, "linked", token.rawText)
      }
      continue
    }

    const nameKey = token.name.trim().toLowerCase()
    if (mcpSlugs.has(nameKey)) {
      continue
    }

    const candidates = byLowerName.get(nameKey)
    if (candidates === undefined || candidates.length === 0) {
      continue
    }

    if (candidates.length === 1) {
      pushResolved(candidates[0]!, "plain", token.rawText)
      continue
    }

    // 2+ distinct enabled skills share `nameKey` across different canonical paths
    if (explicitlyDisambiguatedNames.has(nameKey)) {
      continue
    }
    if (!seenAmbiguousNames.has(nameKey)) {
      seenAmbiguousNames.add(nameKey)
      const candidateSkills = candidates.map((c) => c.skill)
      const formattedLinks = candidateSkills
        .map((c) => `[$${c.name}](${toSkillMentionUri(c.skillPath)})`)
        .join(" or ")
      ambiguous.push({
        name: candidates[0]!.skill.name,
        rawText: token.rawText,
        candidates: candidateSkills,
        disambiguationHint: `Multiple skills named "$${candidates[0]!.skill.name}" are enabled; disambiguate with ${formattedLinks}.`
      })
    }
  }

  return {
    resolved,
    ambiguous,
    unresolvedStructured,
    parsedTokens
  }
}

/**
 * Format a skill for TUI `$` popup insertion:
 * - `"$name "` when unique across enabled user-invocable skills (and valid plain slug)
 * - `"[$name](skill:///...) "` when duplicate names exist or explicit linking is required
 */
export function formatSkillMentionInsertion(
  skill: MentionableSkill,
  allEnabledSkills: ReadonlyArray<MentionableSkill>
): string {
  const nameKey = skill.name.trim().toLowerCase()
  const distinctIdentities = new Set<string>()
  for (const entry of allEnabledSkills) {
    if (!isSkillEligible(entry, false)) continue
    if (entry.name.trim().toLowerCase() === nameKey) {
      distinctIdentities.add(canonicalSkillIdentity(entry))
    }
  }

  if (distinctIdentities.size <= 1 && isValidPlainSkillSlug(skill.name.trim())) {
    return `$${skill.name.trim()} `
  }

  return `[$${skill.name.trim()}](${toSkillMentionUri(skill.skillPath)}) `
}
