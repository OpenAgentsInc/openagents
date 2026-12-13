import fs from "node:fs"
import os from "node:os"
import path from "node:path"

// ============================================================================
// 2. macOS TCC & Global Filesystem Scan Guard (`git-guard.coax`)
// ============================================================================

const TCC_REL_PREFIXES = [
  "desktop",
  "documents",
  "downloads",
  "photos",
  "pictures",
  "movies",
  "music",
  "library/mail",
  "library/messages",
  "library/calendars",
  "library/contacts",
  "library/reminders",
  "library/safari",
  "library/homekit",
  "library/identityservices",
  "library/personalizationportrait",
  "library/suggestions",
  "library/cookies",
  "library/photos",
  "library/containers",
  "library/group containers",
  "library/mobile documents",
  "library/application support/addressbook",
  "library/application support/callhistorydb",
  "library/application support/mobilesync",
  "library/application support/com.apple.tcc",
  "library/application support/fileprovider",
  "library/application support/clouddocs"
]

const isPathInsideCwd = (targetAbs: string, cwdAbs: string): boolean => {
  const normCwd = path.resolve(cwdAbs)
  const normTarget = path.resolve(targetAbs)
  return normTarget === normCwd || normTarget.startsWith(`${normCwd}${path.sep}`)
}

const isBroadOrTccPath = (rawTarget: string, cwd: string, homeDir: string): string | null => {
  const trimmed = rawTarget.trim().replace(/^['"]|['"]$/g, "")
  if (!trimmed) return null
  if (trimmed === "/" || trimmed === "/Users" || trimmed === "/Volumes" || trimmed === "/System/Volumes/Data") {
    return trimmed
  }
  if (trimmed === "~" || trimmed === "~/" || trimmed === "$HOME" || trimmed === "${HOME}" || trimmed === homeDir || trimmed === `${homeDir}/`) {
    return trimmed
  }
  let expanded = trimmed
  if (trimmed.startsWith("~/")) expanded = path.join(homeDir, trimmed.slice(2))
  else if (trimmed.startsWith("$HOME/")) expanded = path.join(homeDir, trimmed.slice(6))
  else if (trimmed.startsWith("${HOME}/")) expanded = path.join(homeDir, trimmed.slice(8))

  const abs = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(cwd, expanded)
  if (isPathInsideCwd(abs, cwd)) return null

  const normHome = path.resolve(homeDir)
  if (abs === "/" || abs === "/Users" || abs === "/Volumes" || abs === "/System/Volumes/Data" || abs === normHome) {
    return trimmed
  }
  if (abs.startsWith(`${normHome}${path.sep}`)) {
    const rel = abs.slice(normHome.length + 1).replace(/\\/g, "/").toLowerCase()
    if (rel === "library" || rel === "library/application support") return trimmed
    for (const prefix of TCC_REL_PREFIXES) {
      if (rel === prefix || rel.startsWith(`${prefix}/`)) return trimmed
    }
  }
  return null
}

export interface TccAndConfinementOptions {
  readonly confineCwd?: boolean | undefined
  readonly allowedReadPrefixes?: ReadonlyArray<string> | undefined
  readonly allowedWritePrefixes?: ReadonlyArray<string> | undefined
  readonly readOnlyManagedPrefixes?: ReadonlyArray<string> | undefined
}

const canonicalizeForPrefixMatch = (rawPath: string): string => {
  const stripped = rawPath.replace(/\/\*+$/, "")
  const resolved = path.resolve(stripped)
  try {
    return fs.realpathSync(resolved)
  } catch {
    // Target file may not exist yet (e.g. write attempt); resolve deepest existing ancestor.
    let cur = resolved
    const suffixParts: Array<string> = []
    for (let depth = 0; depth < 8; depth++) {
      const parent = path.dirname(cur)
      if (parent === cur) break
      suffixParts.unshift(path.basename(cur))
      cur = parent
      try {
        const realAncestor = fs.realpathSync(cur)
        return path.join(realAncestor, ...suffixParts)
      } catch {
        // continue climbing
      }
    }
    return resolved
  }
}

export const isAllowedExtraPrefix = (absPath: string, prefixes?: ReadonlyArray<string>): boolean => {
  if (!prefixes || prefixes.length === 0) return false
  const normTarget = canonicalizeForPrefixMatch(absPath)
  for (const rawPrefix of prefixes) {
    if (!rawPrefix) continue
    const normPref = canonicalizeForPrefixMatch(rawPrefix)
    if (normTarget === normPref || normTarget.startsWith(`${normPref}${path.sep}`)) {
      return true
    }
  }
  return false
}

const expandUserPath = (rawTarget: string, cwd: string, homeDir: string): string => {
  const trimmed = rawTarget.trim().replace(/^['"]|['"]$/g, "")
  if (trimmed === "~" || trimmed === "~/") return path.resolve(homeDir)
  if (trimmed.startsWith("~/")) return path.resolve(homeDir, trimmed.slice(2))
  if (trimmed === "$HOME" || trimmed === "${HOME}") return path.resolve(homeDir)
  if (trimmed.startsWith("$HOME/")) return path.resolve(homeDir, trimmed.slice(6))
  if (trimmed.startsWith("${HOME}/")) return path.resolve(homeDir, trimmed.slice(8))
  return path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(cwd, trimmed)
}

/**
 * Lightweight pre-execution TCC/global-scan & CWD-confinement guard ported from `coax/lib/microcoder/git-guard.coax`.
 * Blocks broad filesystem walks targeting `/`, `~`, `$HOME`, `/Users`, `/Volumes`, `~/Library`,
 * or macOS TCC-protected folders (`Desktop`, `Documents`, `Downloads`, `Photos`, etc.) outside `cwd`,
 * and enforces strict workspace confinement when `confineCwd` (`OA_AGENT_CONFINE_CWD=1`) is set.
 * Returns a refusal message if blocked, or `null` if permitted.
 */
export const checkBroadOrTccScan = (
  toolName: string,
  input: unknown,
  cwd: string,
  homeDir: string = os.homedir(),
  opts?: TccAndConfinementOptions
): string | null => {
  if (toolName.startsWith("github_")) return null
  const rec = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {}
  const str = (k: string): string => (typeof rec[k] === "string" ? rec[k]!.trim() : "")
  const confineCwd = opts?.confineCwd ?? false
  const isReadOnlyTool =
    toolName === "read" || toolName === "read_pdf" || toolName === "glob" || toolName === "grep"

  // Enforce TCC and optional CWD confinement across any path-carrying argument (direct or dynamic/MCP tool).
  for (const key of ["path", "filePath", "directory", "cwd", "workdir"] as const) {
    const candidate = str(key)
    if (!candidate) continue
    const tccHit = isBroadOrTccPath(candidate, cwd, homeDir)
    if (tccHit) {
      return `Refused: ${toolName} targets broad/TCC path (${tccHit}) outside the workspace (${cwd}), which triggers macOS permission prompts. Stay inside the workspace or target a narrow path.`
    }
    if (!isReadOnlyTool && opts?.readOnlyManagedPrefixes && opts.readOnlyManagedPrefixes.length > 0) {
      const resolvedManaged = expandUserPath(candidate, cwd, homeDir)
      if (isAllowedExtraPrefix(resolvedManaged, opts.readOnlyManagedPrefixes)) {
        return `Refused: ${toolName} cannot modify system-managed read-only session artifacts (${candidate}). Use read or grep only.`
      }
    }
    if (confineCwd) {
      const resolvedAbs = expandUserPath(candidate, cwd, homeDir)
      const allowedExtra = isReadOnlyTool
        ? isAllowedExtraPrefix(resolvedAbs, opts?.allowedReadPrefixes) ||
          isAllowedExtraPrefix(resolvedAbs, opts?.allowedWritePrefixes)
        : isAllowedExtraPrefix(resolvedAbs, opts?.allowedWritePrefixes)
      if (!isPathInsideCwd(resolvedAbs, cwd) && !allowedExtra) {
        return `Refused: ${toolName} path (${candidate}) escapes confined workspace (${cwd}) under OA_AGENT_CONFINE_CWD=1.`
      }
    }
  }

  if (toolName === "glob" || toolName === "grep") {
    const pattern = str("pattern")
    if (/^(?:\/|~|\$HOME|\$\{HOME\})\/?\*\*/.test(pattern)) {
      return `Refused: ${toolName} pattern (${pattern}) recursively walks outside the workspace. Scope patterns to the workspace (${cwd}).`
    }
    if (confineCwd && pattern.startsWith("..")) {
      return `Refused: ${toolName} pattern (${pattern}) escapes confined workspace (${cwd}) under OA_AGENT_CONFINE_CWD=1.`
    }
    return null
  }

  if (toolName !== "shell" && toolName !== "bash") return null
  const cmd = str("command")
  if (!cmd) return null

  // Global Spotlight / locate commands
  if (/(?:^|[;&|]\s*)(?:mdfind|locate)\b/.test(cmd)) {
    return "Refused: `mdfind`/`locate` searches globally across the whole filesystem outside the workspace, which is slow and triggers macOS permission prompts. Stay inside the workspace."
  }

  // Unquoted recursive shell globs over broad roots (/**/, ~/**)
  if (/(?:^|\s)(?:\/|~|\$HOME|\$\{HOME\})\/\*\*/.test(cmd)) {
    return "Refused: recursive glob over `/` or `~` walks outside the workspace and triggers macOS TCC prompts. Scope your command to the workspace."
  }

  // Python os.walk/Path.rglob on `/` or `~` or `/Users`
  if (/\bpython3?\b/.test(cmd) && /(?:os\.walk|rglob|glob\.glob)\s*\(\s*['"](?:\/|~|\/Users|\/Volumes)['"]/.test(cmd)) {
    return "Refused: python global filesystem walk over `/`, `~`, `/Users`, or `/Volumes` is blocked outside the workspace."
  }

  // Inspect segments split on shell separators for scan commands (find, fd, rg, grep -r, ls -R, ls ~/*, tree, du)
  const segments = cmd.split(/&&|\|\||;|\|/)
  for (const seg of segments) {
    const tokens = seg.trim().split(/\s+/).filter(Boolean)
    if (tokens.length === 0) continue
    // Skip leading env assignments like FOO=1
    let idx = 0
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]!)) idx++
    if (idx >= tokens.length) continue
    const prog = path.basename(tokens[idx]!)
    const rest = tokens.slice(idx + 1)

    const isScanner =
      prog === "find" ||
      prog === "fd" ||
      prog === "rg" ||
      prog === "tree" ||
      prog === "du" ||
      (prog === "grep" && rest.some((t) => /^-[A-Za-z]*[rR]/.test(t) || t === "--recursive")) ||
      (prog === "ls" &&
        (rest.some((t) => /^-[A-Za-z]*R/.test(t)) ||
          rest.some((t) => /^(?:~|\$HOME|\$\{HOME\})\/\*$/.test(t))))

    if (!isScanner) continue
    for (const arg of rest) {
      if (arg.startsWith("-")) continue
      // Skip `ls ~/*` wildcard suffix before checking broad root
      const cleaned = arg.replace(/\/\*+$/, "") || "/"
      const hit = isBroadOrTccPath(cleaned, cwd, homeDir)
      if (hit) {
        return `Refused: \`${prog}\` targets broad/TCC path (${hit}) outside the workspace (${cwd}), which walks system/home folders or triggers macOS permission prompts (Photos, Desktop, Documents, Downloads). Nothing ran. Stay inside the workspace or target a specific narrow path.`
      }
    }
  }
  return null
}

// ============================================================================
// 3. Compact-Bench Exact High-Value Anchors + Head/Tail Shrinker (`2610.31710`)
// ============================================================================

const isAnchorTokChar = (ch: string): boolean => /[A-Za-z0-9_./:=+-]/.test(ch)

export const isHighValueAnchorToken = (tok: string): boolean => {
  if (tok.length < 4 || tok.length > 96) return false
  let hasUpper = false
  let hasLower = false
  let hasDigit = false
  let hasUnder = false
  let hasDash = false
  let hasDot = false
  let hasSlash = false
  let hasEq = false
  let allDigits = true
  let allHex = true
  let hasHexLetter = false

  for (let i = 0; i < tok.length; i++) {
    const c = tok[i]!
    if (c >= "A" && c <= "Z") {
      hasUpper = true
      allDigits = false
      if (c <= "F") hasHexLetter = true
      else allHex = false
    } else if (c >= "a" && c <= "z") {
      hasLower = true
      allDigits = false
      if (c <= "f") hasHexLetter = true
      else allHex = false
    } else if (c >= "0" && c <= "9") {
      hasDigit = true
    } else {
      allDigits = false
      allHex = false
      if (c === "_") hasUnder = true
      else if (c === "-") hasDash = true
      else if (c === ".") hasDot = true
      else if (c === "/") hasSlash = true
      else if (c === "=") hasEq = true
    }
  }

  // Hex commit SHAs (7-40 hex chars with both digits and hex letters, e.g. 9f4c2b8e1a)
  if (allHex && hasDigit && hasHexLetter && tok.length >= 7 && tok.length <= 40) return true
  // File path or dotted filename (e.g. config/rate_limits.json, ledger.py, RELEASE_NOTE.md)
  if (hasDot && (hasLower || hasUpper) && tok[0] !== "." && tok[tok.length - 1] !== ".") return true
  if (hasSlash && (hasLower || hasUpper) && tok.length >= 5) return true
  // KEY=VALUE pairs (e.g. DIAG_TOKEN=DELTA-8841)
  if (hasEq && tok[0] !== "=" && tok[tok.length - 1] !== "=") return true
  // UPPER_SNAKE_CASE or TICKET-123 identifiers
  if (hasUpper && !hasLower && (hasUnder || hasDash) && tok.length >= 5) return true
  if (hasUpper && hasDigit && (hasDash || hasUnder)) return true
  // Exact 4+ digit numeric constants/thresholds (e.g. 4250, 8841)
  if (allDigits && tok.length >= 4) return true
  return false
}

/**
 * Extracts deduplicated high-value exact identifiers (commit SHAs, ticket IDs, KEY=VALUE tokens,
 * UPPER_SNAKE constants, file paths, 4+ digit numbers) from text.
 * Ported from `fww_extract_anchors_from_text` (`arXiv:2610.31710` — SHIP +66.7 pp).
 */
export const extractHighValueAnchors = (
  text: string,
  maxChars = 1800,
  maxCount = 40,
  existing?: Set<string> | undefined
): Array<string> => {
  const seen = existing ?? new Set<string>()
  const out: Array<string> = []
  let usedChars = 0
  let i = 0
  while (i < text.length && usedChars + 16 < maxChars && seen.size < maxCount) {
    while (i < text.length && !isAnchorTokChar(text[i]!)) i++
    const s0 = i
    while (i < text.length && isAnchorTokChar(text[i]!)) i++
    let a = s0
    let b = i
    while (b > a && (text[b - 1] === "." || text[b - 1] === ":" || text[b - 1] === "-" || text[b - 1] === "/")) b--
    while (a < b && (text[a] === "." || text[a] === ":" || text[a] === "-")) a++
    if (b > a) {
      const tok = text.slice(a, b)
      if (isHighValueAnchorToken(tok) && !seen.has(tok)) {
        seen.add(tok)
        out.push(tok)
        usedChars += tok.length + 2
      }
    }
  }
  return out
}

/**
 * Head+tail shrinker (70% head / 30% tail) preserving deep error tails and diagnostic tokens.
 * Ported from `fww_shrink_head_tail`.
 */
export const shrinkHeadTail = (src: string, maxChars: number, tag = "omitted"): string => {
  if (maxChars <= 0 || src.length <= maxChars) return src
  if (maxChars < 160) return src.slice(0, maxChars)
  const budget = maxChars - 96
  const headChars = Math.floor((budget * 7) / 10)
  const tailChars = budget - headChars
  const tailStart = src.length - tailChars
  if (tailStart <= headChars) return src
  const omitted = tailStart - headChars
  return `${src.slice(0, headChars)}\n... [${tag} ${omitted} chars] ...\n${src.slice(tailStart)}`
}

// ============================================================================
// 4. Break-Even Epoch Observation Masking (`2508.21433` + `2611.22238`)
// ============================================================================

/**
 * Closed-form break-even gate (`arXiv:2611.22238` Eq. 2):
 * Removing `removedBytes` before a suffix of `suffixBytes` with `remTurns` remaining turns
 * and cached-token price ratio `c = cacheCPct / 100` pays iff `R * c * B > (1 - c) * S`.
 * Ported from `fww_obs_mask_break_even`.
 */
export const obsMaskBreakEven = (
  removedBytes: number,
  suffixBytes: number,
  remTurns: number,
  cacheCPct: number
): boolean => {
  if (removedBytes <= 0 || remTurns <= 0) return false
  const c = cacheCPct < 0 ? 10 : cacheCPct
  if (c >= 100) return true
  if (c === 0) return false
  const rb = Math.floor((removedBytes + 63) / 64)
  const sb = Math.floor((suffixBytes + 63) / 64)
  return remTurns * c * rb > (100 - c) * sb
}

export interface ObsMaskToolResultLike {
  readonly id: string
  readonly name: string
  readonly text: string
  readonly isError: boolean
}

export const buildMaskedObservationStub = (
  toolName: string,
  text: string,
  isError: boolean
): string => {
  const anchors = extractHighValueAnchors(text, 320, 12)
  const errTag = isError ? ",err" : ""
  const anchorPart = anchors.length > 0 ? ` | anchors: ${anchors.join(", ")}` : ""
  return `[Observation masked: ${toolName || "tool"}${errTag}, ${text.length} bytes omitted${anchorPart}; re-run tool if full output needed]`
}

