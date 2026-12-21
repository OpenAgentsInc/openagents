import path from "node:path"
import {
  extractSubstantiveUserPromptText,
  isSyntheticMidTurnUserMessage,
  looksLikeToolFailure,
  pickStringArg,
  safeParseJsonObject,
  sanitizeToolOutputForCompaction,
  stripReasoningFromMessage,
  summarizeBashResultOneLine
} from "./sharedHelpers.ts"
import {
  CONSERVATIVE_CHARS_PER_TOKEN,
  CONTEXT_NOTES_OPEN_TAG,
  MAX_RECENT_STATE_ANCHOR_CHARS,
  MAX_STANDING_USER_REJECTIONS_ITEMS,
  MAX_STANDING_USER_REJECTIONS_TOKENS,
  MID_TURN_LEDGER_OPEN_TAG,
  RECENT_STATE_ANCHOR_CLOSE_TAG,
  RECENT_STATE_ANCHOR_OPEN_TAG,
  SMOLSCAN_LEDGER_OPEN_TAG,
  STANDING_USER_REJECTIONS_CLOSE_TAG,
  STANDING_USER_REJECTIONS_OPEN_TAG,
  estimateHistoryTokens,
  estimateMessageTokens,
  type CompactionMessageLike
} from "./types.ts"
export function repairToolPairInvariants<
  TMessage extends CompactionMessageLike = CompactionMessageLike
