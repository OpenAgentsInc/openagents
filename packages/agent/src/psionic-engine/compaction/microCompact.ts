import { isCompactionImmuneMessage } from "./boundaries.ts"
import {
  DEFAULT_MICROCOMPACT_CACHE_TTL_MS,
  DEFAULT_MICROCOMPACT_KEEP_RECENT_ROUNDS,
  DEFAULT_MICROCOMPACT_KEEP_RECENT_TOOLS,
  DEFAULT_MICROCOMPACT_MIN_CHARS,
  DEFAULT_MICROCOMPACT_MIN_SAVED_TOKENS,
  DEFAULT_SUPERSEDED_READ_MIN_CHARS,
  DEFAULT_WARM_CACHE_HIGH_WATER_RATIO,
  DEFAULT_WARM_CACHE_MIN_SAVINGS_TOKENS,
  buildMicroCompactStub,
  detectSupersededReads,
  disarmEvictedReadCacheEntries,
  extractRawFilePathFromCall,
  isFailedToolResultContent,
  isMicroCompactedMessage,
  isToolEligibleForMicroCompact,
  normalizeMicroCompactFilePath,
  parseReadLineRange,
  unwrapMicroCompactToolCall,
  type FileStateCacheDisarmTarget,
  type MicroCompactMode,
  type SupersededReadInfo
} from "./microCompactHelpers.ts"
import {
  estimateHistoryTokens,
  estimateMessageTokens,
  type CompactionMessageLike,
  type CompactionToolCallLike
} from "./types.ts"
export * from "./microCompactHelpers.ts"
export interface MicroCompactOptions {
  readonly mode?: MicroCompactMode | undefined
  readonly keepRecentToolResults?: number | undefined
  readonly keepRecentRounds?: number | undefined
  readonly minCharsToCompact?: number | undefined
  readonly minSavedTokens?: number | undefined
  readonly minSavingsTokens?: number | undefined
  readonly eligibleTools?: ReadonlySet<string> | undefined
  readonly state?: MicroCompactState | undefined
  readonly nowMs?: number | undefined
  readonly lastTurnAtMs?: number | undefined
  readonly cacheTtlMs?: number | undefined
  readonly contextWindowTokens?: number | undefined
  readonly currentContextTokens?: number | undefined
  readonly highWaterRatio?: number | undefined
  readonly disarmWarmCache?: boolean | undefined
  readonly fileStateCache?: FileStateCacheDisarmTarget | undefined
  readonly cwd?: string | undefined
  readonly elideSupersededReads?: boolean | undefined
  readonly supersededReadMinChars?: number | undefined
}
export interface MicroCompactEntryRecord {
  readonly toolCallId: string
  readonly toolName: string
  readonly target?: string | undefined
  readonly originalChars: number
  readonly stubChars: number
  readonly savedTokens: number
  readonly stubContent: string
  readonly clearedAtMs: number
}
export interface MicroCompactResult<
  TMessage extends CompactionMessageLike = CompactionMessageLike
