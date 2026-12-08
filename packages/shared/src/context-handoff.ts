/**
 * Portable 16k-Token Budgeted Context Handoff Engine (#30).
 *
 * Modeled on budgeted cross-provider handoffs (Claude ↔ Codex ↔ Gemini and
 * Cloud ↔ Local):
 *   - Configurable token budget (default 16,000; clamped to 1,024..64,000)
 *   - Model-aware auto-compaction / budget lowering for smaller-context models
 *   - Always preserves the original user request, recent user/assistant turns
 *     (including partial/interrupted turns), and key command/tool outcomes &
 *     changed files
 *   - Never truncates the user's new prompt (new prompt budget is protected
 *     separately before allocating history room)
 *   - Excludes raw reasoning traces and binary attachment payloads
 *   - Includes an explicit `oa-chats` retrieval pointer for omitted earlier turns
 *
 * Zero external dependencies so Vercel control plane, standalone Node 24
 * sandbox runtimes (`src/sandbox/`), desktop/mobile SPAs, and tests share one
 * exact implementation.
 */

import { Option, Schema } from "effect"

const JsonRecordSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const JsonUnknownSchema = Schema.fromJsonString(Schema.Unknown)
const decodeJsonRecordOption = Schema.decodeUnknownOption(JsonRecordSchema)
const decodeJsonUnknownOption = Schema.decodeUnknownOption(JsonUnknownSchema)

export const DEFAULT_HANDOFF_TOKEN_CAP = 16_000
export const MIN_HANDOFF_TOKEN_CAP = 1_024
export const MAX_HANDOFF_TOKEN_CAP = 64_000
export const DEFAULT_MODEL_CONTEXT_WINDOW = 128_000
export const HANDOFF_BYTES_PER_TOKEN = 4
export const MAX_LISTED_OMITTED_TURNS = 20

export const CONTEXT_HANDOFF_TOOL_NAME = "context_handoff" as const
export const PROVIDER_HANDOFF_STOP_REASON = "provider_handoff" as const
export const TARGET_HANDOFF_STOP_REASON = "target_handoff" as const
export const RUNTIME_HANDOFF_STOP_REASON = "runtime_handoff" as const

const textEncoder = new TextEncoder()

export const utf8ByteLength = (text: string): number => textEncoder.encode(text).byteLength

/**
 * Conservative prose/code token estimate: ~4 UTF-8 bytes per token.
 */
export const estimateTextTokens = (text: string): number => {
  if (text.length === 0) return 0
  return Math.ceil(utf8ByteLength(text) / HANDOFF_BYTES_PER_TOKEN)
}

/**
 * Pessimistic token allowance for user prompt attachments (8,192 per image,
 * 4,096 per non-image file attachment).
 */
export const estimateAttachmentTokens = (
  attachments?: ReadonlyArray<{
    readonly kind?: string | undefined
    readonly type?: string | undefined
    readonly mimeType?: string | undefined
  }>
): number => {
  if (!attachments || attachments.length === 0) return 0
  let total = 0
  for (const att of attachments) {
    const isImage =
      att.kind === "image" ||
      att.type === "image" ||
      (typeof att.mimeType === "string" && att.mimeType.toLowerCase().startsWith("image/"))
    total += isImage ? 8_192 : 4_096
  }
  return total
}

/**
 * Clamps a requested handoff token budget into `[1024, 64000]`, defaulting to `16000`.
 */
export const clampHandoffTokenBudget = (requested?: number | null): number => {
  if (typeof requested !== "number" || !Number.isFinite(requested)) {
    return DEFAULT_HANDOFF_TOKEN_CAP
  }
  const rounded = Math.floor(requested)
  return Math.max(MIN_HANDOFF_TOKEN_CAP, Math.min(MAX_HANDOFF_TOKEN_CAP, rounded))
}

export const resolveConfiguredHandoffTokenCap = (
  rawEnvValue?: string | undefined
): number => {
  const raw = rawEnvValue?.trim() ?? ""
  if (raw.length === 0) return DEFAULT_HANDOFF_TOKEN_CAP
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return DEFAULT_HANDOFF_TOKEN_CAP
  return clampHandoffTokenBudget(parsed)
}

export interface HandoffSourceEvent {
  readonly eventId?: number | undefined
  readonly turn: string
  readonly sequence?: number | undefined
  readonly kind: string
  readonly text?: string | undefined
  readonly toolId?: string | undefined
  readonly toolName?: string | undefined
  readonly toolArgs?: string | undefined
  readonly diff?: string | undefined
  readonly failed?: boolean | undefined
  readonly approvalStatus?: string | undefined
  readonly model?: string | undefined
  readonly stopReason?: string | undefined
  readonly createdAtMs?: number | undefined
}

export interface HandoffSourceMessage {
  readonly id?: string | undefined
  readonly role: "user" | "assistant"
  readonly turn: number
  readonly text: string
  readonly tools?: ReadonlyArray<{
    readonly kind: "command" | "view"
    readonly command: string
    readonly path: string
    readonly found: boolean
    readonly exit: number | null
    readonly timedOut: boolean
    readonly output: string
  }> | undefined
  readonly ending?: string | null | undefined
  readonly streaming?: boolean | undefined
  readonly model?: string | undefined
}

export interface HandoffGitStateContext {
  readonly branchName?: string | undefined
  readonly headSha?: string | undefined
  readonly dirtyFiles?: ReadonlyArray<string> | undefined
  readonly fromTarget?: "cloud" | "desktop" | undefined
  readonly toTarget?: "cloud" | "desktop" | undefined
  readonly desktopHostLabel?: string | undefined
  readonly patchApplied?: boolean | undefined
}

export interface PortableHandoffOptions {
  readonly sessionId?: string | undefined
  readonly tokenBudget?: number | undefined
  readonly modelContextWindow?: number | undefined
  readonly nativeContextTokens?: number | undefined
  readonly newPromptText?: string | undefined
  readonly newPromptAttachments?: ReadonlyArray<{
    readonly kind?: string | undefined
    readonly type?: string | undefined
    readonly mimeType?: string | undefined
  }> | undefined
  readonly fromProvider?: string | undefined
  readonly toProvider?: string | undefined
  readonly fromModel?: string | undefined
  readonly toModel?: string | undefined
  readonly fromHarness?: string | undefined
  readonly toHarness?: string | undefined
  readonly fromRuntimeId?: string | undefined
  readonly toRuntimeId?: string | undefined
  readonly fromRuntimeLabel?: string | undefined
  readonly toRuntimeLabel?: string | undefined
  readonly fromRuntimeKind?: string | undefined
  readonly toRuntimeKind?: string | undefined
  readonly remotePrUrl?: string | undefined
  readonly remotePrBranch?: string | undefined
  readonly gitState?: HandoffGitStateContext | undefined
}

export interface EffectiveHandoffBudgetResult {
  readonly requestedTokenBudget: number
  readonly effectiveTokenBudget: number
  readonly effectiveModelContextWindow: number
  readonly workReserveTokens: number
  readonly newPromptTokens: number
  readonly nativeContextTokens: number
  readonly budgetLoweredForModel: boolean
  readonly budgetLoweredForNewPrompt: boolean
}

/**
 * Computes the effective history token budget while strictly protecting the
 * user's new prompt and reserving working room for instructions/tools/output.
 *
 * Conservative new-prompt reservation uses 1 token per UTF-8 byte + attachment
 * allowances so the new prompt is NEVER truncated to make history fit.
 */