>(messages: ReadonlyArray<TMessage>): Array<TMessage> {
  const out: Array<TMessage> = []
  let i = 0
  while (i < messages.length) {
    const msg = messages[i]!
    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      const followingTools: Array<TMessage> = []
      let j = i + 1
      while (j < messages.length && messages[j]!.role === "tool") {
        followingTools.push(messages[j]!)
        j += 1
      }
      const firstToolByCallId = new Map<string, TMessage>()
      for (const toolMsg of followingTools) {
        const id = toolMsg.toolCallId?.trim()
        if (id && id.length > 0 && !firstToolByCallId.has(id)) {
          firstToolByCallId.set(
            id,
            id === toolMsg.toolCallId ? toolMsg : ({ ...toolMsg, toolCallId: id } as TMessage)
          )
        }
      }
      const seenCallIds = new Set<string>()
      const matchedCalls: Array<NonNullable<TMessage["toolCalls"]>[number]> = []
      const matchedTools: Array<TMessage> = []
      for (const tc of msg.toolCalls) {
        const id = tc.id.trim()
        if (id.length === 0 || seenCallIds.has(id)) continue
        const pairedTool = firstToolByCallId.get(id)
        if (!pairedTool) continue
        seenCallIds.add(id)
        matchedCalls.push(id === tc.id ? tc : { ...tc, id })
        matchedTools.push(pairedTool)
      }
      if (matchedCalls.length > 0) {
        out.push({ ...msg, toolCalls: matchedCalls } as TMessage)
        out.push(...matchedTools)
      } else if (msg.content.trim().length > 0) {
        const { toolCalls: _dropped, ...plainAssistant } = msg
        out.push(plainAssistant as TMessage)
      }
      i = j
      continue
    }
    if (msg.role === "assistant" && msg.toolCalls !== undefined && msg.toolCalls.length === 0) {
      if (msg.content.trim().length > 0 || Boolean(msg.reasoningContent)) {
        const { toolCalls: _dropped, ...plainAssistant } = msg
        out.push(plainAssistant as TMessage)
      }
      i += 1
      continue
    }
    if (msg.role === "tool") {
      i += 1
      continue
    }
    out.push(msg)
    i += 1
  }
  return out
}
export function isThinkingOrEmptyPartialAssistant(msg: CompactionMessageLike): boolean {
  return (
    msg.role === "assistant" &&
    msg.content.trim().length === 0 &&
    (!msg.toolCalls || msg.toolCalls.length === 0)
  )
}
export function isCompactionImmuneMessage(msg: CompactionMessageLike): boolean {
  return (
    msg.compactionImmune === true ||
    msg.content.includes(CONTEXT_NOTES_OPEN_TAG) ||
    msg.content.includes(STANDING_USER_REJECTIONS_OPEN_TAG) ||
    msg.content.includes(SMOLSCAN_LEDGER_OPEN_TAG) ||
    msg.content.includes("<compaction_immune_gotchas>") ||
    msg.content.includes("<invoked_skills>") ||
    msg.content.includes("<verified_memory>") ||
    msg.content.includes("<goal_objective>") ||
    msg.content.includes("<rsi_loop>")
  )
}
function isPairedAnchorLeadMessage(
  messages: ReadonlyArray<CompactionMessageLike>,
  index: number
): boolean {
  if (index < 0 || index + 1 >= messages.length) return false
  const cur = messages[index]!
  const next = messages[index + 1]!
  if (
    cur.role === "user" &&
    cur.content.trimStart().startsWith("<compacted_context>") &&
    next.role === "assistant" &&
    next.content.startsWith("Context compacted.")
  ) {
    return true
  }
  return (
    cur.role === "assistant" &&
    cur.content.trimStart().startsWith(MID_TURN_LEDGER_OPEN_TAG) &&
    next.role === "user" &&
    next.content.startsWith("Earlier rounds compacted into the ledger above.")
  )
}
export function computeLegalCompactionCutIndices(
  messages: ReadonlyArray<CompactionMessageLike>
): ReadonlyArray<number> {
  const n = messages.length
  if (n === 0) return [0]
  const unsplittableIntervals: Array<{ readonly start: number; readonly end: number }> = []
  for (let i = 0; i < n; i += 1) {
    const msg = messages[i]!
    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      const callIds = new Set(msg.toolCalls.map((tc) => tc.id.trim()).filter(Boolean))
      let end = i + 1
      while (end < n && messages[end]!.role === "tool") end += 1
      for (let scan = end; scan < n; scan += 1) {
        const candidate = messages[scan]!
        if (
          candidate.role === "assistant" &&
          candidate.toolCalls &&
          candidate.toolCalls.length > 0
        ) {
          break
        }
        if (
          candidate.role === "tool" &&
          candidate.toolCallId &&
          callIds.has(candidate.toolCallId.trim())
        ) {
          end = Math.max(end, scan + 1)
        }
      }
      if (end > i + 1) unsplittableIntervals.push({ start: i, end })
    }
    if (
      msg.role === "user" &&
      !isCompactionImmuneMessage(msg) &&
      !msg.content.trimStart().startsWith("<compacted_context>") &&
      !msg.content.trimStart().startsWith("<post_compaction_restoration") &&
      i + 1 < n &&
      isThinkingOrEmptyPartialAssistant(messages[i + 1]!)
    ) {
      let end = i + 2
      while (end < n && isThinkingOrEmptyPartialAssistant(messages[end]!)) end += 1
      unsplittableIntervals.push({ start: i, end })
    }
    if (
      isThinkingOrEmptyPartialAssistant(msg) &&
      Boolean(msg.reasoningContent || msg.reasoningEncryptedContent) &&
      i + 1 < n &&
      (messages[i + 1]!.role === "assistant" || messages[i + 1]!.role === "tool")
    ) {
      unsplittableIntervals.push({ start: i, end: i + 2 })
    }
    if (isPairedAnchorLeadMessage(messages, i)) {
      unsplittableIntervals.push({ start: i, end: i + 2 })
    }
  }
  const legal: Array<number> = []
  for (let k = 0; k <= n; k += 1) {
    if (k < n && messages[k]!.role === "tool") continue
    if (k > 0 && messages[k - 1]!.role === "system") continue
    if (!unsplittableIntervals.some((span) => k > span.start && k < span.end)) {
      legal.push(k)
    }
  }
  if (legal.length === 0 || legal[legal.length - 1] !== n) legal.push(n)
  return legal
}
export interface SnapCompactionCutOptions {
  readonly keepRecentTokens?: number | undefined
  readonly direction?: "backward" | "forward" | "nearest" | undefined
  readonly strictTokenBudget?: boolean | undefined
}
export function snapCompactionCutIndex(
  messages: ReadonlyArray<CompactionMessageLike>,
  rawCutIndex: number,
  options: SnapCompactionCutOptions = {}
): number {
  const n = messages.length
  if (n === 0) return 0
  const legal = computeLegalCompactionCutIndices(messages)
  if (options.keepRecentTokens !== undefined && Number.isFinite(options.keepRecentTokens)) {
    const budget = Math.max(0, Math.floor(options.keepRecentTokens))
    if (budget <= 0) return n
    let suffixTokens = estimateHistoryTokens(messages)
    let cursor = 0
    for (const candidate of legal) {
      while (cursor < candidate) {
        suffixTokens -= estimateMessageTokens(messages[cursor]!)
        cursor += 1
      }
      if (suffixTokens <= budget) {
        if (
          candidate === n &&
          options.strictTokenBudget === false &&
          legal.length >= 2 &&
          rawCutIndex < n
        ) {
          return legal[legal.length - 2]!
        }
        return candidate
      }
    }
    return n
  }
  const clamped = Math.max(0, Math.min(n, Math.floor(rawCutIndex)))
  const direction = options.direction ?? "backward"
  if (direction === "backward") {
    let best = legal[0]!
    for (const k of legal) {
      if (k <= clamped) best = k
      else break
    }
    return best <= clamped ? best : legal[0]!
  }
  if (direction === "forward") {
    for (const k of legal) {
      if (k >= clamped) return k
    }
    return n
  }
  let nearest = legal[0]!
  let bestDist = Math.abs(nearest - clamped)
  for (const k of legal) {
    const dist = Math.abs(k - clamped)
    if (dist < bestDist) {
      bestDist = dist
      nearest = k
    }
  }
  return nearest
}
export interface CompactionBoundaryPartition<
  TMessage extends CompactionMessageLike = CompactionMessageLike
