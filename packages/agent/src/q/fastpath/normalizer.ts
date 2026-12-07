// Firm reason: 6 (Approved packages/ TypeScript Effect v4 workspace — Agent Q Fast-Path deterministic normalizer & Compound-Prompt Veto detector, #14448 Wave F1)
/**
 * Deterministic Fast-Path Normalizer & Compound-Prompt Veto Inspector
 * (`packages/agent/src/q/fastpath/normalizer.ts`, `FAST_PATH_RESPONSE_SPEC.md` §3.1 & §3.3).
 *
 * - Runs in `< 0.2 ms` with zero backtracking ReDoS regexes.
 * - Handles common phatic/status typos via bounded Damerau-Levenshtein `<= 1`
 *   on curated dictionary words of length `>= 4` (`"tehre"` -> `"there"`, `"helo"` -> `"hello"`).
 * - Never fuzzy-matches tokens `<= 3` chars (`"git"` cannot collide with `"got"`).
 */

export interface NormalizedFastPathInput {
  readonly raw: string
  readonly trimmed: string
  readonly rawCharCount: number
  readonly newlineCount: number
  readonly hasCodeFence: boolean
  readonly hasInlineCodeSymbol: boolean
  readonly hasStackTraceSignal: boolean
  readonly hasStructuredBraces: boolean
  readonly hasUrl: boolean
  readonly hasSlashCommand: boolean
  readonly hasInlineAtMention: boolean
  readonly hasPathLikeToken: boolean
  readonly hasCodeOrPathSignal: boolean
  readonly clauseCount: number
  readonly normalizedText: string
  readonly rawTokens: ReadonlyArray<string>
  readonly canonicalTokens: ReadonlyArray<string>
  readonly wordCount: number
  readonly detectedActionVerbs: ReadonlyArray<string>
}

const KNOWN_CODE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".coax",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".kt",
  ".swift",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hpp",
  ".json",
  ".jsonl",
  ".toml",
  ".yaml",
  ".yml",
  ".md",
  ".sh",
  ".bash",
  ".zsh",
  ".sql",
  ".html",
  ".css",
  ".scss",
  ".env",
  ".lock",
  ".proto",
  ".xml",
  ".txt",
  ".log",
  ".csv",
  ".diff",
  ".patch",
  ".dockerfile"
])

/**
 * Action/engineering verbs that veto fast-path interception unless explicitly
 * whitelisted by a read-only R1 lookup rule (`FP-LAW-001`).
 */
export const FASTPATH_ACTION_VETO_VERBS = new Set([
  "fix",
  "edit",
  "write",
  "create",
  "delete",
  "remove",
  "rm",
  "refactor",
  "debug",
  "implement",
  "build",
  "compile",
  "deploy",
  "push",
  "pull",
  "commit",
  "merge",
  "rebase",
  "checkout",
  "switch",
  "stash",
  "reset",
  "revert",
  "cherry",
  "explain",
  "analyze",
  "analyse",
  "review",
  "compare",
  "design",
  "spec",
  "plan",
  "search",
  "find",
  "grep",
  "rg",
  "install",
  "uninstall",
  "upgrade",
  "update",
  "run",
  "execute",
  "test",
  "tests",
  "benchmark",
  "migrate",
  "open",
  "close",
  "kill",
  "restart",
  "stop",
  "start",
  "spawn",
  "delegate",
  "summarize",
  "summarise",
  "audit",
  "inspect",
  "profile",
  "optimize",
  "optimise",
  "rewrite",
  "add",
  "change",
  "modify",
  "patch",
  "rename",
  "move",
  "copy",
  "fetch",
  "clone",
  "clean",
  "prune",
  "lint",
  "format",
  "typecheck",
  "check",
  "show",
  "list",
  "read",
  "diff",
  "help",
  "why",
  "how"
])

/** Explicit short abbreviation expansions (zero fuzzy edit distance on len <= 3). */
const SHORT_ABBREV_MAP: Readonly<Record<string, ReadonlyArray<string>>> = {
  u: ["you"],
  r: ["are"],
  ur: ["your"],
  thx: ["thanks"],
  ty: ["thanks"],
  tysm: ["thanks"],
  pls: ["please"],
  plz: ["please"],
  sup: ["whats", "up"],
  wru: ["where", "are", "you"],
  wyd: ["what", "are", "you", "doing"],
  hru: ["how", "are", "you"],
  gm: ["good", "morning"],
  gn: ["good", "night"],
  ok: ["ok"],
  okay: ["ok"],
  kk: ["ok"],
  k: ["ok"],
  yep: ["yes"],
  yeah: ["yes"],
  yup: ["yes"],
  im: ["i", "am"],
  "i'm": ["i", "am"],
  whats: ["what", "is"],
  "what's": ["what", "is"],
  whos: ["who", "is"],
  "who's": ["who", "is"],
  hows: ["how", "is"],
  "how's": ["how", "is"],
  wheres: ["where", "is"],
  "where's": ["where", "is"],
  youre: ["you", "are"],
  "you're": ["you", "are"],
  "we're": ["we", "are"],
  todays: ["today", "is"],
  "today's": ["today", "is"]
}

