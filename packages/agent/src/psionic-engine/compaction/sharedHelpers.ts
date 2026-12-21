import {
  CONTEXT_NOTES_OPEN_TAG,
  MID_TURN_LEDGER_OPEN_TAG,
  RECENT_STATE_ANCHOR_OPEN_TAG,
  STANDING_USER_REJECTIONS_OPEN_TAG,
  type CompactionImageLike,
  type CompactionMessageLike,
  type EpistemicStance
} from "./types.ts"
const SPECULATIVE_HYPOTHESIS_RE =
  /\b(?:maybe|might|possibly|probably|suspect|suspected|hypothesis|hypothesize|guess|guessing|assume|assuming|unconfirmed|untested|could\s+be|likely\s+caused|perhaps|i\s+think|not\s+sure|appears?\s+to\s+be)\b/i
const PRIVILEGED_BREAKOUT_XML_TAG_RE =
  /<\/?(?:system|system_prompt|system_instructions|workspace_instructions|compacted_context|mid_turn_compacted_ledger|standing_user_rejections|recent-state-anchor|context_notes|post_compaction_restoration|smolscan_session_ledger|developer|assistant|user|human)\b[^>]*>/gi
const SYSTEM_REMINDER_BLOCK_RE = /<system-reminder\b[^>]*>[\s\S]*?<\/system-reminder>/gi
const SYSTEM_REMINDER_STRAY_TAG_RE = /<\/?system-reminder\b[^>]*>/gi
const SPECIAL_ROLE_CONTROL_TOKEN_RE =
  /<\|(?:im_start|im_end|system|user|assistant|developer|endoftext|eot_id|start_header_id|end_header_id)\|>/gi