> {
  readonly pinnedSystemMessages: ReadonlyArray<TMessage>
  readonly pinnedImmuneMessages: ReadonlyArray<TMessage>
  readonly evictedMessages: ReadonlyArray<TMessage>
  readonly retainedTail: ReadonlyArray<TMessage>
  readonly cutIndex: number
  readonly legalCutIndices: ReadonlyArray<number>
}
export function partitionCompactionHistory<
  TMessage extends CompactionMessageLike = CompactionMessageLike
>(
  messages: ReadonlyArray<TMessage>,
  options: {
    readonly rawCutIndex?: number | undefined
    readonly keepRecentTokens?: number | undefined
    readonly keepRecentCount?: number | undefined
    readonly direction?: "backward" | "forward" | "nearest" | undefined
    readonly strictTokenBudget?: boolean | undefined
  } = {}
): CompactionBoundaryPartition<TMessage> {
  let sysCount = 0
  while (sysCount < messages.length && messages[sysCount]!.role === "system") sysCount += 1
  const pinnedSystemMessages = messages.slice(0, sysCount)
  const nonSystem = sysCount > 0 ? messages.slice(sysCount) : messages
  const legalCutIndices = computeLegalCompactionCutIndices(nonSystem)
  const defaultRawCut =
    options.rawCutIndex !== undefined
      ? options.rawCutIndex
      : options.keepRecentCount !== undefined
        ? Math.max(0, nonSystem.length - Math.max(0, Math.floor(options.keepRecentCount)))
        : 0
  const cutIndex = snapCompactionCutIndex(nonSystem, defaultRawCut, {
    keepRecentTokens: options.keepRecentTokens,
    direction: options.direction,
    strictTokenBudget: options.strictTokenBudget
  })
  const rawEvicted = nonSystem.slice(0, cutIndex)
  const rawRetained = nonSystem.slice(cutIndex)
  const pinnedImmuneMessages: Array<TMessage> = []
  const evictedMessages: Array<TMessage> = []
  const seenImmuneContent = new Set<string>()
  for (const m of rawRetained) {
    if (isCompactionImmuneMessage(m)) seenImmuneContent.add(m.content.trim())
  }
  for (const m of rawEvicted) {
    if (m.role !== "tool" && isCompactionImmuneMessage(m)) {
      const key = m.content.trim()
      if (!seenImmuneContent.has(key)) {
        seenImmuneContent.add(key)
        pinnedImmuneMessages.push(stripReasoningFromMessage(m))
      }
      continue
    }
    evictedMessages.push(m)
  }
  return {
    pinnedSystemMessages,
    pinnedImmuneMessages,
    evictedMessages,
    retainedTail: repairToolPairInvariants(rawRetained),
    cutIndex,
    legalCutIndices
  }
}
export const TOOL_REJECTION_OR_PERMISSION_DENIAL_RE =
  /^(?:User denied execution of|User denied\b|Tool execution denied\b|Permission denied\b|Proposed edit rejected\b|Plan rejected\b|Control request rejected\b|User rejected\b)/i