> {
  readonly messages: ReadonlyArray<TMessage>
  readonly changed: boolean
  readonly mode: MicroCompactMode
  readonly mutatedPrefix: boolean
  readonly disarmedByWarmCache: boolean
  readonly newlyCompactedIds: ReadonlyArray<string>
  readonly supersededReadIds: ReadonlyArray<string>
  readonly evictedReadPaths: ReadonlyArray<string>
  readonly replayedStickyIds: ReadonlyArray<string>
  readonly keptRecentToolIds: ReadonlyArray<string>
  readonly beforeTokens: number
  readonly afterTokens: number
  readonly savedTokens: number
}
export class MicroCompactState {
  private readonly stubs = new Map<string, MicroCompactEntryRecord>()
  private readonly _evictedReadPaths = new Set<string>()
  private _lastTurnCompletedAtMs: number | undefined
  private _totalTokensSaved = 0
  get size(): number {
    return this.stubs.size
  }
  get totalTokensSaved(): number {
    return this._totalTokensSaved
  }
  get lastTurnCompletedAtMs(): number | undefined {
    return this._lastTurnCompletedAtMs
  }
  markTurnCompleted(nowMs: number = Date.now()): void {
    this._lastTurnCompletedAtMs = nowMs
  }
  getStub(toolCallId: string): MicroCompactEntryRecord | undefined {
    return this.stubs.get(toolCallId)
  }
  hasStub(toolCallId: string): boolean {
    return this.stubs.has(toolCallId)
  }
  recordStub(record: MicroCompactEntryRecord): void {
    if (!this.stubs.has(record.toolCallId))
      this._totalTokensSaved += Math.max(0, record.savedTokens)
    this.stubs.set(record.toolCallId, record)
  }
  recordEvictedReadPaths(paths: Iterable<string>): void {
    for (const p of paths) if (p.trim().length > 0) this._evictedReadPaths.add(p)
  }
  evictedReadPaths(): ReadonlyArray<string> {
    return [...this._evictedReadPaths]
  }
  consumeEvictedReadPaths(): ReadonlyArray<string> {
    const out = [...this._evictedReadPaths]
    this._evictedReadPaths.clear()
    return out
  }
  clearedToolCallIds(): ReadonlyArray<string> {
    return [...this.stubs.keys()]
  }
  records(): ReadonlyArray<MicroCompactEntryRecord> {
    return [...this.stubs.values()]
  }
  clear(): void {
    this.stubs.clear()
    this._evictedReadPaths.clear()
    this._totalTokensSaved = 0
  }
  reset(): void {
    this.clear()
    this._lastTurnCompletedAtMs = undefined
  }
  clone(): MicroCompactState {
    const copy = new MicroCompactState()
    for (const [id, rec] of this.stubs) copy.stubs.set(id, { ...rec })
    for (const p of this._evictedReadPaths) copy._evictedReadPaths.add(p)
    copy._totalTokensSaved = this._totalTokensSaved
    copy._lastTurnCompletedAtMs = this._lastTurnCompletedAtMs
    return copy
  }
  apply<TMessage extends CompactionMessageLike>(
    messages: ReadonlyArray<TMessage>,
    options: Omit<MicroCompactOptions, "state"> = {}
  ): MicroCompactResult<TMessage> {
    return microCompactMessages(messages, { ...options, state: this })
  }
}
const PRESERVED_TOOL_ATTACHMENT_BLOCK_RE =
  /<(?:skill\s+name="[^"]+"[^>]*>[\s\S]*?<\/skill|nested_workspace_instructions\s+path="[^"]+">[\s\S]*?<\/nested_workspace_instructions|nested_gotchas\s+path="[^"]+">[\s\S]*?<\/nested_gotchas)>/g
function splitPreservedToolAttachments(content: string): {
  readonly baseContent: string
  readonly preservedBlocks: ReadonlyArray<string>
} {
  if (
    !content.includes("<skill ") &&
    !content.includes("<nested_workspace_instructions ") &&
    !content.includes("<nested_gotchas ")
  ) {
    return { baseContent: content, preservedBlocks: [] }
  }
  const preservedBlocks: Array<string> = []
  const baseContent = content
    .replace(PRESERVED_TOOL_ATTACHMENT_BLOCK_RE, (match) => {
      preservedBlocks.push(match)
      return ""
    })
    .trimEnd()
  return { baseContent, preservedBlocks }
}
function computeAtomicRoundSlices(
  messages: ReadonlyArray<CompactionMessageLike>
): ReadonlyArray<{ readonly startIndex: number; readonly endIndex: number }> {
  const slices: Array<{ readonly startIndex: number; readonly endIndex: number }> = []
  let i = 0
  while (i < messages.length) {
    const msg = messages[i]!
    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      let j = i + 1
      while (j < messages.length && messages[j]!.role === "tool") j += 1
      slices.push({ startIndex: i, endIndex: j })
      i = j
      continue
    }
    slices.push({ startIndex: i, endIndex: i + 1 })
    i += 1
  }
  return slices
}
export function microCompactMessages<
  TMessage extends CompactionMessageLike = CompactionMessageLike
