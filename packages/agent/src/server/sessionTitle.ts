/**
 * Canonical `<5`-word conversation title normalization, placeholder detection,
 * and deterministic fallback derivation shared by `SessionHost` and `psionic-code`.
 */

export const DEFAULT_SESSION_TITLE = "New session" as const
export const MAX_SESSION_TITLE_WORDS = 4 as const
export const MAX_SESSION_TITLE_CHARS = 48 as const

const PLACEHOLDER_TITLES = new Set<string>([
  "",
  "new session",
  "new conversation",
  "new chat",
  "untitled",
  "psionic",
  "psionic code",
  "psionic session",
  "psionic code session",
  "psionic code desktop",
  "psionic code mobile"
])

export function isPlaceholderSessionTitle(title: string | undefined): boolean {
  if (title === undefined) return true
  const norm = title.trim().toLowerCase().replace(/\s+/g, " ")
  return PLACEHOLDER_TITLES.has(norm)
}

function clampToMaxWordsAndChars(text: string): string {
  const words = text
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length > 0)
    .slice(0, MAX_SESSION_TITLE_WORDS)
  if (words.length === 0) return ""
  const out: Array<string> = []
  let len = 0
  for (const w of words) {
    const nextLen = len === 0 ? w.length : len + 1 + w.length
    if (nextLen > MAX_SESSION_TITLE_CHARS) {
      if (out.length === 0) {
        out.push(w.slice(0, MAX_SESSION_TITLE_CHARS))
      }
      break
    }
    out.push(w)
    len = nextLen
  }
  return out.join(" ")
}

const ASSISTANT_REPLY_PREFIX_PATTERN =
  /^(?:i\s+am\b|i'm\b|i\s+can(?:'t|not)?\b|happy\s+to\b|glad\s+to\b|sure\b|of\s+course\b|certainly\b|absolutely\b|as\s+an\s+ai\b|here(?:'s|\s+is)\b|hello\b|hi\s+there\b|how\s+can\s+i\b)/i

/**
 * Sanitizes an LLM-generated conversation title into strictly fewer than 5 words (`1..4` words),
 * stripping `<think>` blocks, quotes, markdown, prefixes, and trailing punctuation,
 * and rejecting accidental assistant-reply text.
 */
export function sanitizeGeneratedSessionTitle(raw: string): string | null {
  const withoutThink = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, " ")
    .replace(/<think>[\s\S]*$/gi, " ")
  const line = withoutThink
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !l.startsWith("```"))
  if (!line) return null
  const stripped = line
    .replace(/^(?:title|summary|topic|subject|conversation|session)\s*:\s*/i, "")
    .replace(/^[-*•#>]+\s*/, "")
    .replace(/[*_`~]/g, "")
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
    .replace(/\s+/g, " ")
    .replace(/[.!?:;,\-–—]+$/g, "")
    .trim()
  if (stripped.length === 0) return null
  if (ASSISTANT_REPLY_PREFIX_PATTERN.test(stripped)) return null
  const clamped = clampToMaxWordsAndChars(stripped)
  if (clamped.length === 0 || isPlaceholderSessionTitle(clamped)) return null
  return clamped
}

const LEAD_IN_PATTERN =
  /^(?:(?:hey|hi|hello|yo|ok|okay|so|um|uh)\b[\s,!.:-]*|(?:please|pls)\b[\s,!.:-]*|(?:can|could|would|will)\s+you\s+(?:please\s+)?|(?:i\s+(?:want|need|would\s+like)\s+(?:you\s+)?to\s+)|(?:help\s+me\s+(?:to\s+)?)|(?:go\s+ahead\s+and\s+)|(?:let'?s\s+))+/i

/**
 * Deterministic `<5`-word fallback title derived from a conversation's opening user prompt
 * when model-based summarization is unavailable or offline.
 */
export function deriveFallbackSessionTitle(prompt: string): string {
  const cleanedRaw = prompt
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (cleanedRaw.length === 0) return DEFAULT_SESSION_TITLE

  const withoutLead = cleanedRaw.replace(LEAD_IN_PATTERN, "").trim()
  const base = withoutLead.length > 0 ? withoutLead : cleanedRaw
  const tokenClean = base
    .replace(/[*_`~"'“”‘’()[\]{}<>]/g, " ")
    .replace(/[?!.,;:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()

  const candidate = clampToMaxWordsAndChars(tokenClean.length > 0 ? tokenClean : cleanedRaw)
  if (candidate.length === 0 || isPlaceholderSessionTitle(candidate)) {
    return DEFAULT_SESSION_TITLE
  }
  return candidate.charAt(0).toUpperCase() + candidate.slice(1)
}