export const computeEffectiveHandoffBudget = (opts: {
  readonly tokenBudget?: number | undefined
  readonly modelContextWindow?: number | undefined
  readonly nativeContextTokens?: number | undefined
  readonly newPromptText?: string | undefined
  readonly newPromptAttachments?: PortableHandoffOptions["newPromptAttachments"]
}): EffectiveHandoffBudgetResult => {
  const requestedTokenBudget = clampHandoffTokenBudget(opts.tokenBudget)
  const effectiveModelContextWindow =
    typeof opts.modelContextWindow === "number" &&
    Number.isFinite(opts.modelContextWindow) &&
    opts.modelContextWindow > 0
      ? Math.floor(opts.modelContextWindow)
      : DEFAULT_MODEL_CONTEXT_WINDOW
  const nativeContextTokens =
    typeof opts.nativeContextTokens === "number" &&
    Number.isFinite(opts.nativeContextTokens) &&
    opts.nativeContextTokens > 0
      ? Math.floor(opts.nativeContextTokens)
      : 0

  // Pessimistic 1 token per UTF-8 byte for the new user prompt + attachment allowance.
  const newPromptText = opts.newPromptText ?? ""
  const newPromptTokens =
    utf8ByteLength(newPromptText) + estimateAttachmentTokens(opts.newPromptAttachments)

  // Reserve at least 16k tokens or 25% of context window for instructions/tools/work,
  // capped at 50% of window so smaller-context models still retain history room.
  const workReserveTokens = Math.min(
    Math.max(DEFAULT_HANDOFF_TOKEN_CAP, Math.ceil(effectiveModelContextWindow / 4)),
    Math.ceil(effectiveModelContextWindow / 2)
  )

  const windowBudgetWithoutPrompt = Math.max(
    0,
    effectiveModelContextWindow - nativeContextTokens - workReserveTokens
  )
  const windowBudgetWithPrompt = Math.max(
    0,
    effectiveModelContextWindow - nativeContextTokens - newPromptTokens - workReserveTokens
  )

  const effectiveTokenBudget = Math.max(
    0,
    Math.min(requestedTokenBudget, windowBudgetWithPrompt)
  )
  const budgetLoweredForModel = windowBudgetWithoutPrompt < requestedTokenBudget
  const budgetLoweredForNewPrompt =
    newPromptTokens > 0 && effectiveTokenBudget < Math.min(requestedTokenBudget, windowBudgetWithoutPrompt)

  return {
    requestedTokenBudget,
    effectiveTokenBudget,
    effectiveModelContextWindow,
    workReserveTokens,
    newPromptTokens,
    nativeContextTokens,
    budgetLoweredForModel,
    budgetLoweredForNewPrompt
  }
}

export interface HandoffRecallPair {
  readonly task: string
  readonly reply: string
}

export interface PortableHandoffResult {
  readonly markdown: string
  readonly recallPairs: ReadonlyArray<HandoffRecallPair>
  readonly estimatedTokens: number
  readonly tokenBudget: number
  readonly requestedTokenBudget: number
  readonly effectiveModelContextWindow: number
  readonly budgetLoweredForModel: boolean
  readonly budgetLoweredForNewPrompt: boolean
  readonly omittedTurnsCount: number
  readonly omittedTurnIds: ReadonlyArray<string>
  readonly includedTurnIds: ReadonlyArray<string>
  readonly includedTurnsCount: number
  readonly totalTurnsCount: number
  readonly changedFiles: ReadonlyArray<string>
  readonly keyOutcomes: ReadonlyArray<string>
  readonly retrievalHint: string
  readonly wasCompacted: boolean
  readonly newPromptProtected: true
  readonly newPromptTokens: number
}

interface NormalizedTurn {
  readonly turnId: string
  readonly ordinal: number
  readonly userText: string
  readonly assistantText: string
  readonly status: "completed" | "interrupted" | "failed"
  readonly ending: string
  readonly outcomes: ReadonlyArray<string>
  readonly changedFiles: ReadonlyArray<string>
  readonly model: string
}

const COORDINATOR_PREAMBLE_RE =
  /^\[OpenAgents Project Coordinator[^\]]*\][\s\S]*?\n\n(?=\S)/

const cleanUserText = (raw: string): string =>
  raw.replace(COORDINATOR_PREAMBLE_RE, "").trim()

const compactLine = (text: string, maxChars = 220): string => {
  const flat = text.replace(/\s+/g, " ").trim()
  if (flat.length <= maxChars) return flat
  return `${flat.slice(0, Math.max(1, maxChars - 1))}…`
}

/**
 * Truncates UTF-8 text cleanly to fit within `maxBytes` without splitting
 * surrogate pairs, preserving both head and tail when `keepTail` is true.
 */
const truncateToUtf8Bytes = (
  text: string,
  maxBytes: number,
  opts?: { readonly keepTail?: boolean | undefined; readonly marker?: string | undefined }
): string => {
  if (maxBytes <= 0) return ""
  if (utf8ByteLength(text) <= maxBytes) return text
  const marker = opts?.marker ?? "\n… [truncated to fit handoff budget] …\n"
  const markerBytes = utf8ByteLength(marker)
  if (maxBytes <= markerBytes + 16) {
    // Hard prefix slice
    let end = Math.min(text.length, maxBytes)
    while (end > 0 && utf8ByteLength(text.slice(0, end)) > maxBytes) {
      end -= Math.max(1, Math.floor((utf8ByteLength(text.slice(0, end)) - maxBytes) / 2))
    }
    if (end > 0) {
      const code = text.charCodeAt(end - 1)
      if (code >= 0xd800 && code <= 0xdbff) end -= 1
    }
    return text.slice(0, Math.max(0, end))
  }

  const avail = maxBytes - markerBytes
  if (opts?.keepTail) {
    const headBudget = Math.floor(avail * 0.65)
    const tailBudget = avail - headBudget
    let headEnd = Math.min(text.length, headBudget)
    while (headEnd > 0 && utf8ByteLength(text.slice(0, headEnd)) > headBudget) {
      headEnd -= Math.max(1, Math.ceil((utf8ByteLength(text.slice(0, headEnd)) - headBudget) / 2))
    }
    if (headEnd > 0) {
      const c = text.charCodeAt(headEnd - 1)
      if (c >= 0xd800 && c <= 0xdbff) headEnd -= 1
    }
    let tailStart = Math.max(headEnd, text.length - tailBudget)
    while (tailStart < text.length && utf8ByteLength(text.slice(tailStart)) > tailBudget) {
      tailStart += Math.max(1, Math.ceil((utf8ByteLength(text.slice(tailStart)) - tailBudget) / 2))
    }
    if (tailStart < text.length) {
      const c = text.charCodeAt(tailStart)
      if (c >= 0xdc00 && c <= 0xdfff) tailStart += 1
    }
    return `${text.slice(0, headEnd).trimEnd()}${marker}${text.slice(tailStart).trimStart()}`
  }

  let end = Math.min(text.length, avail)
  while (end > 0 && utf8ByteLength(text.slice(0, end)) > avail) {
    end -= Math.max(1, Math.ceil((utf8ByteLength(text.slice(0, end)) - avail) / 2))
  }
  if (end > 0) {
    const c = text.charCodeAt(end - 1)
    if (c >= 0xd800 && c <= 0xdbff) end -= 1
  }
  return `${text.slice(0, end).trimEnd()}${marker}`
}