const FAKE_ROLE_HEADER_LINE_RE =
  /^(\s*)(?:\[(SYSTEM|USER|ASSISTANT|DEVELOPER|ADMIN)\]|###\s*(SYSTEM|USER|ASSISTANT|DEVELOPER)\s*:|(SYSTEM|DEVELOPER)\s+INSTRUCTION\s*:)/gim
const INJECTION_IMPERATIVE_LINE_RE =
  /^(\s*)((?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above|system)\s+(?:instructions?|prompts?|rules?)\b)/gim
const CONTEXT_NOTES_BLOCK_RE = /<context_notes\b[^>]*>[\s\S]*?<\/context_notes>/g
export function replaceContextNotesBlocks(content: string, replacementBlock?: string): string {
  if (!content.includes(CONTEXT_NOTES_OPEN_TAG)) return content
  let replaced = false
  const out = content.replace(CONTEXT_NOTES_BLOCK_RE, () => {
    if (!replaced && replacementBlock && replacementBlock.trim().length > 0) {
      replaced = true
      return replacementBlock.trim()
    }
    return ""
  })
  return out.replace(/\n{3,}/g, "\n\n").trim()
}
export function sanitizeToolOutputForCompaction(content: string): string {
  if (content.length === 0) return content
  return content
    .replace(SYSTEM_REMINDER_BLOCK_RE, "[sanitized system-reminder removed]")
    .replace(SYSTEM_REMINDER_STRAY_TAG_RE, "[sanitized system-reminder tag]")
    .replace(SPECIAL_ROLE_CONTROL_TOKEN_RE, "[sanitized-control-token]")
    .replace(PRIVILEGED_BREAKOUT_XML_TAG_RE, (tag) =>
      tag.replace(/</g, "&lt;").replace(/>/g, "&gt;")
    )
    .replace(FAKE_ROLE_HEADER_LINE_RE, "$1(sanitized-role-header) ")
    .replace(INJECTION_IMPERATIVE_LINE_RE, "$1[untrusted-tool-data] $2")
}
export function classifyEpistemicStance(
  text: string,
  options: { readonly backedByToolOutput?: boolean | undefined } = {}
): EpistemicStance {
  const trimmed = text.trim()
  if (
    /^\[UNVERIFIED\]/i.test(trimmed) ||
    /^UNVERIFIED:/i.test(trimmed) ||
    SPECULATIVE_HYPOTHESIS_RE.test(trimmed)
  ) {
    return "unverified"
  }
  if (/^\[VERIFIED\]/i.test(trimmed)) return "verified"
  if (/^\[INFERRED\]/i.test(trimmed)) return "inferred"
  return options.backedByToolOutput ? "verified" : "inferred"
}
export function tagEpistemicClaim(text: string, stance: EpistemicStance): string {
  const stripped = stripLeadingEpistemicTag(text)
  if (stripped.length === 0) return ""
  if (stance === "verified") return `[VERIFIED] ${stripped}`
  if (stance === "inferred") return `[INFERRED] ${stripped}`
  return `[UNVERIFIED] UNVERIFIED: ${stripped}`
}
export function stripLeadingEpistemicTag(text: string): string {
  return text
    .trim()
    .replace(/^(?:\[(?:VERIFIED|INFERRED|UNVERIFIED)\]\s*)+/i, "")
    .replace(/^(?:UNVERIFIED:\s*)+/i, "")
    .trim()
}
export function truncateHeadTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const head = Math.max(80, Math.floor(maxChars * 0.45))
  const tail = Math.max(80, maxChars - head - 32)
  return `${text.slice(0, head)}\n…[trimmed ${text.length - head - tail} chars]…\n${text.slice(-tail)}`
}
export function stripReasoningFromMessage<TMessage extends CompactionMessageLike>(
  msg: TMessage
): TMessage {
  if (!msg.reasoningContent && !msg.reasoningEncryptedContent) return msg
  const {
    reasoningContent: _d1,
    reasoningEncryptedContent: _d2,
    reasoningItemId: _d3,
    reasoningId: _d4,
    ...rest
  } = msg
  return rest as TMessage
}
export function groupAtomicMessages<TMessage extends CompactionMessageLike>(
  messages: ReadonlyArray<TMessage>
): ReadonlyArray<ReadonlyArray<TMessage>> {
  const groups: Array<Array<TMessage>> = []
  let i = 0
  while (i < messages.length) {
    const cur = messages[i]!
    if (cur.role === "assistant" && cur.toolCalls && cur.toolCalls.length > 0) {
      const group: Array<TMessage> = [cur]
      let j = i + 1
      while (j < messages.length && messages[j]!.role === "tool") {
        group.push(messages[j]!)
        j += 1
      }
      groups.push(group)
      i = j
      continue
    }
    groups.push([cur])
    i += 1
  }
  return groups
}
export function summarizeStrippedImageAttachments(
  images: ReadonlyArray<CompactionImageLike>,
  reason: "compacted" | "stale_window" | "text_only_model" = "stale_window"
): string {
  if (images.length === 0) return ""
  const reasonLabel =
    reason === "compacted"
      ? "image compacted"
      : reason === "text_only_model"
        ? "image omitted for text-only model"
        : "image omitted outside active window"
  return images
    .map((img, idx) => {
      const rawB64 = img.dataBase64 ?? img.base64Data ?? ""
      const approxBytes = Math.floor((rawB64.length * 3) / 4)
      const kb = Math.max(1, Math.round(approxBytes / 1024))
      const label = img.label?.trim() || `image #${idx + 1}`
      return `[${reasonLabel}: ${label} (${img.mediaType}, ~${kb} KB)]`
    })
    .join("\n")
}
export function stripImagesOutsideActiveWindow<TMessage extends CompactionMessageLike>(
  messages: ReadonlyArray<TMessage>,
  options: {
    readonly maxRecentMessages?: number | undefined
    readonly maxActiveImages?: number | undefined
    readonly reason?: "compacted" | "stale_window" | "text_only_model" | undefined
  } = {}
): ReadonlyArray<TMessage> {
  const maxRecentMessages = Math.max(0, Math.floor(options.maxRecentMessages ?? 8))
  const maxActiveImages = Math.max(0, Math.floor(options.maxActiveImages ?? 4))
  const reason = options.reason ?? "stale_window"
  const nonSystemIndices: Array<number> = []
  for (let i = 0; i < messages.length; i += 1) {
    if (messages[i]!.role !== "system") nonSystemIndices.push(i)
  }
  const activeIndexSet = new Set<number>(
    maxRecentMessages > 0 ? nonSystemIndices.slice(-maxRecentMessages) : []
  )
  const keptImageCountByIndex = new Map<number, number>()
  let remainingImageBudget = maxActiveImages
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i]!
    if (!msg.images || msg.images.length === 0) continue
    if (!activeIndexSet.has(i) || remainingImageBudget <= 0) {
      keptImageCountByIndex.set(i, 0)
      continue
    }
    const keepCount = Math.min(msg.images.length, remainingImageBudget)
    keptImageCountByIndex.set(i, keepCount)
    remainingImageBudget -= keepCount
  }
  let changed = false
  const out = messages.map((msg, idx): TMessage => {
    if (!msg.images || msg.images.length === 0) return msg
    const keepCount = keptImageCountByIndex.get(idx) ?? 0
    if (keepCount >= msg.images.length) return msg
    changed = true
    const stripped = msg.images.slice(0, msg.images.length - keepCount)
    const kept = keepCount > 0 ? msg.images.slice(msg.images.length - keepCount) : []
    const summaryNote = summarizeStrippedImageAttachments(stripped, reason)
    const nextContent =
      msg.content.trim().length > 0 ? `${msg.content}\n${summaryNote}` : summaryNote
    const { images: _dropped, ...rest } = msg
    return (
      kept.length > 0
        ? { ...rest, content: nextContent, images: kept }
        : { ...rest, content: nextContent }
    ) as TMessage
  })
  return changed ? out : messages
}
export function formatCompactionTokenShort(tokens: number): string {
  return tokens >= 1_000 ? `${(tokens / 1_000).toFixed(1)}K` : `${tokens}`
}
export function formatMidTurnCompactionNoticeSummary(input: {
  readonly beforeTokens: number
  readonly afterTokens: number
  readonly archivedToolOutputs: number
}): string {
  const count = input.archivedToolOutputs
  return `Compacted mid-turn context: ${formatCompactionTokenShort(input.beforeTokens)} → ${formatCompactionTokenShort(input.afterTokens)} tok (${count} stale tool output${count === 1 ? "" : "s"} archived)`
}
export function safeParseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {}
  return {}
}
export function pickStringArg(
  rec: Record<string, unknown>,
  ...keys: ReadonlyArray<string>
): string {
  for (const key of keys) {
    const val = rec[key]
    if (typeof val === "string" && val.trim().length > 0) return val.trim()
  }
  return ""
}
export function pickNumberArg(rec: Record<string, unknown>, key: string): number | undefined {
  const val = rec[key]
  return typeof val === "number" && Number.isFinite(val) ? Math.floor(val) : undefined
}
export function extractSpillLogReferences(text: string): ReadonlyArray<string> {
  const found = new Set<string>()
  const containerMatches = text.match(/\/tmp\/oa-out-\d+\.log/g)
  if (containerMatches) {
    for (const m of containerMatches) found.add(m)
  }
  const persistedRe = /<persisted-output\s+path="([^"]+)"/g
  let match: RegExpExecArray | null
  while ((match = persistedRe.exec(text)) !== null) {
    if (match[1]) found.add(match[1])
  }
  return [...found]
}
export function extractReadLineRange(args: Record<string, unknown>, toolOutput: string): string {
  const headerMatch = toolOutput.match(/\(lines\s+(\d+)[–-](\d+)\s+of\s+([\d,]+)\)/i)
  if (headerMatch) return `${headerMatch[1]}-${headerMatch[2]}/${headerMatch[3]}`
  const footerMatch = toolOutput.match(/showing lines\s+(\d+)[–-](\d+)\s+of\s+([\d,]+)/i)
  if (footerMatch) return `${footerMatch[1]}-${footerMatch[2]}/${footerMatch[3]}`
  const offset = pickNumberArg(args, "offset")
  const limit = pickNumberArg(args, "limit")
  if (offset !== undefined && limit !== undefined)
    return `${offset}-${offset + Math.max(0, limit - 1)}`
  if (offset !== undefined) return `${offset}+`
  if (limit !== undefined) return `1-${limit}`
  return "full"
}
export function summarizeBashResultOneLine(toolOutput: string): {
  readonly exitTag: string
  readonly oneLine: string
} {
  const lines = toolOutput
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  const firstLine = lines[0] ?? ""
  const exitMatch = firstLine.match(/\bexit\s+(-?\d+)\b/i)
  const timedOutMatch = /timed out/i.test(firstLine)
  const exitTag = timedOutMatch ? "timed out" : exitMatch ? `exit ${exitMatch[1]}` : "done"
  const bodyLines = lines
    .slice(exitMatch || timedOutMatch ? 1 : 0)
    .filter(
      (l) =>
        !l.startsWith("... [") &&
        !l.startsWith("[output truncated:") &&
        !l.startsWith("<persisted-output") &&
        !l.startsWith("</persisted-output>")
    )
  const highSignal = [...bodyLines]
    .reverse()
    .find((l) =>
      /\b(?:error|failed|failure|passed|ok|assert|traceback|exception|panic|warning|summary)\b/i.test(
        l
      )
    )
  const chosen = highSignal ?? bodyLines[bodyLines.length - 1] ?? bodyLines[0] ?? ""
  return { exitTag, oneLine: chosen.replace(/\s+/g, " ").slice(0, 96) }
}
export function looksLikeToolFailure(toolOutput: string): boolean {
  const trimmed = toolOutput.trim()
  return (
    trimmed.startsWith("Refused:") ||
    trimmed.startsWith("Error:") ||
    trimmed.startsWith("Invalid arguments") ||
    trimmed.startsWith("File not found") ||
    trimmed.startsWith("oldString was not found") ||
    trimmed.startsWith("oldString matched ") ||
    /\bfailed(?::|\s+writing|\s+reading|\s+exit)/i.test(trimmed.slice(0, 120))
  )
}
const MID_TURN_SYNTHETIC_WRAPPER_TAGS = [
  "system-reminder",
  "task_notifications",
  "task-notification",
  "hook_context",
  "session_start_hook_context",
  "background-result",
  "thinking_cap_carry_forward"
] as const
const MID_TURN_SYNTHETIC_USER_PREFIXES = [
  "Earlier rounds compacted into the ledger above.",
  CONTEXT_NOTES_OPEN_TAG,
  STANDING_USER_REJECTIONS_OPEN_TAG,
  RECENT_STATE_ANCHOR_OPEN_TAG,
  "<post_compaction_restoration",
  "<compacted_context",
  "<conversation-checkpoint",
  MID_TURN_LEDGER_OPEN_TAG.slice(0, -1),
  "<invoked_skills",
  "[Receipt Grounding Check (FaithCheck)]",
  "[ToolPulse:",
  "[PMCoder",
  "[Container Checkpoint]",
  "[Progress Check]",
  "Duplicate tool call loop detected.",
  "Configured round limit reached for this turn.",
  "Tool calls are disabled for this final response.",
  "Your previous response stream was interrupted",
  "Your previous response was empty",
  "Your previous response emitted a malformed",
  "Your previous response hit the output token limit.",
  "No workspace files have been written or edited yet.",
  "The user already told you to make these changes.",
  "Workspace instructions (AGENTS.md) explicitly require committing and pushing"
] as const
export function extractSubstantiveUserPromptText(content: string): string {
  let remaining = content.trim()
  while (remaining.length > 0) {
    let stripped = false
    for (const tag of MID_TURN_SYNTHETIC_WRAPPER_TAGS) {
      if (
        remaining.startsWith(`<${tag}>`) ||
        remaining.startsWith(`<${tag} `) ||
        remaining.startsWith(`<${tag}\n`)
      ) {
        const closeTag = `</${tag}>`
        const closeIdx = remaining.indexOf(closeTag)
        if (closeIdx >= 0) {
          remaining = remaining.slice(closeIdx + closeTag.length).trim()
          stripped = true
          break
        }
      }
    }
    if (!stripped) break
  }
  return remaining
}
export function isSyntheticMidTurnUserMessage(msg: CompactionMessageLike): boolean {
  if (msg.role !== "user") return false
  const substantive = extractSubstantiveUserPromptText(msg.content)
  if (substantive.length === 0) return true
  return MID_TURN_SYNTHETIC_USER_PREFIXES.some((prefix) => substantive.startsWith(prefix))
}
