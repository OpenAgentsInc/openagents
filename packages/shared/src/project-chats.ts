/**
 * Zero-dependency, pure erasable TypeScript helpers for tenant-scoped cross-chat
 * and project thread listing, folding, searching, and legacy Coordinator preamble cleanup.
 *
 * Shared across the Vercel Control Plane (`apiRoutes`, `SessionHub`, `cloud-wire`)
 * and the standalone pure-Node Linux Sandbox Bridge (`src/sandbox/bridge-server.ts`).
 */

export const MAX_CHAT_LIST_LIMIT = 40
export const MAX_CHAT_READ_CHARS = 32_000
export const MAX_CHAT_SEARCH_HITS = 20

const COORDINATOR_PREAMBLE_HEADER = "[OpenAgents Project Coordinator"

const LEGACY_BRACKET_PREFIX_RE =
  /^(?:\[(?:Message received from coordinator|Answer from project overview|Plan first before modifying files)\][ \t]*\r?\n)+/i

export interface ChatEventLike {
  readonly eventId?: number | undefined
  readonly turn?: string | undefined
  readonly sequence?: number | undefined
  readonly kind: string
  readonly text: string
  readonly toolName?: string | undefined
  readonly toolArgs?: string | undefined
  readonly failed?: boolean | undefined
  readonly approvalStatus?: string | undefined
  readonly stopReason?: string | undefined
  readonly createdAtMs?: number | undefined
}

export interface FoldedChatMessage {
  readonly role: "user" | "assistant"
  readonly turn: number
  readonly text: string
  readonly createdAtMs: number
  readonly toolCount?: number | undefined
  readonly ending?: string | undefined
}

export interface FoldChatEventsOptions {
  readonly tail?: number | undefined
  readonly maxChars?: number | undefined
}

export interface FoldChatEventsResult {
  readonly messages: ReadonlyArray<FoldedChatMessage>
  readonly totalMessages: number
  readonly truncated: boolean
}

export interface ChatSearchSnippet {
  readonly role: "title" | "user" | "assistant"
  readonly snippet: string
}

export interface ChatSearchMatchResult {
  readonly score: number
  readonly matches: ReadonlyArray<ChatSearchSnippet>
}

export interface ChatSearchCandidate {
  readonly conversationId: string
  readonly title: string
  readonly projectId?: string | null | undefined
  readonly updatedAtMs: number
  readonly messages: ReadonlyArray<FoldedChatMessage>
}

export interface ChatSearchHit {
  readonly conversationId: string
  readonly title: string
  readonly projectId: string | null
  readonly updatedAtMs: number
  readonly matches: ReadonlyArray<ChatSearchSnippet>
}

/**
 * Strips legacy internal `[OpenAgents Project Coordinator — ...]\n...\n\nUser message: `
 * preambles (including `[Coordinator Mode: Scope First (Read-Only)]` blocks) AND legacy
 * single-line coordinator routing wrappers (`[Message received from coordinator]`,
 * `[Answer from project overview]`, `[Plan first before modifying files]`) from
 * historical user turns so chat transcripts, UI bubbles, and cross-chat reads show
 * only the user's actual message.
 */
export const stripInternalCoordinatorPreamble = (text: string): string => {
  if (typeof text !== "string" || text.length === 0) return ""
  let current = text
  for (let pass = 0; pass < 4; pass++) {
    const trimmedStart = current.trimStart()
    if (trimmedStart.startsWith(COORDINATOR_PREAMBLE_HEADER)) {
      const doubleNewlineMarker = /\r?\n\r?\nUser message:[ \t]?/.exec(trimmedStart)
      if (doubleNewlineMarker && doubleNewlineMarker.index >= 0) {
        current = trimmedStart.slice(doubleNewlineMarker.index + doubleNewlineMarker[0].length)
        continue
      }
      const singleNewlineMarker = /\r?\nUser message:[ \t]?/.exec(trimmedStart)
      if (singleNewlineMarker && singleNewlineMarker.index >= 0) {
        current = trimmedStart.slice(singleNewlineMarker.index + singleNewlineMarker[0].length)
        continue
      }
    }
    const prefixMatch = LEGACY_BRACKET_PREFIX_RE.exec(trimmedStart)
    if (prefixMatch) {
      current = trimmedStart.slice(prefixMatch[0].length)
      continue
    }
    break
  }
  return current
}