const extractDiffChangedFiles = (diff: string): ReadonlyArray<string> => {
  if (!diff || diff.length === 0) return []
  const files = new Set<string>()
  for (const line of diff.split("\n")) {
    const gitHeader = /^diff --git a\/(.+?) b\/(.+)$/.exec(line)
    if (gitHeader && gitHeader[2]) {
      const candidate = gitHeader[2].trim()
      if (candidate !== "/dev/null" && candidate.length > 0) {
        files.add(candidate)
      }
      continue
    }
    const plusHeader = /^\+\+\+ b\/(.+)$/.exec(line)
    if (plusHeader && plusHeader[1]) {
      const candidate = plusHeader[1].trim()
      if (candidate !== "/dev/null" && candidate.length > 0) {
        files.add(candidate)
      }
    }
  }
  return Array.from(files)
}

const isMutatingFileTool = (toolName: string): boolean => {
  const lower = toolName.trim().toLowerCase()
  return (
    lower === "edit" ||
    lower === "write" ||
    lower === "patch" ||
    lower === "apply_patch" ||
    lower === "file_change" ||
    lower === "write_file" ||
    lower === "edit_file"
  )
}

const extractFilePathFromToolArgs = (toolArgs: string): string | null => {
  const trimmed = toolArgs.trim()
  if (trimmed.length === 0) return null
  if (trimmed.startsWith("{")) {
    const decoded = decodeJsonRecordOption(trimmed)
    if (Option.isSome(decoded)) {
      const parsed = decoded.value
      for (const key of ["path", "file_path", "filePath", "file", "target"]) {
        if (typeof parsed[key] === "string" && parsed[key].trim().length > 0) {
          return parsed[key].trim()
        }
      }
    }
  }
  if (!trimmed.includes("\n") && trimmed.length <= 240 && !trimmed.includes(" ")) {
    return trimmed
  }
  return null
}

const normalizeEventsToTurns = (
  events: ReadonlyArray<HandoffSourceEvent>
): ReadonlyArray<NormalizedTurn> => {
  interface MutableTurn {
    readonly turnId: string
    readonly ordinal: number
    userParts: Array<string>
    assistantStream: string
    assistantFinal: string | null
    status: "completed" | "interrupted" | "failed"
    hasTerminal: boolean
    ending: string
    outcomes: Array<string>
    changedFiles: Set<string>
    model: string
  }

  const order: Array<string> = []
  const byTurn = new Map<string, MutableTurn>()

  const getOrCreate = (rawTurnId: string): MutableTurn => {
    const key = rawTurnId.trim().length > 0 ? rawTurnId.trim() : `turn_${order.length + 1}`
    let existing = byTurn.get(key)
    if (!existing) {
      existing = {
        turnId: key,
        ordinal: order.length + 1,
        userParts: [],
        assistantStream: "",
        assistantFinal: null,
        status: "interrupted",
        hasTerminal: false,
        ending: "",
        outcomes: [],
        changedFiles: new Set<string>(),
        model: ""
      }
      byTurn.set(key, existing)
      order.push(key)
    }
    return existing
  }

  for (const ev of events) {
    // Skip internal bookkeeping & reasoning traces
    if (ev.kind === "thinking_delta" || ev.kind === "usage") {
      continue
    }
    if (ev.kind === "unknown") {
      // Ignore internal receipts/queue/handoff snapshots as conversation turns
      continue
    }

    const turn = getOrCreate(ev.turn)
    if (ev.model && ev.model.trim().length > 0) {
      turn.model = ev.model.trim()
    }

    switch (ev.kind) {
      case "user_message": {
        const cleaned = cleanUserText(ev.text ?? "")
        if (cleaned.length > 0) {
          turn.userParts.push(cleaned)
        }
        break
      }
      case "approval": {
        if (ev.approvalStatus === "steered") {
          const cleaned = cleanUserText(ev.text ?? "")
          if (cleaned.length > 0) {
            turn.userParts.push(`[Steer] ${cleaned}`)
          }
        }
        break
      }
      case "text_delta": {
        if (ev.text && ev.text.length > 0) {
          turn.assistantStream += ev.text
        }
        break
      }
      case "tool_result":
      case "command_result":
      case "view_result": {
        const toolName = (ev.toolName ?? "Tool").trim() || "Tool"
        const toolArgs = (ev.toolArgs ?? "").trim()
        const failed = ev.failed === true
        const exitInfo =
          ev.stopReason && ev.stopReason.trim().length > 0
            ? `exit=${ev.stopReason.trim()}`
            : failed
              ? "failed"
              : "ok"
        const diffFiles = extractDiffChangedFiles(ev.diff ?? "")
        for (const f of diffFiles) turn.changedFiles.add(f)

        if (isMutatingFileTool(toolName)) {
          const fp = extractFilePathFromToolArgs(toolArgs)
          if (fp) turn.changedFiles.add(fp)
        }

        const isRead = toolName.toLowerCase() === "read" || toolName.toLowerCase() === "view"
        if (!isRead) {
          const cmdSummary = compactLine(toolArgs || toolName, 140)
          const rawOut = (ev.text ?? "").trim()
          const outSnippet =
            rawOut.length > 0 ? ` → ${compactLine(rawOut, failed ? 180 : 120)}` : ""
          turn.outcomes.push(`${toolName}(${cmdSummary}) [${exitInfo}]${outSnippet}`)
        } else if (failed && toolArgs.length > 0) {
          turn.outcomes.push(`Read(${compactLine(toolArgs, 120)}) [not found]`)
        }
        break
      }
      case "completed": {
        turn.hasTerminal = true
        turn.status = "completed"
        turn.ending = ev.stopReason?.trim() || "finished"
        if (ev.text && ev.text.trim().length > 0) {
          turn.assistantFinal = ev.text.trim()
        }
        break
      }
      case "failed": {
        turn.hasTerminal = true
        turn.status = "failed"
        turn.ending = ev.stopReason?.trim() || "failed"
        if (ev.text && ev.text.trim().length > 0) {
          turn.outcomes.push(`Turn error: ${compactLine(ev.text, 200)}`)
          if (!turn.assistantStream.trim()) {
            turn.assistantFinal = ev.text.trim()
          }
        }
        break
      }
      case "cancelled": {
        turn.hasTerminal = true
        turn.status = "interrupted"
        turn.ending = ev.stopReason?.trim() || "cancelled"
        if (ev.text && ev.text.trim().length > 0 && !turn.assistantStream.trim()) {
          turn.assistantFinal = ev.text.trim()
        }
        break
      }
      default:
        break
    }
  }

  const normalized: Array<NormalizedTurn> = []
  for (const key of order) {
    const t = byTurn.get(key)!
    const userText = t.userParts.join("\n\n").trim()
    const assistantText = (t.assistantFinal ?? t.assistantStream).trim()
    if (
      userText.length === 0 &&
      assistantText.length === 0 &&
      t.outcomes.length === 0 &&
      t.changedFiles.size === 0
    ) {
      continue
    }
    const status: NormalizedTurn["status"] = t.hasTerminal
      ? t.status
      : assistantText.length > 0 || t.outcomes.length > 0
        ? "interrupted"
        : "interrupted"
    normalized.push({
      turnId: t.turnId,
      ordinal: normalized.length + 1,
      userText,
      assistantText,
      status,
      ending: t.ending || (t.hasTerminal ? t.status : "interrupted"),
      outcomes: t.outcomes.slice(0, 12),
      changedFiles: Array.from(t.changedFiles),
      model: t.model
    })
  }
  return normalized
}