>(
  messages: ReadonlyArray<TMessage>,
  options: MicroCompactOptions = {}
): MicroCompactResult<TMessage> {
  const beforeTokens = estimateHistoryTokens(messages)
  const nowMs = options.nowMs ?? Date.now()
  const state = options.state
  const warmCacheGuardRequested =
    options.disarmWarmCache === true ||
    (options.disarmWarmCache !== false &&
      (options.lastTurnAtMs !== undefined ||
        (options.contextWindowTokens !== undefined && state?.lastTurnCompletedAtMs !== undefined)))
  const effectiveLastTurnMs = options.lastTurnAtMs ?? state?.lastTurnCompletedAtMs
  const cacheTtlMs = Math.max(
    0,
    Math.floor(options.cacheTtlMs ?? DEFAULT_MICROCOMPACT_CACHE_TTL_MS)
  )
  const isCacheWarm =
    warmCacheGuardRequested &&
    effectiveLastTurnMs !== undefined &&
    Math.max(0, nowMs - effectiveLastTurnMs) <= cacheTtlMs
  const cacheExpired =
    warmCacheGuardRequested &&
    effectiveLastTurnMs !== undefined &&
    Math.max(0, nowMs - effectiveLastTurnMs) > cacheTtlMs
  const highWaterRatio = Math.min(
    0.98,
    Math.max(0.1, options.highWaterRatio ?? DEFAULT_WARM_CACHE_HIGH_WATER_RATIO)
  )
  const effectiveContextTokens = options.currentContextTokens ?? beforeTokens
  const occupancyRatio =
    options.contextWindowTokens !== undefined && options.contextWindowTokens > 0
      ? effectiveContextTokens / options.contextWindowTokens
      : undefined
  const highWaterCrossed = occupancyRatio !== undefined && occupancyRatio >= highWaterRatio
  const mode: MicroCompactMode =
    options.mode !== undefined
      ? options.mode
      : warmCacheGuardRequested
        ? cacheExpired
          ? "idle_ttl"
          : highWaterCrossed
            ? "pressure"
            : "sticky_only"
        : "pressure"
  if (messages.length === 0) {
    return {
      messages,
      changed: false,
      mode,
      mutatedPrefix: false,
      disarmedByWarmCache: false,
      newlyCompactedIds: [],
      supersededReadIds: [],
      evictedReadPaths: [],
      replayedStickyIds: [],
      keptRecentToolIds: [],
      beforeTokens: 0,
      afterTokens: 0,
      savedTokens: 0
    }
  }
  const keepRecentRounds = Math.max(
    0,
    Math.floor(options.keepRecentRounds ?? DEFAULT_MICROCOMPACT_KEEP_RECENT_ROUNDS)
  )
  const defaultKeepRecentTools =
    warmCacheGuardRequested && (cacheExpired || highWaterCrossed)
      ? Math.min(DEFAULT_MICROCOMPACT_KEEP_RECENT_TOOLS, keepRecentRounds)
      : DEFAULT_MICROCOMPACT_KEEP_RECENT_TOOLS
  const keepRecentTools = Math.max(
    0,
    Math.floor(options.keepRecentToolResults ?? defaultKeepRecentTools)
  )
  const minChars = Math.max(
    128,
    Math.floor(options.minCharsToCompact ?? DEFAULT_MICROCOMPACT_MIN_CHARS)
  )
  const supersededMinChars = Math.max(
    128,
    Math.floor(options.supersededReadMinChars ?? DEFAULT_SUPERSEDED_READ_MIN_CHARS)
  )
  const disarmedByWarmCache =
    mode !== "force" && mode !== "idle_ttl" && isCacheWarm && !highWaterCrossed
  const elideSupersededReads = options.elideSupersededReads !== false && !disarmedByWarmCache
  const defaultMinSavings =
    isCacheWarm && !highWaterCrossed
      ? DEFAULT_WARM_CACHE_MIN_SAVINGS_TOKENS
      : DEFAULT_MICROCOMPACT_MIN_SAVED_TOKENS
  const minSavedTokens = Math.max(
    0,
    Math.floor(options.minSavingsTokens ?? options.minSavedTokens ?? defaultMinSavings)
  )
  const toolCallById = new Map<string, CompactionToolCallLike>()
  for (const msg of messages) {
    if (msg.role === "assistant" && msg.toolCalls) {
      for (const tc of msg.toolCalls) toolCallById.set(tc.id, tc)
    }
  }
  const supersededReads = elideSupersededReads
    ? detectSupersededReads(messages, toolCallById, options.cwd)
    : new Map<number, SupersededReadInfo>()
  const slices = computeAtomicRoundSlices(messages)
  const protectedRoundStartIndex =
    keepRecentRounds > 0 && slices.length > 0
      ? slices[Math.max(0, slices.length - keepRecentRounds)]!.startIndex
      : messages.length
  const compactableIndices: Array<number> = []
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i]!
    if (msg.role !== "tool") continue
    if (!isToolEligibleForMicroCompact(msg.toolName, options.eligibleTools)) continue
    if (isCompactionImmuneMessage(msg)) continue
    compactableIndices.push(i)
  }
  const keptRecentSet = new Set<number>(
    keepRecentTools > 0 ? compactableIndices.slice(-keepRecentTools) : []
  )
  const keptRecentToolIds: Array<string> = []
  for (const idx of keptRecentSet) {
    const id = messages[idx]?.toolCallId
    if (id) keptRecentToolIds.push(id)
  }
  const toolCallIdCounts = new Map<string, number>()
  for (const idx of compactableIndices) {
    const id = messages[idx]?.toolCallId
    if (id) toolCallIdCounts.set(id, (toolCallIdCounts.get(id) ?? 0) + 1)
  }
  const resolveEffectiveReadMeta = (
    msg: CompactionMessageLike,
    pairedCall: CompactionToolCallLike | undefined
  ): {
    readonly normalizedReadPath?: string | undefined
    readonly readRange?: { readonly startLine: number; readonly endLine: number } | undefined
  } => {
    const unwrapped = unwrapMicroCompactToolCall(pairedCall)
    const rawTool =
      (msg.toolName === "call_dynamic_tool" ? unwrapped.effectiveToolName : msg.toolName) ??
      unwrapped.effectiveToolName ??
      ""
    const cleanTool = rawTool.trim().toLowerCase()
    if (
      cleanTool !== "read" &&
      cleanTool !== "read_file" &&
      cleanTool !== "read_pdf" &&
      cleanTool !== "notebook_read"
    )
      return {}
    const normPath = normalizeMicroCompactFilePath(
      extractRawFilePathFromCall(pairedCall),
      options.cwd
    )
    if (!normPath) return {}
    const contentLines = msg.content.length === 0 ? 0 : msg.content.split(/\r?\n/).length
    return { normalizedReadPath: normPath, readRange: parseReadLineRange(pairedCall, contentLines) }
  }
  const nextMessages: Array<TMessage> = [...messages]
  const replayedStickyIds: Array<string> = []
  const candidateReplacements: Array<{
    readonly index: number
    readonly toolCallId: string
    readonly toolName: string
    readonly target?: string | undefined
    readonly normalizedReadPath?: string | undefined
    readonly readRange?: { readonly startLine: number; readonly endLine: number } | undefined
    readonly originalChars: number
    readonly stubContent: string
    readonly savedTokens: number
    readonly isDuplicateId: boolean
    readonly isSupersededRead: boolean
  }> = []
  for (const idx of compactableIndices) {
    const msg = messages[idx]!
    const callId = msg.toolCallId ?? `idx_${idx}`
    const isDuplicateId =
      msg.toolCallId !== undefined && (toolCallIdCounts.get(msg.toolCallId) ?? 0) > 1
    const isProtectedRecent = idx >= protectedRoundStartIndex || keptRecentSet.has(idx)
    const supersededInfo = supersededReads.get(idx)
    const isSupersededRead = supersededInfo !== undefined
    const sticky = state?.getStub(callId)
    if (
      sticky &&
      (!msg.toolName || sticky.toolName === msg.toolName) &&
      !(isDuplicateId && isProtectedRecent && !isSupersededRead)
    ) {
      if (msg.content !== sticky.stubContent || (msg.images && msg.images.length > 0)) {
        const { images: _dropped, ...rest } = msg
        nextMessages[idx] = { ...rest, content: sticky.stubContent } as TMessage
        replayedStickyIds.push(callId)
      }
      continue
    }
    if (disarmedByWarmCache) continue
    if (!isSupersededRead && (mode === "sticky_only" || isProtectedRecent)) continue
    if (isMicroCompactedMessage(msg)) continue
    const { baseContent, preservedBlocks } = splitPreservedToolAttachments(msg.content)
    const hasImages = Boolean(msg.images && msg.images.length > 0)
    const effectiveMinChars = isSupersededRead ? Math.min(minChars, supersededMinChars) : minChars
    if (baseContent.length < effectiveMinChars && !hasImages) continue
    const pairedCall = msg.toolCallId ? toolCallById.get(msg.toolCallId) : undefined
    const { stub: rawStub, target } = buildMicroCompactStub({
      toolName: msg.toolName ?? "tool",
      content: baseContent,
      pairedCall,
      imageCount: msg.images?.length,
      supersededBy: supersededInfo?.supersededBy
    })
    const stub =
      preservedBlocks.length > 0 ? `${rawStub}\n\n${preservedBlocks.join("\n\n")}` : rawStub
    const { images: _dropped, ...rest } = msg
    const stubMsg = { ...rest, content: stub } as TMessage
    const origTok = estimateMessageTokens(msg)
    const stubTok = estimateMessageTokens(stubMsg)
    if (stubTok >= origTok) continue
    const readMeta = !isFailedToolResultContent(msg.content)
      ? resolveEffectiveReadMeta(msg, pairedCall)
      : {}
    candidateReplacements.push({
      index: idx,
      toolCallId: callId,
      toolName: msg.toolName ?? "tool",
      ...(target !== undefined ? { target } : {}),
      ...(readMeta.normalizedReadPath !== undefined
        ? { normalizedReadPath: readMeta.normalizedReadPath }
        : {}),
      ...(readMeta.readRange !== undefined ? { readRange: readMeta.readRange } : {}),
      originalChars: msg.content.length,
      stubContent: stub,
      savedTokens: origTok - stubTok,
      isDuplicateId,
      isSupersededRead
    })
  }
  const normalCandidates = candidateReplacements.filter((c) => !c.isSupersededRead)
  const projectedNormalSavings = normalCandidates.reduce((acc, c) => acc + c.savedTokens, 0)
  const shouldApplyNormal =
    !disarmedByWarmCache &&
    normalCandidates.length > 0 &&
    (mode === "force" ||
      mode === "idle_ttl" ||
      highWaterCrossed ||
      projectedNormalSavings >= minSavedTokens)
  const newlyCompactedIds: Array<string> = []
  const supersededReadIds: Array<string> = []
  const compactedReadCandidates: Array<{
    readonly path: string
    readonly startLine: number
    readonly endLine: number
  }> = []
  for (const rep of candidateReplacements) {
    if (!rep.isSupersededRead && !shouldApplyNormal) continue
    const { images: _dropped, ...rest } = nextMessages[rep.index]!
    nextMessages[rep.index] = { ...rest, content: rep.stubContent } as TMessage
    newlyCompactedIds.push(rep.toolCallId)
    if (rep.isSupersededRead) supersededReadIds.push(rep.toolCallId)
    if (rep.normalizedReadPath && rep.readRange) {
      compactedReadCandidates.push({
        path: rep.normalizedReadPath,
        startLine: rep.readRange.startLine,
        endLine: rep.readRange.endLine
      })
    }
    if (!rep.isDuplicateId) {
      state?.recordStub({
        toolCallId: rep.toolCallId,
        toolName: rep.toolName,
        ...(rep.target !== undefined ? { target: rep.target } : {}),
        originalChars: rep.originalChars,
        stubChars: rep.stubContent.length,
        savedTokens: rep.savedTokens,
        stubContent: rep.stubContent,
        clearedAtMs: nowMs
      })
    }
  }
  const changed = replayedStickyIds.length > 0 || newlyCompactedIds.length > 0
  const finalMessages = changed ? nextMessages : messages
  const afterTokens = changed ? estimateHistoryTokens(finalMessages) : beforeTokens
  const survivingReadsByPath = new Map<
    string,
    Array<{ readonly startLine: number; readonly endLine: number }>
  >()
  if (compactedReadCandidates.length > 0) {
    for (const msg of finalMessages) {
      if (msg.role !== "tool") continue
      if (isMicroCompactedMessage(msg) || isFailedToolResultContent(msg.content)) continue
      const pairedCall = msg.toolCallId ? toolCallById.get(msg.toolCallId) : undefined
      const meta = resolveEffectiveReadMeta(msg, pairedCall)
      if (!meta.normalizedReadPath || !meta.readRange) continue
      const list = survivingReadsByPath.get(meta.normalizedReadPath) ?? []
      list.push(meta.readRange)
      survivingReadsByPath.set(meta.normalizedReadPath, list)
    }
  }
  const evictedReadSet = new Set<string>()
  for (const cand of compactedReadCandidates) {
    const surviving = survivingReadsByPath.get(cand.path) ?? []
    if (!surviving.some((s) => s.startLine <= cand.startLine && s.endLine >= cand.endLine))
      evictedReadSet.add(cand.path)
  }
  const evictedReadPaths = [...evictedReadSet]
  if (evictedReadPaths.length > 0) {
    state?.recordEvictedReadPaths(evictedReadPaths)
    if (options.fileStateCache)
      disarmEvictedReadCacheEntries(options.fileStateCache, evictedReadPaths, options.cwd)
  }
  return {
    messages: finalMessages,
    changed,
    mode,
    mutatedPrefix: newlyCompactedIds.length > 0,
    disarmedByWarmCache,
    newlyCompactedIds,
    supersededReadIds,
    evictedReadPaths,
    replayedStickyIds,
    keptRecentToolIds,
    beforeTokens,
    afterTokens,
    savedTokens: Math.max(0, beforeTokens - afterTokens)
  }
}