/** Curated dictionary of >= 4-char fast-path vocabulary eligible for Damerau-Levenshtein <= 1. */
const TYPO_CANONICAL_VOCAB: ReadonlyArray<string> = [
  "there",
  "here",
  "hello",
  "ready",
  "awake",
  "online",
  "alive",
  "working",
  "morning",
  "afternoon",
  "evening",
  "thanks",
  "thank",
  "appreciate",
  "awesome",
  "great",
  "sounds",
  "good",
  "nice",
  "cool",
  "going",
  "doing",
  "ping",
  "model",
  "using",
  "running",
  "locally",
  "local",
  "host",
  "inference",
  "branch",
  "status",
  "uncommitted",
  "changes",
  "clean",
  "tree",
  "dirty",
  "files",
  "changed",
  "commit",
  "latest",
  "last",
  "folder",
  "directory",
  "repo",
  "repository",
  "workspace",
  "where",
  "which",
  "what",
  "antigravity",
  "claude",
  "delegates",
  "delegate",
  "connected",
  "goal",
  "recap",
  "credit",
  "credits",
  "balance",
  "much",
  "time",
  "date",
  "today",
  "version",
  "openagents",
  "agent",
  "about",
  "check",
  "show",
  "current"
]

const TYPO_VOCAB_SET = new Set(TYPO_CANONICAL_VOCAB)

/**
 * Bounded Damerau-Levenshtein distance check: returns true iff optimal string alignment
 * distance between `a` and `b` is strictly `<= 1` (single substitution, insertion,
 * deletion, or adjacent character transposition).
 */
export const isDamerauLevenshteinAtMostOne = (a: string, b: string): boolean => {
  const la = a.length
  const lb = b.length
  if (Math.abs(la - lb) > 1) return false
  if (a === b) return true

  if (la === lb) {
    let firstDiff = -1
    let diffCount = 0
    for (let i = 0; i < la; i++) {
      if (a.charCodeAt(i) !== b.charCodeAt(i)) {
        diffCount += 1
        if (diffCount === 1) {
          firstDiff = i
        } else if (diffCount === 2) {
          // Only valid if adjacent transposition
          if (
            i === firstDiff + 1 &&
            a.charCodeAt(firstDiff) === b.charCodeAt(i) &&
            a.charCodeAt(i) === b.charCodeAt(firstDiff)
          ) {
            continue
          }
          return false
        } else {
          return false
        }
      }
    }
    return diffCount === 1 || diffCount === 2
  }

  // Insertion / deletion (|la - lb| === 1)
  const shorter = la < lb ? a : b
  const longer = la < lb ? b : a
  let i = 0
  let j = 0
  let skipped = false
  while (i < shorter.length && j < longer.length) {
    if (shorter.charCodeAt(i) === longer.charCodeAt(j)) {
      i += 1
      j += 1
    } else if (!skipped) {
      skipped = true
      j += 1
    } else {
      return false
    }
  }
  return true
}

/** Collapse >= 3 consecutive identical letters (`"heyyyyy"` -> `"hey"`, `"hellooo"` -> `"hello"`). */
const collapseRepeatedChars = (token: string): string => {
  if (token.length < 3) return token
  let fixed = ""
  let i = 0
  while (i < token.length) {
    const ch = token[i]!
    let end = i + 1
    while (end < token.length && token[end] === ch) end += 1
    const count = end - i
    if (count >= 3) {
      fixed += ch
    } else {
      fixed += token.slice(i, end)
    }
    i = end
  }
  return fixed
}

export const canonicalizeFastPathToken = (
  token: string,
  allowTypoTolerance: boolean
): ReadonlyArray<string> => {
  const collapsed = collapseRepeatedChars(token)
  const abbrev = SHORT_ABBREV_MAP[collapsed]
  if (abbrev) return abbrev

  if (TYPO_VOCAB_SET.has(collapsed)) return [collapsed]
  if (!allowTypoTolerance || collapsed.length < 4) return [collapsed]
  // Never fuzzy-rewrite engineering/action veto verbs!
  if (FASTPATH_ACTION_VETO_VERBS.has(collapsed)) return [collapsed]

  let uniqueMatch: string | null = null
  for (const vocabWord of TYPO_CANONICAL_VOCAB) {
    // Require target vocab word >= 5 chars to prevent 4-letter English collisions
    // (e.g. "slow"->"show", "food"->"good", "fast"->"last", "free"->"tree") while
    // still canonicalizing "tehre"->"there" (5), "helo"->"hello" (5), "brnach"->"branch" (6).
    if (vocabWord.length < 5) continue
    if (isDamerauLevenshteinAtMostOne(collapsed, vocabWord)) {
      if (uniqueMatch !== null && uniqueMatch !== vocabWord) {
        // Ambiguous distance-1 neighbor -> keep raw token fail-closed
        return [collapsed]
      }
      uniqueMatch = vocabWord
    }
  }
  return uniqueMatch !== null ? [uniqueMatch] : [collapsed]
}