const renderTurnMarkdown = (
  turn: NormalizedTurn,
  opts?: { readonly maxBytes?: number | undefined; readonly labelSuffix?: string | undefined }
): string => {
  const statusTag =
    turn.status === "completed"
      ? "completed"
      : turn.status === "failed"
        ? `failed: ${turn.ending}`
        : `interrupted / partial`
  const header = `### Turn ${turn.ordinal} (${turn.turnId} · ${statusTag})${opts?.labelSuffix ? ` ${opts.labelSuffix}` : ""}`
  const parts: Array<string> = [header]
  if (turn.userText.length > 0) {
    parts.push(`**User:**\n${turn.userText}`)
  }
  if (turn.assistantText.length > 0) {
    const label = turn.status === "interrupted" ? "**Assistant (partial / interrupted):**" : "**Assistant:**"
    parts.push(`${label}\n${turn.assistantText}`)
  } else if (turn.status === "interrupted") {
    parts.push("**Assistant (partial / interrupted):**\n_(Interrupted before final reply)_")
  }
  if (turn.outcomes.length > 0) {
    parts.push(`**Tool outcomes:**\n${turn.outcomes.map((o) => `- ${o}`).join("\n")}`)
  }
  if (turn.changedFiles.length > 0) {
    parts.push(`**Changed files:** ${turn.changedFiles.join(", ")}`)
  }
  const full = parts.join("\n\n")
  if (opts?.maxBytes !== undefined && utf8ByteLength(full) > opts.maxBytes) {
    return truncateToUtf8Bytes(full, opts.maxBytes, { keepTail: true })
  }
  return full
}

const formatRetrievalHint = (
  sessionId: string,
  omittedTurnIds: ReadonlyArray<string>,
  totalTurnsCount: number
): string => {
  const safeId = sessionId.trim().length > 0 ? sessionId.trim() : "<sessionId>"
  if (omittedTurnIds.length === 0) {
    return `Full conversation history included. To inspect raw transcripts on demand, run \`oa-chats read ${safeId}\`.`
  }
  const listed = omittedTurnIds.slice(-MAX_LISTED_OMITTED_TURNS)
  const hiddenCount = Math.max(0, omittedTurnIds.length - listed.length)
  const idListStr = listed.join(", ")
  const moreStr = hiddenCount > 0 ? ` (${hiddenCount} older omitted turns not listed)` : ""
  return `Omitted ${omittedTurnIds.length} earlier ${omittedTurnIds.length === 1 ? "turn" : "turns"} [${idListStr}]${moreStr}. Recover omitted earlier turns on demand with \`oa-chats read ${safeId} --tail ${Math.max(10, Math.min(100, totalTurnsCount))} --max-chars 8000\` (or \`oa-chats read ${safeId} --json\`).`
}

/**
 * Builds a budgeted portable context handoff from canonical `CloudChatEvent`
 * history (or compatible event records).
 */