export const clampChatListLimit = (
  limit: number | undefined,
  defaultLimit = MAX_CHAT_LIST_LIMIT
): number => {
  if (typeof limit !== "number" || !Number.isFinite(limit)) {
    return Math.max(1, Math.min(MAX_CHAT_LIST_LIMIT, Math.floor(defaultLimit)))
  }
  return Math.max(1, Math.min(MAX_CHAT_LIST_LIMIT, Math.floor(limit)))
}

export const clampChatReadChars = (maxChars: number | undefined): number => {
  if (typeof maxChars !== "number" || !Number.isFinite(maxChars)) {
    return MAX_CHAT_READ_CHARS
  }
  return Math.max(1, Math.min(MAX_CHAT_READ_CHARS, Math.floor(maxChars)))
}

export const clampChatSearchLimit = (limit: number | undefined): number => {
  if (typeof limit !== "number" || !Number.isFinite(limit)) {
    return MAX_CHAT_SEARCH_HITS
  }
  return Math.max(1, Math.min(MAX_CHAT_SEARCH_HITS, Math.floor(limit)))
}

interface MutableFoldedMessage {
  role: "user" | "assistant"
  turn: number
  text: string
  createdAtMs: number
  toolCount: number
  ending?: string | undefined
  open: boolean
}

const truncateTextToLimit = (text: string, maxChars: number): string => {
  if (text.length <= maxChars) return text
  if (maxChars <= 1) return text.slice(0, maxChars)
  return `${text.slice(0, maxChars - 1)}…`
}

/**
 * Folds canonical `CloudChatEvent[]` rows into clean, concise user/assistant turns,
 * omitting noisy thinking deltas, raw tool stdout, and raw diffs while optionally
 * summarizing tool-only assistant turns and capping output strictly to `maxChars`.
 */