const hasPathLikeTokenInRaw = (trimmed: string): boolean => {
  const pieces = trimmed.split(/\s+/)
  for (const rawPiece of pieces) {
    const piece = rawPiece.replace(/^['"([<]+|['")\]>,?!:;]+$/g, "")
    if (piece.length === 0) continue
    if (piece.includes("/") || piece.includes("\\")) return true
    const dotIdx = piece.lastIndexOf(".")
    if (dotIdx > 0 && dotIdx < piece.length - 1) {
      const ext = piece.slice(dotIdx).toLowerCase()
      if (KNOWN_CODE_EXTENSIONS.has(ext)) return true
    }
  }
  return false
}

export const normalizeFastPathPrompt = (
  raw: string,
  opts?: { readonly allowTypoTolerance?: boolean | undefined }
): NormalizedFastPathInput => {
  const allowTypo = opts?.allowTypoTolerance ?? true
  const trimmed = raw.trim()
  const rawCharCount = trimmed.length
  let newlineCount = 0
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed.charCodeAt(i) === 10) newlineCount += 1
  }

  const hasCodeFence = trimmed.includes("```") || trimmed.includes("~~~")
  const hasInlineCodeSymbol = /`[^`]+`/.test(trimmed)
  const hasStackTraceSignal =
    /(?:\bError:|\bException:|\bTraceback\b|\bat line \d+|\bTypeError\b|\bReferenceError\b|\bENOENT\b)/.test(
      trimmed
    )
  const hasStructuredBraces =
    trimmed.includes("{") ||
    trimmed.includes("}") ||
    trimmed.includes("<tool_call>") ||
    trimmed.includes("</")
  const hasUrl = /\bhttps?:\/\/\S+/i.test(trimmed)
  const hasSlashCommand = trimmed.startsWith("/")
  const hasInlineAtMention = /(?:^|\s)@[a-zA-Z0-9._-]+/.test(trimmed)
  const hasPathLikeToken = hasPathLikeTokenInRaw(trimmed)

  const hasCodeOrPathSignal =
    hasCodeFence ||
    hasInlineCodeSymbol ||
    hasStackTraceSignal ||
    hasStructuredBraces ||
    hasUrl ||
    hasSlashCommand ||
    hasInlineAtMention ||
    hasPathLikeToken ||
    newlineCount >= 2

  const clauseParts = trimmed
    .split(/[;?\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  const clauseCount = Math.max(1, clauseParts.length)

  const nfkcLower = trimmed.normalize("NFKC").toLowerCase()
  // Keep apostrophes inside contractions, strip other punctuation to spaces
  const cleaned = nfkcLower
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[^a-z0-9'\s-]/g, " ")
    .replace(/-/g, " ")
    .replace(/\s+/g, " ")
    .trim()

  const rawTokens = cleaned.length > 0 ? cleaned.split(" ") : []
  const canonicalTokens: Array<string> = []
  for (const tok of rawTokens) {
    const stripped = tok.replace(/^'+|'+$/g, "")
    if (stripped.length === 0) continue
    const mapped = canonicalizeFastPathToken(stripped, allowTypo)
    for (const m of mapped) {
      canonicalTokens.push(m)
    }
  }

  const detectedActionVerbs: Array<string> = []
  for (const tok of canonicalTokens) {
    if (FASTPATH_ACTION_VETO_VERBS.has(tok) && !detectedActionVerbs.includes(tok)) {
      detectedActionVerbs.push(tok)
    }
  }
  for (const tok of rawTokens) {
    const stripped = tok.replace(/^'+|'+$/g, "")
    if (FASTPATH_ACTION_VETO_VERBS.has(stripped) && !detectedActionVerbs.includes(stripped)) {
      detectedActionVerbs.push(stripped)
    }
  }

  return {
    raw,
    trimmed,
    rawCharCount,
    newlineCount,
    hasCodeFence,
    hasInlineCodeSymbol,
    hasStackTraceSignal,
    hasStructuredBraces,
    hasUrl,
    hasSlashCommand,
    hasInlineAtMention,
    hasPathLikeToken,
    hasCodeOrPathSignal,
    clauseCount,
    normalizedText: canonicalTokens.join(" "),
    rawTokens,
    canonicalTokens,
    wordCount: canonicalTokens.length,
    detectedActionVerbs
  }
}

export const hasUnwhitelistedActionVerb = (
  input: NormalizedFastPathInput,
  whitelisted?: ReadonlyArray<string> | undefined
): boolean => {
  if (input.detectedActionVerbs.length === 0) return false
  const allow = new Set((whitelisted ?? []).map((v) => v.trim().toLowerCase()))
  for (const verb of input.detectedActionVerbs) {
    if (!allow.has(verb)) return true
  }
  return false
}