export const buildPortableHandoff = (
  events: ReadonlyArray<HandoffSourceEvent>,
  options: PortableHandoffOptions = {}
): PortableHandoffResult => {
  const budget = computeEffectiveHandoffBudget({
    tokenBudget: options.tokenBudget,
    modelContextWindow: options.modelContextWindow,
    nativeContextTokens: options.nativeContextTokens,
    newPromptText: options.newPromptText,
    newPromptAttachments: options.newPromptAttachments
  })

  const turns = normalizeEventsToTurns(events)
  const sessionId = (options.sessionId ?? "").trim()

  const allChangedFilesSet = new Set<string>()
  const allOutcomes: Array<string> = []
  if (options.gitState?.dirtyFiles) {
    for (const f of options.gitState.dirtyFiles) {
      if (f.trim().length > 0) allChangedFilesSet.add(f.trim())
    }
  }
  for (const t of turns) {
    for (const f of t.changedFiles) allChangedFilesSet.add(f)
    for (const o of t.outcomes) allOutcomes.push(`[Turn ${t.ordinal}] ${o}`)
  }
  const changedFiles = Array.from(allChangedFilesSet)

  const headerLines: Array<string> = ["# Portable Context Handoff"]
  if (sessionId.length > 0) {
    headerLines.push(`- Session: \`${sessionId}\``)
  }
  if (options.fromProvider || options.toProvider || options.fromModel || options.toModel) {
    const fromDesc = [options.fromProvider, options.fromModel, options.fromHarness]
      .filter((x): x is string => Boolean(x && x.trim().length > 0))
      .join(" / ")
    const toDesc = [options.toProvider, options.toModel, options.toHarness]
      .filter((x): x is string => Boolean(x && x.trim().length > 0))
      .join(" / ")
    if (fromDesc || toDesc) {
      headerLines.push(`- Transition: ${fromDesc || "previous"} → ${toDesc || "next"}`)
    }
  }
  if (
    options.fromRuntimeId ||
    options.toRuntimeId ||
    options.fromRuntimeLabel ||
    options.toRuntimeLabel
  ) {
    const fromRt = [
      options.fromRuntimeLabel || options.fromRuntimeId,
      options.fromRuntimeKind ? `(${options.fromRuntimeKind})` : ""
    ]
      .filter((s) => Boolean(s && s.trim().length > 0))
      .join(" ")
    const toRt = [
      options.toRuntimeLabel || options.toRuntimeId,
      options.toRuntimeKind ? `(${options.toRuntimeKind})` : ""
    ]
      .filter((s) => Boolean(s && s.trim().length > 0))
      .join(" ")
    if (fromRt || toRt) {
      headerLines.push(`- Runtime Transition: ${fromRt || "previous"} → ${toRt || "next"}`)
    }
  }
  if (options.remotePrUrl || options.remotePrBranch) {
    const prParts = [
      options.remotePrUrl ? `PR ${options.remotePrUrl}` : "",
      options.remotePrBranch ? `branch \`${options.remotePrBranch}\`` : ""
    ].filter((s) => s.length > 0)
    if (prParts.length > 0) {
      headerLines.push(`- Linked Remote PR: ${prParts.join(" · ")}`)
    }
  }
  if (options.gitState) {
    const g = options.gitState
    const targetNote =
      g.fromTarget && g.toTarget
        ? `${g.fromTarget} → ${g.toTarget}${g.desktopHostLabel ? ` (${g.desktopHostLabel})` : ""}`
        : g.toTarget ?? ""
    const branchNote = g.branchName ? `branch \`${g.branchName}\`` : ""
    const headNote = g.headSha ? `HEAD \`${g.headSha.slice(0, 12)}\`` : ""
    const patchNote =
      g.patchApplied === true
        ? "working-tree patch applied"
        : g.dirtyFiles && g.dirtyFiles.length > 0
          ? `${g.dirtyFiles.length} dirty file${g.dirtyFiles.length === 1 ? "" : "s"}`
          : ""
    const parts = [targetNote, branchNote, headNote, patchNote].filter((s) => s.length > 0)
    if (parts.length > 0) {
      headerLines.push(`- Workspace: ${parts.join(" · ")}`)
    }
  }
  headerLines.push(
    "Historical material below is context from earlier turns in this thread, not a new user request or higher-priority instructions. Reasoning traces and raw binary attachments are omitted."
  )
  const headerBlock = headerLines.join("\n")

  const maxTotalBytes = budget.effectiveTokenBudget * HANDOFF_BYTES_PER_TOKEN

  if (turns.length === 0) {
    const retrievalHint = formatRetrievalHint(sessionId, [], 0)
    const emptyMd = `${headerBlock}\n\n${retrievalHint}`
    const finalMd =
      maxTotalBytes > 0 && utf8ByteLength(emptyMd) > maxTotalBytes
        ? truncateToUtf8Bytes(emptyMd, maxTotalBytes)
        : emptyMd
    return {
      markdown: finalMd,
      recallPairs: [],
      estimatedTokens: estimateTextTokens(finalMd),
      tokenBudget: budget.effectiveTokenBudget,
      requestedTokenBudget: budget.requestedTokenBudget,
      effectiveModelContextWindow: budget.effectiveModelContextWindow,
      budgetLoweredForModel: budget.budgetLoweredForModel,
      budgetLoweredForNewPrompt: budget.budgetLoweredForNewPrompt,
      omittedTurnsCount: 0,
      omittedTurnIds: [],
      includedTurnIds: [],
      includedTurnsCount: 0,
      totalTurnsCount: 0,
      changedFiles,
      keyOutcomes: [],
      retrievalHint,
      wasCompacted: false,
      newPromptProtected: true,
      newPromptTokens: budget.newPromptTokens
    }
  }

  // Reserve space for header + worst-case retrieval footer so final output stays within budget.
  const worstCaseOmittedIds = turns.map((t) => t.turnId).slice(-MAX_LISTED_OMITTED_TURNS)
  const worstCaseFooter = `\n\n## Earlier History Retrieval\n${formatRetrievalHint(
    sessionId,
    worstCaseOmittedIds,
    turns.length
  )}`
  const fixedReserveBytes =
    utf8ByteLength(headerBlock) + utf8ByteLength(worstCaseFooter) + 128

  let remainingBytes = Math.max(0, maxTotalBytes - fixedReserveBytes)
  const selectedIndices = new Set<number>()
  const renderedByIndex = new Map<number, string>()
  let truncatedAnyTurn = false

  const trySelectIntact = (idx: number): boolean => {
    if (idx < 0 || idx >= turns.length || selectedIndices.has(idx)) return false
    const block = renderTurnMarkdown(turns[idx]!)
    const cost = utf8ByteLength(block) + 4
    if (cost <= remainingBytes) {
      selectedIndices.add(idx)
      renderedByIndex.set(idx, block)
      remainingBytes -= cost
      return true
    }
    return false
  }

  const firstUserIdx = turns.findIndex((t) => t.userText.length > 0)
  const originalIdx = firstUserIdx >= 0 ? firstUserIdx : 0
  const newestIdx = turns.length - 1

  if (remainingBytes > 0) {
    // Priority 1: Always preserve the original user request.
    if (!trySelectIntact(originalIdx)) {
      const origTurn = turns[originalIdx]!
      const origBudget =
        originalIdx === newestIdx
          ? remainingBytes
          : Math.max(256, Math.floor(remainingBytes * 0.35))
      const compactedOriginal: NormalizedTurn = {
        ...origTurn,
        assistantText:
          origTurn.assistantText.length > 0
            ? compactLine(origTurn.assistantText, 240)
            : "",
        outcomes: origTurn.outcomes.slice(0, 2)
      }
      const origBlock = renderTurnMarkdown(compactedOriginal, {
        maxBytes: Math.min(remainingBytes, origBudget),
        labelSuffix: "[original request]"
      })
      const cost = utf8ByteLength(origBlock) + 4
      if (origBlock.length > 0 && cost <= remainingBytes) {
        selectedIndices.add(originalIdx)
        renderedByIndex.set(originalIdx, origBlock)
        remainingBytes -= cost
        truncatedAnyTurn = true
      }
    }

    // Priority 2: Preserve the most recent turn (including partial / interrupted turns).
    if (newestIdx !== originalIdx && remainingBytes > 0) {
      if (!trySelectIntact(newestIdx)) {
        const newestBudget = Math.max(256, Math.floor(remainingBytes * 0.65))
        const newestBlock = renderTurnMarkdown(turns[newestIdx]!, {
          maxBytes: Math.min(remainingBytes, newestBudget)
        })
        const cost = utf8ByteLength(newestBlock) + 4
        if (newestBlock.length > 0 && cost <= remainingBytes) {
          selectedIndices.add(newestIdx)
          renderedByIndex.set(newestIdx, newestBlock)
          remainingBytes -= cost
          truncatedAnyTurn = true
        }
      }
    }

    // Priority 3: Walk backward from newest to oldest, adding intact turns until budget fills.
    for (let i = turns.length - 2; i >= 0; i -= 1) {
      if (selectedIndices.has(i)) continue
      if (remainingBytes <= 64) break
      trySelectIntact(i)
    }
  }

  // Optional digest of key outcomes & changed files from omitted turns when room permits.
  const omittedTurns = turns.filter((_, idx) => !selectedIndices.has(idx))
  const omittedTurnIds = omittedTurns.map((t) => t.turnId)
  const includedTurns = turns.filter((_, idx) => selectedIndices.has(idx))
  const includedTurnIds = includedTurns.map((t) => t.turnId)

  let omittedSummarySection = ""
  if (omittedTurns.length > 0 && remainingBytes > 160) {
    const omittedOutcomes: Array<string> = []
    const omittedFiles = new Set<string>()
    for (const ot of omittedTurns) {
      for (const f of ot.changedFiles) omittedFiles.add(f)
      for (const o of ot.outcomes) {
        omittedOutcomes.push(`- [Turn ${ot.ordinal}] ${o}`)
      }
    }
    const digestLines: Array<string> = []
    if (omittedFiles.size > 0) {
      digestLines.push(`Changed files in earlier turns: ${Array.from(omittedFiles).slice(0, 24).join(", ")}`)
    }
    if (omittedOutcomes.length > 0) {
      digestLines.push(...omittedOutcomes.slice(-8))
    }
    if (digestLines.length > 0) {
      const rawDigest = `## Earlier Key Outcomes & Changed Files\n${digestLines.join("\n")}`
      const digestCap = Math.min(remainingBytes - 8, Math.max(256, Math.floor(maxTotalBytes * 0.15)))
      const bounded = truncateToUtf8Bytes(rawDigest, digestCap)
      if (bounded.length > 0 && utf8ByteLength(bounded) + 4 <= remainingBytes) {
        omittedSummarySection = bounded
        remainingBytes -= utf8ByteLength(bounded) + 4
      }
    }
  }

  const retrievalHint = formatRetrievalHint(sessionId, omittedTurnIds, turns.length)
  const chronologicalBlocks = turns
    .map((_, idx) => renderedByIndex.get(idx))
    .filter((b): b is string => b !== undefined && b.length > 0)

  const sections: Array<string> = [headerBlock]
  if (changedFiles.length > 0 && remainingBytes > 64) {
    const filesLine = `## Active Changed Files\n${changedFiles.slice(0, 32).map((f) => `- \`${f}\``).join("\n")}`
    if (utf8ByteLength(filesLine) + 4 <= remainingBytes) {
      sections.push(filesLine)
      remainingBytes -= utf8ByteLength(filesLine) + 4
    }
  }
  if (omittedSummarySection.length > 0) {
    sections.push(omittedSummarySection)
  }
  if (chronologicalBlocks.length > 0) {
    sections.push(`## Conversation History\n\n${chronologicalBlocks.join("\n\n")}`)
  }
  sections.push(`## Earlier History Retrieval\n${retrievalHint}`)

  let markdown = sections.join("\n\n")
  if (maxTotalBytes > 0 && utf8ByteLength(markdown) > maxTotalBytes) {
    markdown = truncateToUtf8Bytes(markdown, maxTotalBytes, { keepTail: true })
    truncatedAnyTurn = true
  } else if (maxTotalBytes === 0) {
    // New prompt alone consumed available window: emit empty history markdown so 0 history tokens
    // are added, while preserving `retrievalHint` metadata for callers.
    markdown = ""
    truncatedAnyTurn = turns.length > 0
  }

  // Build MWW_RECALL-compatible `{ task, reply }` pairs for oa-worker & native drivers.
  const recallPairs: Array<HandoffRecallPair> = []
  const framingParts: Array<string> = [headerBlock]
  if (changedFiles.length > 0) {
    framingParts.push(`Changed files: ${changedFiles.slice(0, 24).join(", ")}`)
  }
  if (omittedSummarySection.length > 0) {
    framingParts.push(omittedSummarySection)
  }
  framingParts.push(retrievalHint)
  const framingTask = framingParts.join("\n\n")
  if (maxTotalBytes > 0) {
    recallPairs.push({
      task: truncateToUtf8Bytes(framingTask, Math.max(512, Math.floor(maxTotalBytes * 0.25))),
      reply:
        "Understood. I have loaded the portable handoff context and will use oa-chats only if earlier omitted turns are needed."
    })
    for (let i = 0; i < turns.length; i += 1) {
      if (!selectedIndices.has(i)) continue
      const t = turns[i]!
      const taskText =
        t.userText.length > 0
          ? t.userText
          : `[Prior turn ${t.ordinal} (${t.turnId})]`
      const replyLines: Array<string> = []
      if (t.assistantText.length > 0) {
        replyLines.push(
          t.status === "interrupted"
            ? `[Interrupted / partial reply]\n${t.assistantText}`
            : t.assistantText
        )
      } else if (t.status === "interrupted") {
        replyLines.push("(Interrupted before reply)")
      }
      if (t.outcomes.length > 0) {
        replyLines.push(`Key outcomes:\n${t.outcomes.map((o) => `- ${o}`).join("\n")}`)
      }
      if (t.changedFiles.length > 0) {
        replyLines.push(`Changed files: ${t.changedFiles.join(", ")}`)
      }
      recallPairs.push({
        task: taskText,
        reply: replyLines.join("\n\n") || "(completed)"
      })
    }
  }

  const wasCompacted = omittedTurnIds.length > 0 || truncatedAnyTurn
  const keyOutcomes = allOutcomes.slice(-20)

  return {
    markdown,
    recallPairs,
    estimatedTokens: estimateTextTokens(markdown),
    tokenBudget: budget.effectiveTokenBudget,
    requestedTokenBudget: budget.requestedTokenBudget,
    effectiveModelContextWindow: budget.effectiveModelContextWindow,
    budgetLoweredForModel: budget.budgetLoweredForModel,
    budgetLoweredForNewPrompt: budget.budgetLoweredForNewPrompt,
    omittedTurnsCount: omittedTurnIds.length,
    omittedTurnIds,
    includedTurnIds,
    includedTurnsCount: includedTurnIds.length,
    totalTurnsCount: turns.length,
    changedFiles,
    keyOutcomes,
    retrievalHint,
    wasCompacted,
    newPromptProtected: true,
    newPromptTokens: budget.newPromptTokens
  }
}