export const foldChatEventsToMessages = (
  events: ReadonlyArray<ChatEventLike>,
  opts?: FoldChatEventsOptions
): FoldChatEventsResult => {
  const turnNumbers = new Map<string, number>()
  let turnCounter = 0
  const getTurnNum = (turnId: string | undefined): number => {
    const key = turnId && turnId.length > 0 ? turnId : "__default__"
    const existing = turnNumbers.get(key)
    if (existing !== undefined) return existing
    turnCounter += 1
    turnNumbers.set(key, turnCounter)
    return turnCounter
  }

  const rawMessages: Array<MutableFoldedMessage> = []

  const closeOpenAssistant = () => {
    const last = rawMessages[rawMessages.length - 1]
    if (last && last.role === "assistant" && last.open) {
      last.open = false
    }
  }

  const ensureOpenAssistant = (turnNum: number, createdAtMs: number): MutableFoldedMessage => {
    const last = rawMessages[rawMessages.length - 1]
    if (last && last.role === "assistant" && last.open && last.turn === turnNum) {
      return last
    }
    closeOpenAssistant()
    const next: MutableFoldedMessage = {
      role: "assistant",
      turn: turnNum,
      text: "",
      createdAtMs,
      toolCount: 0,
      open: true
    }
    rawMessages.push(next)
    return next
  }

  for (const ev of events) {
    const turnNum = getTurnNum(ev.turn)
    const ts = typeof ev.createdAtMs === "number" && Number.isFinite(ev.createdAtMs) ? ev.createdAtMs : 0

    switch (ev.kind) {
      case "user_message": {
        closeOpenAssistant()
        const clean = stripInternalCoordinatorPreamble(ev.text).trim()
        if (clean.length > 0) {
          rawMessages.push({
            role: "user",
            turn: turnNum,
            text: clean,
            createdAtMs: ts,
            toolCount: 0,
            open: false
          })
        }
        break
      }
      case "approval": {
        if (ev.approvalStatus === "steered") {
          const clean = stripInternalCoordinatorPreamble(ev.text).trim()
          if (clean.length > 0) {
            closeOpenAssistant()
            const prev = rawMessages[rawMessages.length - 1]
            if (!(prev && prev.role === "user" && prev.text === clean)) {
              rawMessages.push({
                role: "user",
                turn: turnNum,
                text: clean,
                createdAtMs: ts,
                toolCount: 0,
                open: false
              })
            }
          }
        }
        break
      }
      case "text_delta": {
        if (ev.text.length > 0) {
          const msg = ensureOpenAssistant(turnNum, ts)
          msg.text += ev.text
        }
        break
      }
      case "tool_result": {
        const msg = ensureOpenAssistant(turnNum, ts)
        msg.toolCount += 1
        break
      }
      case "completed":
      case "failed":
      case "cancelled": {
        const ending = (ev.stopReason && ev.stopReason.length > 0 ? ev.stopReason : ev.kind)
        const finalText = ev.text.trim()
        const last = rawMessages[rawMessages.length - 1]
        if (last && last.role === "assistant" && last.open && last.turn === turnNum) {
          if (last.text.trim().length === 0 && finalText.length > 0) {
            last.text = finalText
          } else if (
            ev.kind === "failed" &&
            finalText.length > 0 &&
            !last.text.includes(finalText)
          ) {
            last.text = `${last.text.trimEnd()}\n[Error: ${finalText}]`
          }
          last.ending = ending
          last.open = false
        } else if (finalText.length > 0) {
          closeOpenAssistant()
          rawMessages.push({
            role: "assistant",
            turn: turnNum,
            text: finalText,
            createdAtMs: ts,
            toolCount: 0,
            ending,
            open: false
          })
        } else {
          closeOpenAssistant()
        }
        break
      }
      default:
        // Skip thinking_delta, tool_call, tool_progress, started, usage, unknown
        break
    }
  }

  const cleanMessages: Array<FoldedChatMessage> = []
  for (const m of rawMessages) {
    let text = m.text.trim()
    if (text.length === 0) {
      if (m.role === "assistant" && m.toolCount > 0) {
        text = `[Ran ${m.toolCount} tool ${m.toolCount === 1 ? "call" : "calls"}]`
      } else {
        continue
      }
    }
    cleanMessages.push({
      role: m.role,
      turn: m.turn,
      text,
      createdAtMs: m.createdAtMs,
      ...(m.toolCount > 0 ? { toolCount: m.toolCount } : {}),
      ...(m.ending !== undefined ? { ending: m.ending } : {})
    })
  }

  const totalMessages = cleanMessages.length
  let truncated = false
  let working: ReadonlyArray<FoldedChatMessage> = cleanMessages

  if (
    typeof opts?.tail === "number" &&
    Number.isFinite(opts.tail) &&
    Math.floor(opts.tail) > 0 &&
    working.length > Math.floor(opts.tail)
  ) {
    working = working.slice(working.length - Math.floor(opts.tail))
    truncated = true
  }

  const maxChars = clampChatReadChars(opts?.maxChars)
  let totalChars = 0
  for (const m of working) {
    totalChars += m.text.length
  }

  if (totalChars <= maxChars) {
    return { messages: working, totalMessages, truncated }
  }

  // Keep as many of the most recent messages as fit cleanly within `maxChars`.
  // If even the single latest message exceeds `maxChars`, truncate that message cleanly.
  truncated = true
  const keptReverse: Array<FoldedChatMessage> = []
  let remaining = maxChars

  for (let i = working.length - 1; i >= 0; i--) {
    const msg = working[i]!
    if (msg.text.length <= remaining) {
      keptReverse.push(msg)
      remaining -= msg.text.length
    } else if (keptReverse.length === 0) {
      keptReverse.push({
        ...msg,
        text: truncateTextToLimit(msg.text, remaining)
      })
      remaining = 0
      break
    } else {
      break
    }
  }

  keptReverse.reverse()
  return {
    messages: keptReverse,
    totalMessages,
    truncated
  }
}

const collapseWhitespace = (text: string): string => text.replace(/\s+/g, " ").trim()

const extractSnippetAround = (
  text: string,
  matchIndex: number,
  matchLength: number,
  radius: number
): string => {
  const normalized = collapseWhitespace(text)
  if (normalized.length === 0) return ""
  const safeIdx = Math.max(0, Math.min(matchIndex, normalized.length))
  const start = Math.max(0, safeIdx - radius)
  const end = Math.min(normalized.length, safeIdx + Math.max(1, matchLength) + radius)
  const prefix = start > 0 ? "…" : ""
  const suffix = end < normalized.length ? "…" : ""
  return `${prefix}${normalized.slice(start, end).trim()}${suffix}`
}

/**
 * Pure substring + token search across a conversation's title and folded messages,
 * returning a relevance score and concise snippets around matched terms.
 */
