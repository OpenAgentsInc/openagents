/**
 * Pure deterministic surface-form equalizer (§9.4 & §12.5 explicit non-goal: keep pure & synchronous).
 *
 * Standardizes casing, punctuation, Slack shorthand, emoji clutter, and common typos so that
 * Authorship / ReplyMatching questions and Suite B Surface-Form Equalization ablations test
 * substantive company judgment rather than superficial style quirks.
 */

const SHORTHAND_MAP: Readonly<Record<string, string>> = {
  rn: "right now",
  idk: "I do not know",
  imo: "in my opinion",
  imho: "in my opinion",
  tbh: "to be honest",
  fwiw: "for what it is worth",
  lgtm: "looks good to me",
  wip: "work in progress",
  asap: "as soon as possible",
  pls: "please",
  plz: "please",
  thx: "thanks",
  ty: "thanks",
  ppl: "people",
  msg: "message",
  msgs: "messages",
  approx: "approximately",
  prob: "probably",
  def: "definitely",
  esp: "especially",
  tho: "though",
  thru: "through",
  bc: "because",
  u: "you",
  ur: "your",
  ya: "yes",
  yep: "yes",
  nope: "no",
  gonna: "going to",
  wanna: "want to",
  kinda: "kind of",
  sorta: "sort of"
}

const TYPO_AND_CONTRACTION_MAP: Readonly<Record<string, string>> = {
  teh: "the",
  recieve: "receive",
  seperate: "separate",
  definately: "definitely",
  occured: "occurred",
  untill: "until",
  wiht: "with",
  adn: "and",
  dont: "don't",
  cant: "can't",
  wont: "won't",
  didnt: "didn't",
  doesnt: "doesn't",
  isnt: "isn't",
  arent: "aren't",
  wasnt: "wasn't",
  werent: "weren't",
  havent: "haven't",
  hasnt: "hasn't",
  shouldnt: "shouldn't",
  wouldnt: "wouldn't",
  couldnt: "couldn't",
  im: "I'm",
  ive: "I've",
  ill: "I'll",
  youre: "you're",
  theyre: "they're",
  weve: "we've",
  thats: "that's",
  whats: "what's",
  lets: "let's"
}

const PRESERVE_ACRONYMS = new Set([
  "API",
  "APIs",
  "AWS",
  "CI",
  "CMEK",
  "CPU",
  "CS",
  "CUDA",
  "DB",
  "DKIM",
  "DM",
  "DPA",
  "E2E",
  "GCP",
  "GPU",
  "GPUs",
  "GRPO",
  "HTTP",
  "HTTPS",
  "ID",
  "IDs",
  "JSON",
  "JWT",
  "KL",
  "KV",
  "LLM",
  "LoRA",
  "ML",
  "MTP",
  "OAuth",
  "P0",
  "P1",
  "P2",
  "PII",
  "PR",
  "PRs",
  "RAG",
  "RFC",
  "RLHF",
  "RPC",
  "SaaS",
  "SFT",
  "SHA",
  "SLA",
  "SPF",
  "SQL",
  "TLS",
  "TPU",
  "UI",
  "URL",
  "USD",
  "UX",
  "VPC"
])

const EMOJI_SHORTCODE_RE = /:[a-z0-9_+-]{2,32}:/gi
const UNICODE_EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu

/**
 * Normalizes a message into standard professional prose without altering technical identifiers,
 * `@mentions`, `#channels`, numbers, or core factual content.
 */
export const normalizeSurfaceForm = (input: string): string => {
  if (input.trim().length === 0) return ""

  let text = input
    // Standardize Unicode quotes and dashes
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2013\u2014]/g, " - ")
    // Strip Slack emoji shortcodes and Unicode emojis
    .replace(EMOJI_SHORTCODE_RE, " ")
    .replace(UNICODE_EMOJI_RE, " ")
    // Expand slash shorthand
    .replace(/\bw\/o\b/gi, "without")
    .replace(/\bw\//gi, "with ")
    .replace(/\bb\/c\b/gi, "because")
    // Normalize repeated punctuation
    .replace(/!{2,}/g, "!")
    .replace(/\?{2,}/g, "?")
    .replace(/\.{3,}/g, ".")
    // Collapse newlines & tabs to clean spaces
    .replace(/\s+/g, " ")
    .trim()

  // Word-level expansion & spelling normalization (preserving @mentions, #channels, code, acronyms)
  const tokens = text.split(" ")
  const normalizedTokens = tokens.map((rawToken) => {
    if (
      rawToken.startsWith("@") ||
      rawToken.startsWith("#") ||
      rawToken.startsWith("`") ||
      rawToken.includes("://") ||
      rawToken.includes("/") ||
      rawToken.includes("_")
    ) {
      return rawToken
    }

    const match = /^([^A-Za-z0-9']*)([A-Za-z0-9']+)([^A-Za-z0-9']*)$/.exec(rawToken)
    if (!match) return rawToken
    const prefix = match[1] ?? ""
    const core = match[2] ?? ""
    const suffix = match[3] ?? ""

    if (PRESERVE_ACRONYMS.has(core)) {
      return `${prefix}${core}${suffix}`
    }

    const lower = core.toLowerCase()
    if (lower === "i") {
      return `${prefix}I${suffix}`
    }

    const shorthand = SHORTHAND_MAP[lower]
    if (shorthand !== undefined) {
      return `${prefix}${shorthand}${suffix}`
    }

    const fixed = TYPO_AND_CONTRACTION_MAP[lower]
    if (fixed !== undefined) {
      return `${prefix}${fixed}${suffix}`
    }

    // Tone down ALL-CAPS emphasis words (>3 chars, non-acronym)
    if (core.length >= 4 && core === core.toUpperCase() && /^[A-Z]+$/.test(core)) {
      return `${prefix}${lower}${suffix}`
    }

    return `${prefix}${core}${suffix}`
  })

  text = normalizedTokens
    .join(" ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\s+/g, " ")
    .trim()

  // Capitalize start of text and start of sentences after . ! ?
  text = text.replace(/(^|[.!?]\s+)([a-z])/g, (_m, lead: string, ch: string) => `${lead}${ch.toUpperCase()}`)

  // Ensure clean terminal punctuation
  if (text.length > 0 && !/[.!?]$/.test(text)) {
    text = `${text}.`
  }

  return text
}

/**
 * Returns a deterministic [0, 1] edit-distance-like normalized surface difference score
 * between raw and surface-normalized text (higher = more informal/stylized original).
 */
export const measureSurfaceInformality = (raw: string): number => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return 0
  const normalized = normalizeSurfaceForm(trimmed)
  if (trimmed === normalized) return 0

  const rawTokens = trimmed.split(/\s+/)
  const normTokens = normalized.split(/\s+/)
  const maxLen = Math.max(rawTokens.length, normTokens.length, 1)
  let diffs = 0
  for (let i = 0; i < maxLen; i++) {
    if (rawTokens[i] !== normTokens[i]) diffs += 1
  }
  return Math.round(Math.min(1, diffs / maxLen) * 10_000) / 10_000
}