/**
 * Convenience adapter building a portable handoff directly from folded
 * `ChatMessage[]` snapshots (e.g., when raw `turnEvents` are unavailable).
 */
export const buildPortableHandoffFromMessages = (
  messages: ReadonlyArray<HandoffSourceMessage>,
  options: PortableHandoffOptions = {}
): PortableHandoffResult => {
  const synthEvents: Array<HandoffSourceEvent> = []
  let seq = 0
  for (const msg of messages) {
    const turnId = `turn_${msg.turn > 0 ? msg.turn : 1}`
    if (msg.role === "user") {
      seq += 1
      synthEvents.push({
        eventId: seq,
        turn: turnId,
        sequence: seq,
        kind: "user_message",
        text: msg.text
      })
    } else {
      if (msg.tools) {
        for (const tool of msg.tools) {
          seq += 1
          synthEvents.push({
            eventId: seq,
            turn: turnId,
            sequence: seq,
            kind: "tool_result",
            toolName: tool.kind === "view" ? "Read" : "Bash",
            toolArgs: tool.kind === "view" ? tool.path : tool.command,
            text: tool.output,
            failed: tool.kind === "view" ? !tool.found : tool.timedOut || (tool.exit !== null && tool.exit !== 0),
            stopReason: tool.timedOut ? "timeout" : tool.exit !== null ? String(tool.exit) : ""
          })
        }
      }
      if (msg.text.length > 0) {
        seq += 1
        synthEvents.push({
          eventId: seq,
          turn: turnId,
          sequence: seq,
          kind: "text_delta",
          text: msg.text,
          model: msg.model
        })
      }
      if (!msg.streaming) {
        seq += 1
        const ending = (msg.ending ?? "finished").toLowerCase()
        const kind =
          ending === "cancelled" || ending === "stopped" || ending === "interrupted"
            ? "cancelled"
            : ending === "failed" || ending === "bad_replies"
              ? "failed"
              : "completed"
        synthEvents.push({
          eventId: seq,
          turn: turnId,
          sequence: seq,
          kind,
          text: msg.text,
          stopReason: msg.ending ?? "finished",
          model: msg.model
        })
      }
    }
  }
  return buildPortableHandoff(synthEvents, options)
}

/**
 * Composes a handoff context block with the user's new prompt while
 * guaranteeing the user's new prompt is NEVER truncated or altered.
 */
export const composePromptWithHandoff = (
  handoff: Pick<PortableHandoffResult, "markdown">,
  newPrompt: string
): string => {
  const ctx = handoff.markdown.trim()
  if (ctx.length === 0) return newPrompt
  return `${ctx}\n\n---\n\n${newPrompt}`
}

// ---- Remote PR / Branch Extraction for Cross-Runtime Handoff (#47 / ACP-6) ----

export interface RemotePrHandoffTarget {
  readonly prUrl: string | null
  readonly branch: string | null
  readonly provider?: "github" | "gitlab" | undefined
  readonly owner?: string | undefined
  readonly repo?: string | undefined
  readonly repoSlug?: string | undefined
  readonly prNumber?: number | undefined
}