const DENIED_OR_ERRORED_READ_RESULT_RE =
  /^(?:Error:|Tool error:|Refused:|Invalid arguments|File not found|ENOENT:|EACCES:|EISDIR:|Permission denied|Tool execution denied|User denied|<tool_use_error>|Aborted\b)/i
export function isDeniedOrErroredReadResult(content: string): boolean {
  const trimmed = content.trimStart()
  return trimmed.length > 0 && DENIED_OR_ERRORED_READ_RESULT_RE.test(trimmed)
}
export function normalizeTrackedPathForExclusion(rawPath: string, cwd?: string): string {
  const trimmed = rawPath.trim()
  if (trimmed.length === 0) return ""
  if (cwd && cwd.trim().length > 0) return path.resolve(cwd, trimmed).replace(/\\/g, "/")
  const normalized = path.posix.normalize(trimmed.replace(/\\/g, "/"))
  return normalized.startsWith("./") ? normalized.slice(2) : normalized
}
export function extractDeniedOrErroredReadPaths(
  messages: ReadonlyArray<CompactionMessageLike>,
  cwd?: string
): ReadonlySet<string> {
  const callById = new Map<string, { readonly name: string; readonly arguments: string }>()
  for (const msg of messages) {
    if (msg.role === "assistant" && msg.toolCalls) {
      for (const tc of msg.toolCalls) callById.set(tc.id, tc)
    }
  }
  const deniedPaths = new Set<string>()
  for (const msg of messages) {
    if (msg.role !== "tool") continue
    const paired = msg.toolCallId ? callById.get(msg.toolCallId) : undefined
    const toolName = (msg.toolName ?? paired?.name ?? "").trim().toLowerCase()
    const isReadOp = toolName === "read" || toolName === "read_file" || toolName === "read_image"
    const isMutateOp =
      toolName === "write" ||
      toolName === "write_file" ||
      toolName === "edit" ||
      toolName === "edit_file" ||
      toolName === "multi_edit" ||
      toolName === "notebook_edit"
    if (!isReadOp && !isMutateOp) continue
    const parsedArgs = paired ? safeParseJsonObject(paired.arguments) : {}
    const rawTarget = pickStringArg(parsedArgs, "filePath", "file_path", "path", "notebook_path")
    if (!rawTarget) continue
    const normAbs = normalizeTrackedPathForExclusion(rawTarget, cwd)
    const normRel = normalizeTrackedPathForExclusion(rawTarget)
    if (isReadOp) {
      if (isDeniedOrErroredReadResult(msg.content)) {
        if (normAbs) deniedPaths.add(normAbs)
        if (normRel) deniedPaths.add(normRel)
      } else {
        if (normAbs) deniedPaths.delete(normAbs)
        if (normRel) deniedPaths.delete(normRel)
      }
    } else if (!looksLikeToolFailure(msg.content) && !isDeniedOrErroredReadResult(msg.content)) {
      if (normAbs) deniedPaths.delete(normAbs)
      if (normRel) deniedPaths.delete(normRel)
    }
  }
  return deniedPaths
}
const USER_STANDING_CONSTRAINT_CLAUSE_RE =
  /\b(?:don't|do\s+not|never|stop\s+[a-z]+ing|must\s+not|please\s+don't|please\s+avoid|instead\s+of)\b|^(?:no[,!:\s]+(?:don't|do\s+not|use|keep|leave|skip|stop)|reject(?:ed)?\b|cancel\s+that\b|revert\s+that\b)|\[(?:plan|tool|command|edit)\s+rejected\]/i
function parsePriorStandingRejectionsBlock(content: string): ReadonlyArray<string> {
  const out: Array<string> = []
  const blockRe = /<standing_user_rejections>([\s\S]*?)<\/standing_user_rejections>/g
  let match: RegExpExecArray | null
  while ((match = blockRe.exec(content)) !== null) {
    for (const rawLine of (match[1] ?? "").split(/\r?\n/)) {
      const line = rawLine.trim()
      if (line.startsWith("- ") && line.length > 2) out.push(line.slice(2).trim())
    }
  }
  return out
}
export function extractStandingUserRejections(
  messages: ReadonlyArray<CompactionMessageLike>,
  options: {
    readonly maxItems?: number | undefined
    readonly maxItemChars?: number | undefined
  } = {}
): ReadonlyArray<string> {
  const maxItems = Math.max(1, Math.floor(options.maxItems ?? MAX_STANDING_USER_REJECTIONS_ITEMS))
  const maxItemChars = Math.max(80, Math.floor(options.maxItemChars ?? 240))
  const callById = new Map<string, { readonly name: string; readonly arguments: string }>()
  for (const msg of messages) {
    if (msg.role === "assistant" && msg.toolCalls) {
      for (const tc of msg.toolCalls) callById.set(tc.id, tc)
    }
  }
  const orderedByKey = new Map<string, string>()
  const addItem = (raw: string): void => {
    const cleaned = raw.replace(/\s+/g, " ").trim()
    if (cleaned.length < 4) return
    const clipped =
      cleaned.length > maxItemChars ? `${cleaned.slice(0, maxItemChars - 3)}...` : cleaned
    const key = clipped
      .toLowerCase()
      .replace(/\s+/g, " ")
      .replace(/[.;,!]+$/g, "")
      .trim()
    if (key.length === 0) return
    if (orderedByKey.has(key)) orderedByKey.delete(key)
    orderedByKey.set(key, clipped)
  }
  for (const msg of messages) {
    if (msg.content.includes(STANDING_USER_REJECTIONS_OPEN_TAG)) {
      for (const prev of parsePriorStandingRejectionsBlock(msg.content)) addItem(prev)
    }
    if (msg.role === "tool") {
      const trimmed = msg.content.trim()
      if (TOOL_REJECTION_OR_PERMISSION_DENIAL_RE.test(trimmed)) {
        const paired = msg.toolCallId ? callById.get(msg.toolCallId) : undefined
        const parsedArgs = paired ? safeParseJsonObject(paired.arguments) : {}
        const target =
          pickStringArg(parsedArgs, "command", "filePath", "file_path", "path", "url") || ""
        const firstLine = trimmed.split(/\r?\n/)[0]?.trim() ?? trimmed
        addItem(
          paired && target && !firstLine.includes(target.slice(0, 32))
            ? `[Tool rejected: ${paired.name}(${target.slice(0, 80)})] ${firstLine}`
            : `[Tool rejected] ${firstLine}`
        )
      }
      continue
    }
    if (msg.role !== "user" || isSyntheticMidTurnUserMessage(msg)) continue
    const ts = msg.content.trimStart()
    if (
      ts.startsWith("<compacted_context>") ||
      ts.startsWith(STANDING_USER_REJECTIONS_OPEN_TAG) ||
      ts.startsWith(SMOLSCAN_LEDGER_OPEN_TAG)
    ) {
      continue
    }
    const proseOnly = extractSubstantiveUserPromptText(msg.content).replace(/```[\s\S]*?```/g, " ")
    for (const rawLine of proseOnly.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (line.length === 0) continue
      const clauses = line.length > maxItemChars ? line.split(/(?<=[.!?])\s+/) : [line]
      for (const clause of clauses) {
        const trimmedClause = clause.trim()
        if (trimmedClause.length < 6) continue
        if (/^(?:why\s+don't\s+(?:we|you)|don't\s+you\s+think)\b/i.test(trimmedClause)) continue
        if (USER_STANDING_CONSTRAINT_CLAUSE_RE.test(trimmedClause)) addItem(trimmedClause)
      }
    }
  }
  return [...orderedByKey.values()].slice(-maxItems)
}
export function formatStandingUserRejectionsBlock(
  items: ReadonlyArray<string>,
  options: { readonly maxTokens?: number | undefined } = {}
): string {
  if (items.length === 0) return ""
  const maxTokens = Math.max(
    64,
    Math.floor(options.maxTokens ?? MAX_STANDING_USER_REJECTIONS_TOKENS)
  )
  const maxChars = Math.max(240, Math.floor(maxTokens * CONSERVATIVE_CHARS_PER_TOKEN))
  const header =
    "Standing user constraints & rejected actions (carry forward verbatim — do NOT violate or re-propose):"
  const overhead =
    STANDING_USER_REJECTIONS_OPEN_TAG.length +
    STANDING_USER_REJECTIONS_CLOSE_TAG.length +
    header.length +
    6
  const selectedReversed: Array<string> = []
  let usedChars = overhead
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const bullet = `- ${items[i]!}`
    if (selectedReversed.length > 0 && usedChars + bullet.length + 1 > maxChars) break
    const boundedBullet =
      usedChars + bullet.length + 1 > maxChars
        ? `- ${items[i]!.slice(0, Math.max(32, maxChars - usedChars - 6))}...`
        : bullet
    selectedReversed.push(boundedBullet)
    usedChars += boundedBullet.length + 1
  }
  if (selectedReversed.length === 0) return ""
  selectedReversed.reverse()
  return `${STANDING_USER_REJECTIONS_OPEN_TAG}\n${header}\n${selectedReversed.join("\n")}\n${STANDING_USER_REJECTIONS_CLOSE_TAG}`
}
const VERIFICATION_COMMAND_ANCHOR_RE =
  /\b(?:pnpm|npm|yarn|bun|vitest|tsc|tsgo|tsrs|pytest|cargo|coax|make|go\s+test|check|verify|test(?::[a-z0-9_-]+)?)\b/i
function parsePriorRecentStateAnchor(content: string): {
  readonly branchOrWorktree?: string | undefined
  readonly mutatedFiles: ReadonlyArray<string>
  readonly lastVerification?: string | undefined
  readonly openTasks: ReadonlyArray<string>
} {
  let branchOrWorktree: string | undefined
  const mutatedFiles: Array<string> = []
  let lastVerification: string | undefined
  const openTasks: Array<string> = []
  const re = /<recent-state-anchor>([\s\S]*?)<\/recent-state-anchor>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(content)) !== null) {
    for (const rawLine of (m[1] ?? "").split(/\r?\n/)) {
      const line = rawLine.trim()
      if (line.startsWith("Branch/worktree:")) {
        const v = line.slice("Branch/worktree:".length).trim()
        if (v) branchOrWorktree = v
      } else if (line.startsWith("Mutated files:")) {
        for (const item of line
          .slice("Mutated files:".length)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)) {
          if (!mutatedFiles.includes(item)) mutatedFiles.push(item)
        }
      } else if (line.startsWith("Last verification:")) {
        const v = line.slice("Last verification:".length).trim()
        if (v) lastVerification = v
      } else if (line.startsWith("Open tasks:")) {
        for (const item of line
          .slice("Open tasks:".length)
          .split(";")
          .map((s) => s.trim())
          .filter(Boolean)) {
          if (!openTasks.includes(item)) openTasks.push(item)
        }
      }
    }
  }
  return { branchOrWorktree, mutatedFiles, lastVerification, openTasks }
}
export function buildRecentStateAnchor(
  messages: ReadonlyArray<CompactionMessageLike>,
  options: {
    readonly activeWorktree?: string | undefined
    readonly activeBranch?: string | undefined
    readonly openTasks?: ReadonlyArray<string> | undefined
    readonly newestRetainedAssistantText?: string | undefined
    readonly maxChars?: number | undefined
  } = {}
): string {
  const maxChars = Math.min(
    MAX_RECENT_STATE_ANCHOR_CHARS,
    Math.max(200, Math.floor(options.maxChars ?? MAX_RECENT_STATE_ANCHOR_CHARS))
  )
  let detectedBranch = options.activeBranch?.trim() || undefined
  let detectedWorktree = options.activeWorktree?.trim() || undefined
  const mutatedSet = new Set<string>()
  let lastVerification: string | undefined
  let openTasks: Array<string> = options.openTasks ? [...options.openTasks] : []
  let latestAssistantProse = options.newestRetainedAssistantText?.trim() || ""
  const toolResultById = new Map<string, CompactionMessageLike>()
  for (const msg of messages) {
    if (msg.content.includes(RECENT_STATE_ANCHOR_OPEN_TAG)) {
      const prior = parsePriorRecentStateAnchor(msg.content)
      if (!detectedWorktree && !detectedBranch && prior.branchOrWorktree) {
        detectedWorktree = prior.branchOrWorktree
      }
      for (const f of prior.mutatedFiles) mutatedSet.add(f)
      if (prior.lastVerification) lastVerification = prior.lastVerification
      if (openTasks.length === 0 && prior.openTasks.length > 0) openTasks = [...prior.openTasks]
    }
    if (msg.role === "tool" && msg.toolCallId) toolResultById.set(msg.toolCallId, msg)
  }
  for (const msg of messages) {
    if (!detectedWorktree) {
      const wtMatch = /Active worktree:\s*([^\r\n]+)/.exec(msg.content)
      if (wtMatch?.[1]) detectedWorktree = wtMatch[1].trim()
    }
    if (!detectedBranch) {
      const brMatch = /\bOn branch\s+([A-Za-z0-9._/-]+)/.exec(msg.content)
      if (brMatch?.[1]) detectedBranch = brMatch[1].trim()
    }
    if (msg.role === "user" && msg.content.includes("<restored_todos")) {
      const parsedTodos: Array<string> = []
      for (const rawLine of msg.content.split(/\r?\n/)) {
        const m = /^-\s*[◐○]\s*\((in_progress|pending)\)\s*(.+?)(?:\s*\[id:[^\]]+\])?$/.exec(
          rawLine.trim()
        )
        if (m?.[2]) parsedTodos.push(`${m[2].trim()} (${m[1]})`)
      }
      if (parsedTodos.length > 0 && !options.openTasks) openTasks = parsedTodos
    }
    if (msg.role !== "assistant") continue
    if (
      !options.newestRetainedAssistantText &&
      msg.content.trim().length > 0 &&
      !msg.content.startsWith("Context compacted.") &&
      !msg.content.includes(MID_TURN_LEDGER_OPEN_TAG)
    ) {
      latestAssistantProse = msg.content.replace(/\s+/g, " ").trim()
    }
    if (!msg.toolCalls) continue
    for (const tc of msg.toolCalls) {
      const args = safeParseJsonObject(tc.arguments)
      const toolOut = toolResultById.get(tc.id)?.content ?? ""
      const lower = tc.name.toLowerCase()
      if (
        lower === "write" ||
        lower === "write_file" ||
        lower === "edit" ||
        lower === "edit_file" ||
        lower === "multi_edit" ||
        lower === "notebook_edit"
      ) {
        const target = pickStringArg(args, "filePath", "file_path", "path", "notebook_path")
        if (target && !looksLikeToolFailure(toolOut) && !isDeniedOrErroredReadResult(toolOut)) {
          mutatedSet.delete(target)
          mutatedSet.add(target)
        }
        continue
      }
      if (lower === "todowrite" && !options.openTasks) {
        const rawTodos = args["todos"]
        const todoArr: ReadonlyArray<unknown> = Array.isArray(rawTodos)
          ? rawTodos
          : typeof rawTodos === "string"
            ? (() => {
                try {
                  const p: unknown = JSON.parse(rawTodos)
                  return Array.isArray(p) ? p : []
                } catch {
                  return []
                }
              })()
            : []
        const active: Array<string> = []
        for (const item of todoArr) {
          if (typeof item === "object" && item !== null) {
            const rec = item as Record<string, unknown>
            const status = typeof rec["status"] === "string" ? rec["status"] : ""
            const content = typeof rec["content"] === "string" ? rec["content"].trim() : ""
            if ((status === "in_progress" || status === "pending") && content.length > 0) {
              active.push(`${content.slice(0, 80)} (${status})`)
            }
          }
        }
        openTasks = active
        continue
      }
      if (lower === "bash" || lower === "shell" || lower === "exec_command") {
        const cmd = pickStringArg(args, "command", "cmd").replace(/\s+/g, " ")
        if (!cmd) continue
        const wtCmdMatch =
          /\bgit\s+(?:-C\s+\S+\s+)?worktree\s+add\s+(?:-[bB]\s+(\S+)\s+)?(\S+)/.exec(cmd)
        if (wtCmdMatch && !looksLikeToolFailure(toolOut)) {
          if (wtCmdMatch[1] && !options.activeBranch) detectedBranch = wtCmdMatch[1]
          if (wtCmdMatch[2] && !options.activeWorktree) detectedWorktree = wtCmdMatch[2]
        }
        const checkoutMatch =
          /\bgit\s+(?:checkout\s+-[bB]|switch\s+-[cC])\s+([A-Za-z0-9._/-]+)/.exec(cmd)
        if (checkoutMatch?.[1] && !looksLikeToolFailure(toolOut) && !options.activeBranch) {
          detectedBranch = checkoutMatch[1]
        }
        if (VERIFICATION_COMMAND_ANCHOR_RE.test(cmd) && toolOut.trim().length > 0) {
          const sanitizedOut = sanitizeToolOutputForCompaction(toolOut)
          const { exitTag, oneLine } = summarizeBashResultOneLine(sanitizedOut)
          const failed =
            (exitTag !== "exit 0" && exitTag !== "done") ||
            /\b(?:FAIL|FAILED|AssertionError|error TS\d+)\b/.test(sanitizedOut)
          const suffix = oneLine.length > 0 ? ` — ${oneLine.slice(0, 80)}` : ""
          lastVerification = `[VERIFIED] ${failed ? "FAIL" : "PASS"} (${exitTag}) \`${cmd.slice(0, 80)}\`${suffix}`
        }
      }
    }
  }
  const lines: Array<string> = []
  const bwParts = [
    detectedBranch ? `branch=${detectedBranch}` : "",
    detectedWorktree ? `worktree=${detectedWorktree}` : ""
  ].filter(Boolean)
  if (bwParts.length > 0) lines.push(`Branch/worktree: ${bwParts.join(" · ")}`)
  const recentMutated = [...mutatedSet].reverse().slice(0, 12)
  if (recentMutated.length > 0) lines.push(`Mutated files: ${recentMutated.join(", ")}`)
  if (lastVerification) lines.push(`Last verification: ${lastVerification}`)
  if (openTasks.length > 0) lines.push(`Open tasks: ${openTasks.slice(0, 6).join("; ")}`)
  if (latestAssistantProse.length > 0) {
    lines.push(
      `Newest retained assistant state (already completed — do NOT summarize as pending): ${latestAssistantProse.slice(0, 420)}`
    )
  }
  if (lines.length === 0) return ""
  const innerBudget = Math.max(
    64,
    maxChars - RECENT_STATE_ANCHOR_OPEN_TAG.length - RECENT_STATE_ANCHOR_CLOSE_TAG.length - 2
  )
  let inner = lines.join("\n")
  if (inner.length > innerBudget) {
    inner = `${inner.slice(0, Math.max(32, innerBudget - 12)).trimEnd()}\n…[clipped]`
  }
  return `${RECENT_STATE_ANCHOR_OPEN_TAG}\n${inner}\n${RECENT_STATE_ANCHOR_CLOSE_TAG}`
}