export const searchChatContent = (opts: {
  readonly title: string
  readonly messages: ReadonlyArray<FoldedChatMessage>
  readonly query: string
  readonly maxSnippets?: number | undefined
  readonly snippetRadius?: number | undefined
}): ChatSearchMatchResult => {
  const rawQuery = collapseWhitespace(opts.query)
  if (rawQuery.length === 0) {
    return { score: 0, matches: [] }
  }
  const needle = rawQuery.toLowerCase()
  const tokens = Array.from(
    new Set(
      needle
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length > 0)
    )
  )
  const maxSnippets = Math.max(1, Math.min(8, Math.floor(opts.maxSnippets ?? 3)))
  const radius = Math.max(24, Math.min(240, Math.floor(opts.snippetRadius ?? 85)))

  let score = 0
  const matchedTokens = new Set<string>()
  const matches: Array<ChatSearchSnippet> = []
  const seenSnippets = new Set<string>()

  const pushSnippet = (role: "title" | "user" | "assistant", snippet: string) => {
    if (matches.length >= maxSnippets || snippet.length === 0) return
    const key = `${role}:${snippet}`
    if (seenSnippets.has(key)) return
    seenSnippets.add(key)
    matches.push({ role, snippet })
  }

  const titleNorm = collapseWhitespace(opts.title)
  const titleLower = titleNorm.toLowerCase()
  if (titleLower.length > 0) {
    const exactIdx = titleLower.indexOf(needle)
    if (exactIdx >= 0) {
      score += 12
      for (const tok of tokens) matchedTokens.add(tok)
      pushSnippet("title", extractSnippetAround(titleNorm, exactIdx, needle.length, radius))
    } else {
      let titleTokenIdx = -1
      let titleTokenLen = 0
      for (const tok of tokens) {
        const idx = titleLower.indexOf(tok)
        if (idx >= 0) {
          score += 4
          matchedTokens.add(tok)
          if (titleTokenIdx < 0) {
            titleTokenIdx = idx
            titleTokenLen = tok.length
          }
        }
      }
      if (titleTokenIdx >= 0) {
        pushSnippet("title", extractSnippetAround(titleNorm, titleTokenIdx, titleTokenLen, radius))
      }
    }
  }

  // Scan messages newest-first so the most recent matching context surfaces first in snippets
  for (let i = opts.messages.length - 1; i >= 0; i--) {
    const msg = opts.messages[i]!
    const norm = collapseWhitespace(msg.text)
    const lower = norm.toLowerCase()
    if (lower.length === 0) continue

    const exactIdx = lower.indexOf(needle)
    if (exactIdx >= 0) {
      score += 8
      for (const tok of tokens) matchedTokens.add(tok)
      pushSnippet(msg.role, extractSnippetAround(norm, exactIdx, needle.length, radius))
      continue
    }

    let firstIdx = -1
    let firstLen = 0
    let hitCount = 0
    for (const tok of tokens) {
      const idx = lower.indexOf(tok)
      if (idx >= 0) {
        hitCount += 1
        matchedTokens.add(tok)
        if (firstIdx < 0) {
          firstIdx = idx
          firstLen = tok.length
        }
      }
    }
    if (hitCount > 0) {
      score += hitCount * 2
      pushSnippet(msg.role, extractSnippetAround(norm, firstIdx, firstLen, radius))
    }
  }

  if (tokens.length > 1 && matchedTokens.size === tokens.length && score > 0) {
    score += 5
  }

  return { score, matches }
}

/**
 * Searches and ranks candidate conversations by relevance score, breaking ties by recency.
 */
export const searchAndRankChats = (
  candidates: ReadonlyArray<ChatSearchCandidate>,
  query: string,
  opts?: {
    readonly limit?: number | undefined
    readonly maxSnippetsPerChat?: number | undefined
  }
): ReadonlyArray<ChatSearchHit> => {
  const limit = clampChatSearchLimit(opts?.limit)
  const scored: Array<{ readonly hit: ChatSearchHit; readonly score: number }> = []

  for (const c of candidates) {
    const res = searchChatContent({
      title: c.title,
      messages: c.messages,
      query,
      maxSnippets: opts?.maxSnippetsPerChat
    })
    if (res.score <= 0 || res.matches.length === 0) continue
    scored.push({
      score: res.score,
      hit: {
        conversationId: c.conversationId,
        title: c.title,
        projectId: c.projectId ?? null,
        updatedAtMs: c.updatedAtMs,
        matches: res.matches
      }
    })
  }

  scored.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score
    if (a.hit.updatedAtMs !== b.hit.updatedAtMs) return b.hit.updatedAtMs - a.hit.updatedAtMs
    return a.hit.conversationId.localeCompare(b.hit.conversationId)
  })

  return scored.slice(0, limit).map((s) => s.hit)
}