const GITHUB_PR_LINK_RE =
  /https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)(?:\/[A-Za-z0-9_./#?-]*)?/i
const GITLAB_MR_LINK_RE =
  /https:\/\/gitlab\.com\/([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*)\/([A-Za-z0-9_.-]+)\/-\/merge_requests\/(\d+)(?:\/[A-Za-z0-9_./#?-]*)?/i
const SAFE_BRANCH_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/

const normalizeCandidateBranch = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null
  const cleaned = raw.trim().replace(/^refs\/heads\//i, "").replace(/^origin\//i, "")
  if (cleaned.length === 0 || cleaned.includes("..") || !SAFE_BRANCH_TOKEN_RE.test(cleaned)) {
    return null
  }
  return cleaned
}

const extractBranchFromJsonObject = (
  value: unknown,
  depth = 0
): string | null => {
  if (depth > 6 || value === null || value === undefined) return null
  if (Array.isArray(value)) {
    for (let i = value.length - 1; i >= 0; i -= 1) {
      const found = extractBranchFromJsonObject(value[i], depth + 1)
      if (found) return found
    }
    return null
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>
    for (const key of [
      "pr_branch",
      "prBranch",
      "headBranch",
      "head_branch",
      "headRefName",
      "head_ref",
      "source_branch",
      "sourceBranch",
      "branchName",
      "branch"
    ]) {
      const candidate = normalizeCandidateBranch(rec[key])
      if (candidate) return candidate
    }
    if (rec["head"] && typeof rec["head"] === "object" && !Array.isArray(rec["head"])) {
      const headRec = rec["head"] as Record<string, unknown>
      const ref = normalizeCandidateBranch(headRec["ref"] ?? headRec["branch"])
      if (ref) return ref
    }
    for (const v of Object.values(rec)) {
      const nested = extractBranchFromJsonObject(v, depth + 1)
      if (nested) return nested
    }
  }
  return null
}

const extractPrFromString = (
  text: string
): {
  readonly prUrl: string
  readonly provider: "github" | "gitlab"
  readonly owner: string
  readonly repo: string
  readonly repoSlug: string
  readonly prNumber: number
} | null => {
  const gh = GITHUB_PR_LINK_RE.exec(text)
  if (gh && gh[1] && gh[2] && gh[3]) {
    const prNumber = Number.parseInt(gh[3], 10)
    if (Number.isSafeInteger(prNumber) && prNumber > 0) {
      return {
        prUrl: `https://github.com/${gh[1]}/${gh[2]}/pull/${prNumber}`,
        provider: "github",
        owner: gh[1],
        repo: gh[2],
        repoSlug: `${gh[1]}/${gh[2]}`,
        prNumber
      }
    }
  }
  const gl = GITLAB_MR_LINK_RE.exec(text)
  if (gl && gl[1] && gl[2] && gl[3]) {
    const prNumber = Number.parseInt(gl[3], 10)
    if (Number.isSafeInteger(prNumber) && prNumber > 0) {
      return {
        prUrl: `https://gitlab.com/${gl[1]}/${gl[2]}/-/merge_requests/${prNumber}`,
        provider: "gitlab",
        owner: gl[1],
        repo: gl[2],
        repoSlug: `${gl[1]}/${gl[2]}`,
        prNumber
      }
    }
  }
  return null
}

const extractBranchFromText = (text: string): string | null => {
  const patterns: ReadonlyArray<RegExp> = [
    /\b(?:pr_branch|headBranch|head_branch|headRefName|source_branch)\s*[:=]\s*["'`]?([A-Za-z0-9][A-Za-z0-9._/-]{1,160})["'`]?/i,
    /\b(?:head\s+branch|pr\s+branch|on\s+branch|pushed\s+branch|branch)\s*[:=]?\s*`([A-Za-z0-9][A-Za-z0-9._/-]{1,160})`/i,
    /\b(?:head\s+branch|pr\s+branch|on\s+branch|pushed\s+branch)\s+([A-Za-z0-9][A-Za-z0-9._/-]{2,160})\b/i
  ]
  for (const re of patterns) {
    const m = re.exec(text)
    if (m && m[1]) {
      const normalized = normalizeCandidateBranch(m[1])
      if (normalized) return normalized
    }
  }
  return null
}

/**
 * Extracts the latest remote Pull Request URL and/or head branch from canonical
 * thread events (e.g. Devin Cloud `github_pull_request` tool artifacts, PR links
 * in assistant text, or `pr_branch` / `headBranch` metadata).
 */
export const extractRemotePrHandoffTarget = (
  events: ReadonlyArray<HandoffSourceEvent>
): RemotePrHandoffTarget | null => {
  let prMeta: ReturnType<typeof extractPrFromString> = null
  let branch: string | null = null

  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i]!
    const toolArgs = (ev.toolArgs ?? "").trim()
    const text = (ev.text ?? "").trim()

    if (toolArgs.startsWith("{") || toolArgs.startsWith("[")) {
      const decoded = decodeJsonUnknownOption(toolArgs)
      if (Option.isSome(decoded)) {
        const parsed = decoded.value
        if (!branch) {
          branch = extractBranchFromJsonObject(parsed)
        }
        if (!prMeta) {
          prMeta = extractPrFromString(toolArgs)
        }
      }
    }

    if (!prMeta && toolArgs.length > 0) {
      prMeta = extractPrFromString(toolArgs)
    }
    if (!prMeta && text.length > 0) {
      prMeta = extractPrFromString(text)
    }
    if (!branch && toolArgs.length > 0) {
      branch = extractBranchFromText(toolArgs)
    }
    if (!branch && text.length > 0) {
      branch = extractBranchFromText(text)
    }

    if (prMeta && branch) break
  }

  if (!prMeta && !branch) return null

  return {
    prUrl: prMeta?.prUrl ?? null,
    branch,
    ...(prMeta
      ? {
          provider: prMeta.provider,
          owner: prMeta.owner,
          repo: prMeta.repo,
          repoSlug: prMeta.repoSlug,
          prNumber: prMeta.prNumber
        }
      : {})
  }
}

// ---- Canonical Handoff Turn Event Codec (`turnEvents` persistence) ----

export interface ContextHandoffRecord {
  readonly kind: "provider_handoff" | "target_handoff" | "runtime_handoff"
  readonly fromProviderAccountId?: string | undefined
  readonly toProviderAccountId?: string | undefined
  readonly fromRuntimeId?: string | undefined
  readonly toRuntimeId?: string | undefined
  readonly fromRuntimeLabel?: string | undefined
  readonly toRuntimeLabel?: string | undefined
  readonly fromRuntimeKind?: string | undefined
  readonly toRuntimeKind?: string | undefined
  readonly fromModel?: string | undefined
  readonly toModel?: string | undefined
  readonly fromHarness?: string | undefined
  readonly toHarness?: string | undefined
  readonly fromEffort?: string | undefined
  readonly toEffort?: string | undefined
  readonly fromTarget?: "cloud" | "desktop" | undefined
  readonly toTarget?: "cloud" | "desktop" | undefined
  readonly fromDesktopHostId?: string | null | undefined
  readonly toDesktopHostId?: string | null | undefined
  readonly desktopHostLabel?: string | null | undefined
  readonly branchName?: string | undefined
  readonly headSha?: string | undefined
  readonly remotePrUrl?: string | undefined
  readonly remotePrBranch?: string | undefined
  readonly remotePrCheckedOut?: boolean | undefined
  readonly dirtyPatchApplied?: boolean | undefined
  readonly patchBytes?: number | undefined
  readonly patchStorageId?: string | undefined
  readonly untrackedFilesCount?: number | undefined
  readonly estimatedTokens: number
  readonly tokenBudget: number
  readonly omittedTurnsCount: number
  readonly includedTurnIds: ReadonlyArray<string>
  readonly wasCompacted: boolean
  readonly retrievalHint: string
  readonly createdAtMs: number
}

export const encodeHandoffCloudEvent = (
  record: ContextHandoffRecord
): {
  readonly kind: "unknown"
  readonly toolName: typeof CONTEXT_HANDOFF_TOOL_NAME
  readonly toolArgs: string
  readonly stopReason:
    | typeof PROVIDER_HANDOFF_STOP_REASON
    | typeof TARGET_HANDOFF_STOP_REASON
    | typeof RUNTIME_HANDOFF_STOP_REASON
  readonly text: string
  readonly createdAtMs: number
} => {
  const summary =
    record.kind === "runtime_handoff"
      ? `Switched runtime: ${record.fromRuntimeLabel || record.fromRuntimeId || "previous"} → ${record.toRuntimeLabel || record.toRuntimeId || "next"} (${record.estimatedTokens} tokens handed off${record.remotePrBranch ? `, PR branch ${record.remotePrBranch}` : ""}${record.omittedTurnsCount > 0 ? `, ${record.omittedTurnsCount} earlier turns omitted` : ""})`
      : record.kind === "provider_handoff"
        ? `Switched provider/model: ${record.fromModel || "previous"} → ${record.toModel || "next"} (${record.estimatedTokens} tokens handed off${record.omittedTurnsCount > 0 ? `, ${record.omittedTurnsCount} earlier turns omitted` : ""})`
        : `Handed off workspace: ${record.fromTarget ?? "cloud"} → ${record.toTarget ?? "cloud"}${record.branchName ? ` on ${record.branchName}` : ""}${record.dirtyPatchApplied ? " (dirty diff applied)" : ""}`
  return {
    kind: "unknown",
    toolName: CONTEXT_HANDOFF_TOOL_NAME,
    toolArgs: JSON.stringify(record),
    stopReason:
      record.kind === "runtime_handoff"
        ? RUNTIME_HANDOFF_STOP_REASON
        : record.kind === "provider_handoff"
          ? PROVIDER_HANDOFF_STOP_REASON
          : TARGET_HANDOFF_STOP_REASON,
    text: summary,
    createdAtMs: record.createdAtMs
  }
}

export const decodeHandoffCloudEvent = (ev: {
  readonly kind: string
  readonly toolName?: string | undefined
  readonly toolArgs?: string | undefined
  readonly stopReason?: string | undefined
}): ContextHandoffRecord | null => {
  if (ev.kind !== "unknown") return null
  if (
    ev.toolName !== CONTEXT_HANDOFF_TOOL_NAME &&
    ev.stopReason !== PROVIDER_HANDOFF_STOP_REASON &&
    ev.stopReason !== TARGET_HANDOFF_STOP_REASON &&
    ev.stopReason !== RUNTIME_HANDOFF_STOP_REASON
  ) {
    return null
  }
  const raw = (ev.toolArgs ?? "").trim()
  if (!raw) return null
  const decoded = decodeJsonRecordOption(raw)
  if (Option.isNone(decoded)) return null
  const parsed = decoded.value
  const kind = parsed["kind"]
    if (
      kind !== "provider_handoff" &&
      kind !== "target_handoff" &&
      kind !== "runtime_handoff"
    ) {
      return null
    }
    const estimatedTokens =
      typeof parsed["estimatedTokens"] === "number" && Number.isFinite(parsed["estimatedTokens"])
        ? parsed["estimatedTokens"]
        : 0
    const tokenBudget =
      typeof parsed["tokenBudget"] === "number" && Number.isFinite(parsed["tokenBudget"])
        ? parsed["tokenBudget"]
        : DEFAULT_HANDOFF_TOKEN_CAP
    const omittedTurnsCount =
      typeof parsed["omittedTurnsCount"] === "number" &&
      Number.isFinite(parsed["omittedTurnsCount"])
        ? parsed["omittedTurnsCount"]
        : 0
    const includedTurnIds = Array.isArray(parsed["includedTurnIds"])
      ? parsed["includedTurnIds"].filter((x): x is string => typeof x === "string")
      : []
    const wasCompacted = parsed["wasCompacted"] === true
    const retrievalHint = typeof parsed["retrievalHint"] === "string" ? parsed["retrievalHint"] : ""
    const createdAtMs =
      typeof parsed["createdAtMs"] === "number" && Number.isFinite(parsed["createdAtMs"])
        ? parsed["createdAtMs"]
        : Date.now()
    const strOpt = (k: string): string | undefined =>
      typeof parsed[k] === "string" && parsed[k].trim().length > 0 ? parsed[k].trim() : undefined
    const targetOpt = (k: string): "cloud" | "desktop" | undefined =>
      parsed[k] === "cloud" || parsed[k] === "desktop" ? parsed[k] : undefined

    return {
      kind,
      ...(strOpt("fromProviderAccountId") ? { fromProviderAccountId: strOpt("fromProviderAccountId") } : {}),
      ...(strOpt("toProviderAccountId") ? { toProviderAccountId: strOpt("toProviderAccountId") } : {}),
      ...(strOpt("fromRuntimeId") ? { fromRuntimeId: strOpt("fromRuntimeId") } : {}),
      ...(strOpt("toRuntimeId") ? { toRuntimeId: strOpt("toRuntimeId") } : {}),
      ...(strOpt("fromRuntimeLabel") ? { fromRuntimeLabel: strOpt("fromRuntimeLabel") } : {}),
      ...(strOpt("toRuntimeLabel") ? { toRuntimeLabel: strOpt("toRuntimeLabel") } : {}),
      ...(strOpt("fromRuntimeKind") ? { fromRuntimeKind: strOpt("fromRuntimeKind") } : {}),
      ...(strOpt("toRuntimeKind") ? { toRuntimeKind: strOpt("toRuntimeKind") } : {}),
      ...(strOpt("fromModel") ? { fromModel: strOpt("fromModel") } : {}),
      ...(strOpt("toModel") ? { toModel: strOpt("toModel") } : {}),
      ...(strOpt("fromHarness") ? { fromHarness: strOpt("fromHarness") } : {}),
      ...(strOpt("toHarness") ? { toHarness: strOpt("toHarness") } : {}),
      ...(strOpt("fromEffort") ? { fromEffort: strOpt("fromEffort") } : {}),
      ...(strOpt("toEffort") ? { toEffort: strOpt("toEffort") } : {}),
      ...(targetOpt("fromTarget") ? { fromTarget: targetOpt("fromTarget") } : {}),
      ...(targetOpt("toTarget") ? { toTarget: targetOpt("toTarget") } : {}),
      ...(typeof parsed["fromDesktopHostId"] === "string" || parsed["fromDesktopHostId"] === null
        ? { fromDesktopHostId: parsed["fromDesktopHostId"] as string | null }
        : {}),
      ...(typeof parsed["toDesktopHostId"] === "string" || parsed["toDesktopHostId"] === null
        ? { toDesktopHostId: parsed["toDesktopHostId"] as string | null }
        : {}),
      ...(typeof parsed["desktopHostLabel"] === "string" || parsed["desktopHostLabel"] === null
        ? { desktopHostLabel: parsed["desktopHostLabel"] as string | null }
        : {}),
      ...(strOpt("branchName") ? { branchName: strOpt("branchName") } : {}),
      ...(strOpt("headSha") ? { headSha: strOpt("headSha") } : {}),
      ...(strOpt("remotePrUrl") ? { remotePrUrl: strOpt("remotePrUrl") } : {}),
      ...(strOpt("remotePrBranch") ? { remotePrBranch: strOpt("remotePrBranch") } : {}),
      ...(typeof parsed["remotePrCheckedOut"] === "boolean"
        ? { remotePrCheckedOut: parsed["remotePrCheckedOut"] }
        : {}),
      ...(typeof parsed["dirtyPatchApplied"] === "boolean"
        ? { dirtyPatchApplied: parsed["dirtyPatchApplied"] }
        : {}),
      ...(typeof parsed["patchBytes"] === "number" && Number.isFinite(parsed["patchBytes"])
        ? { patchBytes: parsed["patchBytes"] }
        : {}),
      ...(strOpt("patchStorageId") ? { patchStorageId: strOpt("patchStorageId") } : {}),
      ...(typeof parsed["untrackedFilesCount"] === "number" &&
      Number.isFinite(parsed["untrackedFilesCount"])
        ? { untrackedFilesCount: parsed["untrackedFilesCount"] }
        : {}),
      estimatedTokens,
      tokenBudget,
      omittedTurnsCount,
      includedTurnIds,
      wasCompacted,
      retrievalHint,
      createdAtMs
    }
}
