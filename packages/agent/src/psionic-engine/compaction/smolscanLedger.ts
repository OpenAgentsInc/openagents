import crypto from "node:crypto"
import { isCompactionImmuneMessage, repairToolPairInvariants } from "./boundaries.ts"
import { safeParseJsonObject } from "./sharedHelpers.ts"
import {
  SMOLSCAN_LEDGER_CLOSE_TAG,
  SMOLSCAN_LEDGER_OPEN_TAG,
  estimateHistoryChars,
  estimateHistoryTokens,
  type CompactionEndpointLike,
  type CompactionMessageLike,
  type CompactionRuntimeBindings,
  type DecisionCompactionResult
} from "./types.ts"
export { SMOLSCAN_LEDGER_CLOSE_TAG, SMOLSCAN_LEDGER_OPEN_TAG }
export const CROCKFORD_BASE32 = "0123456789abcdefghjkmnpqrstvwxyz"
export const SMOLSCAN_KEY_LENGTH = 6
export const OPEN_CELL_CHARS = 10_000
export const MAX_TOOLS_PER_SUBCELL = 20
export const MAX_NOTE_CHARS = 1_600
export const MAX_LEDGER_TOUCHED_FILES = 80
export const MAX_LEDGER_COMMANDS = 48
export const MAX_LEDGER_ISSUES = 64
export const MAX_LEDGER_ERRORS = 24
export const MAX_LEDGER_SPILL_PATHS = 12
export const SMOLSCAN_TIMEOUT_MS = 15_000
export const SMOLSCAN_MAX_OUTPUT_TOKENS = 1_500
export const SMOLSCAN_MAX_DEFAULT_TARGET_TOKENS = 36_000
export const SMOLSCAN_AUTO_MIN_TOKENS = 24_000
export const SMOLSCAN_AUTO_MIN_TURNS = 3
export type CompactionDriverMode = "auto" | "shake" | "smolscan"
export type SmolscanCellKind = "turn" | "dialogue" | "tools"
export interface SmolscanCell<TMessage extends CompactionMessageLike = CompactionMessageLike> {
  readonly key: string
  readonly index: number
  readonly turnIndex: number
  readonly kind: SmolscanCellKind
  readonly messages: ReadonlyArray<TMessage>
  readonly chars: number
  readonly tokens: number
  readonly toolRecordCount: number
  readonly immune: boolean
  readonly anchorDigest: string
}
export interface SmolscanPartitionResult<
  TMessage extends CompactionMessageLike = CompactionMessageLike
> {
  readonly cells: ReadonlyArray<SmolscanCell<TMessage>>
  readonly historicalMessages: ReadonlyArray<TMessage>
  readonly activeTurnMessages: ReadonlyArray<TMessage>
  readonly userTurnCount: number
}
export type TouchedFileAction = "read" | "edit" | "write"
export interface LedgerTouchedFile {
  readonly path: string
  readonly actions: ReadonlyArray<TouchedFileAction>
}
export interface LedgerCommandOutcome {
  readonly command: string
  readonly ok: boolean
  readonly exitCode: number
  readonly duration?: string | undefined
  readonly summary?: string | undefined
}
export interface LedgerUnresolvedError {
  readonly toolName: string
  readonly target: string
  readonly preview: string
}
export interface DeterministicSessionLedger {
  readonly touchedFiles: ReadonlyArray<LedgerTouchedFile>
  readonly totalTouchedFilesCount: number
  readonly commands: ReadonlyArray<LedgerCommandOutcome>
  readonly issueNumbers: ReadonlyArray<string>
  readonly unresolvedErrors: ReadonlyArray<LedgerUnresolvedError>
  readonly transcriptPath?: string | undefined
  readonly spillDir?: string | undefined
  readonly spillFiles: ReadonlyArray<string>
}
export type SmolscanKeepMark =
  | { readonly key: string; readonly action: "keep_verbatim" }
  | { readonly key: string; readonly action: "keep_note"; readonly note: string }
export interface SmolscanMarkCallerInput<
  TMessage extends CompactionMessageLike = CompactionMessageLike
> {
  readonly systemPrompt: string
  readonly userPrompt: string
  readonly cells: ReadonlyArray<SmolscanCell<TMessage>>
  readonly targetTokens: number
  readonly focus?: string | undefined
  readonly signal?: AbortSignal | undefined
}
export type SmolscanMarkCaller<TMessage extends CompactionMessageLike = CompactionMessageLike> = (
  input: SmolscanMarkCallerInput<TMessage>
) => Promise<string> | string
export interface SmolscanAssemblyResult<
  TMessage extends CompactionMessageLike = CompactionMessageLike
> {
  readonly compactedMessages: Array<TMessage>
  readonly ledgerMessage: TMessage
  readonly beforeMessages: number
  readonly afterMessages: number
  readonly beforeTokens: number
  readonly afterTokens: number
  readonly cellsTotal: number
  readonly cellsKeptVerbatim: number
  readonly cellsNoted: number
  readonly cellsDropped: number
}
export interface SmolscanCompactionOptions<
  TMessage extends CompactionMessageLike = CompactionMessageLike
> {
  readonly focus?: string | undefined
  readonly targetTokens?: number | undefined
  readonly contextWindowTokens?: number | undefined
  readonly cwd?: string | undefined
  readonly transcriptPath?: string | undefined
  readonly spillDir?: string | undefined
  readonly mode?: string | undefined
  readonly cloudAuth?: unknown
  readonly localEndpoint?: CompactionEndpointLike | undefined
  readonly forceLocalAuxiliaryCall?: boolean | undefined
  readonly model?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly seed?: number | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly signal?: AbortSignal | undefined
  readonly markCaller?: SmolscanMarkCaller<TMessage> | undefined
  readonly bindings?: CompactionRuntimeBindings | undefined
}
export interface SmolscanCompactionResult<
  TMessage extends CompactionMessageLike = CompactionMessageLike
> extends DecisionCompactionResult<TMessage> {
  readonly driverUsed: "smolscan" | "shake_fallback"
  readonly ledger: DeterministicSessionLedger
  readonly cellsTotal: number
  readonly cellsKeptVerbatim: number
  readonly cellsNoted: number
  readonly cellsDropped: number
}
const CROCKFORD_SET = new Set(CROCKFORD_BASE32.split(""))
const VERIFICATION_OR_GIT_CMD_RE =
  /\b(?:pnpm|npm|yarn|npx|vitest|bun|tsc|tsgo|tsrs|coax|git|gh|pytest|cargo|make)\b/
const ISSUE_NUMBER_RE = /(?:^|[\s([{:;,"'`])#(\d{1,7})\b/g
const ISSUE_URL_RE = /(?:issues|pull)\/(\d{1,7})\b/g
const PERSISTED_PATH_RE = /Full output saved to:\s*([^\s<\n]+)/g
export function parseCompactCommandArgs(rawArgs?: string): {
  readonly driver: CompactionDriverMode
  readonly focus?: string | undefined
} {
  const trimmed = (rawArgs ?? "").trim()
  if (trimmed.length === 0) return { driver: "auto" }
  const match = /^(shake|smolscan)(?:\s+([\s\S]*))?$/i.exec(trimmed)
  if (match) {
    const driver = match[1]!.toLowerCase() as "shake" | "smolscan"
    const rest = (match[2] ?? "").trim()
    return { driver, ...(rest.length > 0 ? { focus: rest } : {}) }
  }
  return { driver: "auto", focus: trimmed }
}
function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
export function normalizeCrockfordKey(raw: string): string | undefined {
  const normalized = raw.trim().toLowerCase().replace(/[il]/g, "1").replace(/o/g, "0")
  if (normalized.length !== SMOLSCAN_KEY_LENGTH) return undefined
  for (let i = 0; i < normalized.length; i++) {
    if (!CROCKFORD_SET.has(normalized[i]!)) return undefined
  }
  return normalized
}
export function generateCrockfordKeys(count: number, seed?: number): ReadonlyArray<string> {
  const used = new Set<string>()
  const out: Array<string> = []
  const rng = seed !== undefined ? mulberry32(seed) : undefined
  while (out.length < count) {
    let key = ""
    if (rng) {
      for (let i = 0; i < SMOLSCAN_KEY_LENGTH; i++) {
        key +=
          CROCKFORD_BASE32[Math.floor(rng() * CROCKFORD_BASE32.length) % CROCKFORD_BASE32.length]!
      }
    } else {
      const bytes = crypto.randomBytes(SMOLSCAN_KEY_LENGTH)
      for (let i = 0; i < SMOLSCAN_KEY_LENGTH; i++) key += CROCKFORD_BASE32[bytes[i]! & 31]!
    }
    if (!used.has(key)) {
      used.add(key)
      out.push(key)
    }
  }
  return out
}
function isRealUserTurnMessage(msg: CompactionMessageLike): boolean {
  if (msg.role !== "user") return false
  const trimmed = msg.content.trimStart()
  return !(
    isCompactionImmuneMessage(msg) ||
    trimmed.startsWith("<compacted_context>") ||
    trimmed.startsWith(SMOLSCAN_LEDGER_OPEN_TAG) ||
    trimmed.startsWith("<smolscan_kept_notes>") ||
    trimmed.startsWith("<deterministic_action_ledger>") ||
    trimmed.startsWith("<post_compaction_restoration>") ||
    trimmed.startsWith("[Conversation history compacted") ||
    trimmed.startsWith("[Smolscan folded") ||
    trimmed.startsWith("[Folded ")
  )
}
function groupIntoAtomicUnits<TMessage extends CompactionMessageLike>(
  messages: ReadonlyArray<TMessage>
): ReadonlyArray<{
  readonly kind: "dialogue" | "tool_round"
  readonly messages: ReadonlyArray<TMessage>
  readonly chars: number
  readonly toolRecordCount: number
}> {
  const units: Array<{
    readonly kind: "dialogue" | "tool_round"
    readonly messages: ReadonlyArray<TMessage>
    readonly chars: number
    readonly toolRecordCount: number
  }> = []
  let idx = 0
  while (idx < messages.length) {
    const msg = messages[idx]!
    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      const group: Array<TMessage> = [msg]
      let nextIdx = idx + 1
      while (nextIdx < messages.length && messages[nextIdx]!.role === "tool") {
        group.push(messages[nextIdx]!)
        nextIdx += 1
      }
      units.push({
        kind: "tool_round",
        messages: group,
        chars: estimateHistoryChars(group),
        toolRecordCount: msg.toolCalls.length
      })
      idx = nextIdx
      continue
    }
    units.push({
      kind: "dialogue",
      messages: [msg],
      chars: estimateHistoryChars([msg]),
      toolRecordCount: 0
    })
    idx += 1
  }
  return units
}
function classifyFileToolAction(toolName: string): TouchedFileAction | undefined {
  const lower = toolName.toLowerCase()
  if (lower === "read" || lower === "read_file" || lower === "read_image") return "read"
  if (
    lower === "edit" ||
    lower === "edit_file" ||
    lower === "multi_edit" ||
    lower === "notebook_edit"
  ) {
    return "edit"
  }
  if (lower === "write" || lower === "write_file") return "write"
  return undefined
}
function extractFilePathFromArgs(args: Record<string, unknown>): string | undefined {
  const candidate = args.file_path ?? args.filePath ?? args.path ?? args.notebook_path
  if (typeof candidate !== "string" || candidate.trim().length === 0) return undefined
  const trimmed = candidate.trim().replace(/\\/g, "/")
  return trimmed.startsWith("./") && trimmed.length > 2 ? trimmed.slice(2) : trimmed
}
function extractBashCommandFromArgs(args: Record<string, unknown>): string | undefined {
  const candidate = args.command ?? args.cmd
  return typeof candidate === "string" && candidate.trim().length > 0
    ? candidate.trim().replace(/\s+/g, " ")
    : undefined
}
function parseCommandOutcomeFromOutput(output: string): {
  readonly ok: boolean
  readonly exitCode: number
  readonly duration?: string | undefined
  readonly summary?: string | undefined
} {
  const exitMatch =
    /(?:exit(?:ed with)?\s+code|exit\s+status|status|exit)[=:\s]+(-?\d+)/i.exec(output) ??
    /\[exit:?\s*(-?\d+)\]/i.exec(output)
  let exitCode = exitMatch ? Number.parseInt(exitMatch[1]!, 10) : 0
  if (!Number.isFinite(exitCode)) exitCode = 0
  const explicitFailure =
    exitCode !== 0 ||
    /\bok=false\b/i.test(output) ||
    /(?:^|\n)\s*(?:FAIL|FAILED)\s+\S+/m.test(output) ||
    /\berror TS\d{4}:/.test(output) ||
    /\bERR_PNPM_[A-Z_]+/.test(output) ||
    /^Error:\s+/m.test(output) ||
    /\bCommand failed\b/i.test(output) ||
    /\btimed out\b/i.test(output)
  if (explicitFailure && exitCode === 0) exitCode = 1
  const ok = !explicitFailure && exitCode === 0
  const durationMatch =
    /\bDuration\s+(\d+(?:\.\d+)?\s*(?:ms|s))\b/i.exec(output) ??
    /\[duration:\s*(\d+(?:\.\d+)?\s*(?:ms|s))\]/i.exec(output) ??
    /\bin\s+(\d+(?:\.\d+)?\s*(?:ms|s))\b/i.exec(output) ??
    /\((\d+(?:\.\d+)?\s*(?:ms|s))\)/.exec(output) ??
    /\b(\d+(?:\.\d+)?(?:ms|s))\b/.exec(output)
  const duration = durationMatch ? durationMatch[1]!.replace(/\s+/g, "") : undefined
  const lines = output
    .split("\n")
    .map((l) => l.trim())
    .filter(
      (l) =>
        l.length > 0 && !l.startsWith("<persisted-output>") && !l.startsWith("</persisted-output>")
    )
  const keyLine = ok
    ? (lines.find((l) => /\b(?:passed|ok=true|Tests\s+\d+|built in|clean)\b/i.test(l)) ?? lines[0])
    : (lines.find((l) =>
        /\b(?:FAIL|error TS\d+|Error:|AssertionError|ok=false|timed out)\b/i.test(l)
      ) ?? lines[0])
  return {
    ok,
    exitCode,
    ...(duration !== undefined ? { duration } : {}),
    ...(keyLine !== undefined ? { summary: keyLine.slice(0, 140) } : {})
  }
}
function isGenericToolError(toolName: string, content: string): boolean {
  const lowerName = toolName.toLowerCase()
  if (lowerName === "bash" || lowerName === "shell" || lowerName === "exec_command") {
    return !parseCommandOutcomeFromOutput(content).ok
  }
  const trimmed = content.trimStart()
  return (
    trimmed.startsWith("Error:") ||
    trimmed.startsWith("Tool error:") ||
    trimmed.startsWith("ENOENT:") ||
    trimmed.startsWith("EACCES:") ||
    /\bStale Hashline anchor\b/i.test(trimmed) ||
    /\boldString not found\b/i.test(trimmed) ||
    /\bFailed to (?:read|write|edit|parse)\b/i.test(trimmed)
  )
}
function extractIssueRefsFromText(text: string, into: Set<string>): void {
  ISSUE_NUMBER_RE.lastIndex = 0
  let match = ISSUE_NUMBER_RE.exec(text)
  while (match !== null) {
    into.add(`#${match[1]!}`)
    match = ISSUE_NUMBER_RE.exec(text)
  }
  ISSUE_URL_RE.lastIndex = 0
  let urlMatch = ISSUE_URL_RE.exec(text)
  while (urlMatch !== null) {
    into.add(`#${urlMatch[1]!}`)
    urlMatch = ISSUE_URL_RE.exec(text)
  }
}
export function buildCellAnchorDigest(messages: ReadonlyArray<CompactionMessageLike>): string {
  if (estimateHistoryChars(messages) <= 720) {
    return messages
      .map((m) => {
        const label = m.role === "tool" ? `tool:${m.toolName ?? "result"}` : m.role
        const callPart =
          m.toolCalls && m.toolCalls.length > 0
            ? ` calls=[${m.toolCalls.map((tc) => tc.name).join(",")}]`
            : ""
        return `${label}${callPart}: ${m.content.replace(/\s+/g, " ").trim().slice(0, 260)}`
      })
      .join(" | ")
      .slice(0, 760)
  }
  const dialogueSnippets: Array<string> = []
  const toolSummaries: Array<string> = []
  const errorSnippets: Array<string> = []
  const issues = new Set<string>()
  const toolResultById = new Map<string, CompactionMessageLike>()
  for (const m of messages) {
    extractIssueRefsFromText(m.content, issues)
    if (m.role === "tool" && m.toolCallId) toolResultById.set(m.toolCallId, m)
  }
  for (const m of messages) {
    if (
      (m.role === "user" || m.role === "assistant") &&
      m.content.trim().length > 0 &&
      dialogueSnippets.length < 3
    ) {
      dialogueSnippets.push(`${m.role}: ${m.content.replace(/\s+/g, " ").trim().slice(0, 140)}`)
    }
    if (m.role === "assistant" && m.toolCalls) {
      for (const tc of m.toolCalls) {
        const args = safeParseJsonObject(tc.arguments)
        const filePath = extractFilePathFromArgs(args)
        const bashCmd = extractBashCommandFromArgs(args)
        const resultMsg = toolResultById.get(tc.id)
        const err = resultMsg ? isGenericToolError(tc.name, resultMsg.content) : false
        const target = filePath ?? (bashCmd ? bashCmd.slice(0, 60) : "")
        if (toolSummaries.length < 10) {
          toolSummaries.push(`${tc.name}${target ? `(${target})` : ""}${err ? "[ERR]" : ""}`)
        }
        if (err && resultMsg && errorSnippets.length < 3) {
          const firstLine =
            resultMsg.content
              .split("\n")
              .map((l) => l.trim())
              .find((l) => l.length > 0) ?? "error"
          errorSnippets.push(`${tc.name}: ${firstLine.slice(0, 110)}`)
        }
      }
    }
  }
  const parts: Array<string> = []
  if (dialogueSnippets.length > 0) parts.push(dialogueSnippets.join(" ; "))
  if (toolSummaries.length > 0) parts.push(`tools=[${toolSummaries.join(", ")}]`)
  if (issues.size > 0) parts.push(`refs=[${[...issues].slice(0, 8).join(", ")}]`)
  if (errorSnippets.length > 0) parts.push(`errors=[${errorSnippets.join(" | ")}]`)
  return parts.join(" | ").slice(0, 760)
}
export function partitionHistoryIntoSmolscanCells<
  TMessage extends CompactionMessageLike = CompactionMessageLike
>(
  history: ReadonlyArray<TMessage>,
  options: { readonly seed?: number | undefined } = {}
): SmolscanPartitionResult<TMessage> {
  const repaired = repairToolPairInvariants(history)
  if (repaired.length === 0) {
    return { cells: [], historicalMessages: [], activeTurnMessages: [], userTurnCount: 0 }
  }
  const realUserIndices: Array<number> = []
  for (let i = 0; i < repaired.length; i++) {
    if (isRealUserTurnMessage(repaired[i]!)) realUserIndices.push(i)
  }
  let activeTurnStartIdx: number
  if (realUserIndices.length >= 2) {
    activeTurnStartIdx = realUserIndices[realUserIndices.length - 1]!
  } else if (repaired.length <= 2) {
    activeTurnStartIdx = 0
  } else {
    const units = groupIntoAtomicUnits(repaired)
    activeTurnStartIdx =
      units.length <= 2
        ? 0
        : Math.max(1, repaired.length - units[units.length - 1]!.messages.length)
  }
  const historicalMessages = repaired.slice(0, activeTurnStartIdx)
  const activeTurnMessages = repaired.slice(activeTurnStartIdx)
  if (historicalMessages.length === 0) {
    return {
      cells: [],
      historicalMessages: [],
      activeTurnMessages,
      userTurnCount: realUserIndices.length
    }
  }
  const turnSpans: Array<{ readonly turnIndex: number; readonly messages: Array<TMessage> }> = []
  let currentTurnIndex = 0
  let currentSpan: Array<TMessage> = []
  for (const msg of historicalMessages) {
    if (isRealUserTurnMessage(msg)) {
      if (currentSpan.length > 0) {
        turnSpans.push({ turnIndex: Math.max(1, currentTurnIndex), messages: currentSpan })
      }
      currentTurnIndex += 1
      currentSpan = [msg]
    } else {
      currentSpan.push(msg)
    }
  }
  if (currentSpan.length > 0) {
    turnSpans.push({ turnIndex: Math.max(1, currentTurnIndex), messages: currentSpan })
  }
  const drafts: Array<{
    readonly turnIndex: number
    readonly kind: SmolscanCellKind
    readonly messages: ReadonlyArray<TMessage>
    readonly chars: number
    readonly toolRecordCount: number
  }> = []
  for (const span of turnSpans) {
    const units = groupIntoAtomicUnits(span.messages)
    const spanChars = units.reduce((acc, u) => acc + u.chars, 0)
    const spanTools = units.reduce((acc, u) => acc + u.toolRecordCount, 0)
    if (spanChars <= OPEN_CELL_CHARS && spanTools <= MAX_TOOLS_PER_SUBCELL) {
      drafts.push({
        turnIndex: span.turnIndex,
        kind: "turn",
        messages: span.messages,
        chars: spanChars,
        toolRecordCount: spanTools
      })
      continue
    }
    let pendingKind: "dialogue" | "tools" | undefined
    let pendingMessages: Array<TMessage> = []
    let pendingChars = 0
    let pendingTools = 0
    const flushPending = () => {
      if (!pendingKind || pendingMessages.length === 0) return
      drafts.push({
        turnIndex: span.turnIndex,
        kind: pendingKind,
        messages: pendingMessages,
        chars: pendingChars,
        toolRecordCount: pendingTools
      })
      pendingKind = undefined
      pendingMessages = []
      pendingChars = 0
      pendingTools = 0
    }
    for (const unit of units) {
      if (unit.kind === "dialogue") {
        if (
          pendingKind === "tools" ||
          (pendingKind === "dialogue" &&
            pendingMessages.length > 0 &&
            pendingChars + unit.chars > OPEN_CELL_CHARS)
        ) {
          flushPending()
        }
        pendingKind = "dialogue"
        pendingMessages.push(...unit.messages)
        pendingChars += unit.chars
      } else {
        if (
          pendingKind === "dialogue" ||
          (pendingKind === "tools" &&
            pendingMessages.length > 0 &&
            (pendingTools + unit.toolRecordCount > MAX_TOOLS_PER_SUBCELL ||
              pendingChars + unit.chars > OPEN_CELL_CHARS))
        ) {
          flushPending()
        }
        pendingKind = "tools"
        pendingMessages.push(...unit.messages)
        pendingChars += unit.chars
        pendingTools += unit.toolRecordCount
      }
    }
    flushPending()
  }
  const keys = generateCrockfordKeys(drafts.length, options.seed)
  const cells: Array<SmolscanCell<TMessage>> = drafts.map((draft, index) => ({
    key: keys[index]!,
    index,
    turnIndex: draft.turnIndex,
    kind: draft.kind,
    messages: draft.messages,
    chars: draft.chars,
    tokens: estimateHistoryTokens(draft.messages),
    toolRecordCount: draft.toolRecordCount,
    immune: draft.messages.some(isCompactionImmuneMessage),
    anchorDigest: buildCellAnchorDigest(draft.messages)
  }))
  return { cells, historicalMessages, activeTurnMessages, userTurnCount: realUserIndices.length }
}
export function buildDeterministicSessionLedger(
  messages: ReadonlyArray<CompactionMessageLike>,
  options: {
    readonly transcriptPath?: string | undefined
    readonly spillDir?: string | undefined
  } = {}
): DeterministicSessionLedger {
  const fileActions = new Map<string, Set<TouchedFileAction>>()
  const commands: Array<LedgerCommandOutcome> = []
  const seenCommands = new Map<string, number>()
  const issues = new Set<string>()
  const spillFiles = new Set<string>()
  const unresolvedByTarget = new Map<string, LedgerUnresolvedError>()
  const toolResultById = new Map<string, CompactionMessageLike>()
  for (const msg of messages) {
    extractIssueRefsFromText(msg.content, issues)
    PERSISTED_PATH_RE.lastIndex = 0
    let spillMatch = PERSISTED_PATH_RE.exec(msg.content)
    while (spillMatch !== null) {
      if (spillFiles.size < MAX_LEDGER_SPILL_PATHS) spillFiles.add(spillMatch[1]!)
      spillMatch = PERSISTED_PATH_RE.exec(msg.content)
    }
    if (msg.role === "tool" && msg.toolCallId) toolResultById.set(msg.toolCallId, msg)
  }
  for (const msg of messages) {
    if (msg.role !== "assistant" || !msg.toolCalls) continue
    for (const tc of msg.toolCalls) {
      extractIssueRefsFromText(tc.arguments, issues)
      const args = safeParseJsonObject(tc.arguments)
      const resultMsg = toolResultById.get(tc.id)
      const output = resultMsg?.content ?? ""
      const fileAction = classifyFileToolAction(tc.name)
      const filePath = extractFilePathFromArgs(args)
      if (fileAction && filePath) {
        const actionSet = fileActions.get(filePath) ?? new Set<TouchedFileAction>()
        actionSet.add(fileAction)
        fileActions.set(filePath, actionSet)
        const errKey = `file:${filePath}`
        if (resultMsg && isGenericToolError(tc.name, output)) {
          const firstLine =
            output
              .split("\n")
              .map((l) => l.trim())
              .find((l) => l.length > 0) ?? "Tool error"
          unresolvedByTarget.set(errKey, {
            toolName: tc.name,
            target: filePath,
            preview: firstLine.slice(0, 160)
          })
        } else if (resultMsg) {
          unresolvedByTarget.delete(errKey)
        }
        continue
      }
      const lowerTool = tc.name.toLowerCase()
      const bashCmd =
        lowerTool === "bash" || lowerTool === "shell" || lowerTool === "exec_command"
          ? extractBashCommandFromArgs(args)
          : undefined
      if (bashCmd) {
        const outcome = parseCommandOutcomeFromOutput(output)
        const errKey = `bash:${bashCmd.slice(0, 120)}`
        if (!outcome.ok) {
          unresolvedByTarget.set(errKey, {
            toolName: tc.name,
            target: bashCmd.slice(0, 120),
            preview: (outcome.summary ?? "Command failed").slice(0, 160)
          })
        } else {
          unresolvedByTarget.delete(errKey)
          if (/\b(?:vitest|tsc|tsgo|check|test)\b/.test(bashCmd)) {
            for (const [k, v] of unresolvedByTarget.entries()) {
              if (k.startsWith("bash:") && /\b(?:vitest|tsc|tsgo|check|test)\b/.test(v.target)) {
                unresolvedByTarget.delete(k)
              }
            }
          }
        }
        if (VERIFICATION_OR_GIT_CMD_RE.test(bashCmd)) {
          const entry: LedgerCommandOutcome = {
            command: bashCmd,
            ok: outcome.ok,
            exitCode: outcome.exitCode,
            ...(outcome.duration !== undefined ? { duration: outcome.duration } : {}),
            ...(outcome.summary !== undefined ? { summary: outcome.summary } : {})
          }
          const existingIdx = seenCommands.get(bashCmd)
          if (existingIdx !== undefined) commands[existingIdx] = entry
          else {
            seenCommands.set(bashCmd, commands.length)
            commands.push(entry)
          }
        }
        continue
      }
      if (resultMsg) {
        const target = filePath ?? tc.name
        const errKey = `tool:${tc.name}:${target}`
        if (isGenericToolError(tc.name, output)) {
          const firstLine =
            output
              .split("\n")
              .map((l) => l.trim())
              .find((l) => l.length > 0) ?? "Tool error"
          unresolvedByTarget.set(errKey, {
            toolName: tc.name,
            target,
            preview: firstLine.slice(0, 160)
          })
        } else {
          unresolvedByTarget.delete(errKey)
        }
      }
    }
  }
  const allFiles: Array<LedgerTouchedFile> = []
  for (const [filePath, set] of fileActions.entries()) {
    const orderedActions: Array<TouchedFileAction> = []
    if (set.has("read")) orderedActions.push("read")
    if (set.has("edit")) orderedActions.push("edit")
    if (set.has("write")) orderedActions.push("write")
    allFiles.push({ path: filePath, actions: orderedActions })
  }
  const mutatedFiles = allFiles.filter(
    (f) => f.actions.includes("edit") || f.actions.includes("write")
  )
  const readOnlyFiles = allFiles.filter(
    (f) => !f.actions.includes("edit") && !f.actions.includes("write")
  )
  return {
    touchedFiles: [...mutatedFiles, ...readOnlyFiles].slice(0, MAX_LEDGER_TOUCHED_FILES),
    totalTouchedFilesCount: allFiles.length,
    commands: commands.slice(-MAX_LEDGER_COMMANDS),
    issueNumbers: [...issues].slice(0, MAX_LEDGER_ISSUES),
    unresolvedErrors: [...unresolvedByTarget.values()].slice(0, MAX_LEDGER_ERRORS),
    ...(options.transcriptPath ? { transcriptPath: options.transcriptPath } : {}),
    ...(options.spillDir ? { spillDir: options.spillDir } : {}),
    spillFiles: [...spillFiles]
  }
}
export function formatDeterministicSessionLedger(
  ledger: DeterministicSessionLedger,
  options: { readonly focus?: string | undefined } = {}
): string {
  const lines: Array<string> = [SMOLSCAN_LEDGER_OPEN_TAG]
  if (options.focus && options.focus.trim().length > 0) {
    lines.push(`Active focus: ${options.focus.trim().slice(0, 320)}`)
  }
  if (ledger.issueNumbers.length > 0) {
    lines.push(`Referenced issues/PRs: ${ledger.issueNumbers.join(", ")}`)
  }
  if (ledger.touchedFiles.length > 0) {
    const suffix =
      ledger.totalTouchedFilesCount > ledger.touchedFiles.length
        ? ` (showing ${ledger.touchedFiles.length} of ${ledger.totalTouchedFilesCount})`
        : ` (${ledger.touchedFiles.length})`
    lines.push(`Touched files${suffix}:`)
    for (const file of ledger.touchedFiles)
      lines.push(`- ${file.path} [${file.actions.join(", ")}]`)
  }
  if (ledger.commands.length > 0) {
    lines.push(`Verification & git commands (${ledger.commands.length}):`)
    for (const cmd of ledger.commands) {
      const durationPart = cmd.duration ? ` duration=${cmd.duration}` : ""
      const summaryPart = cmd.summary ? ` — ${cmd.summary}` : ""
      lines.push(
        `- [${cmd.ok ? "PASS" : "FAIL"} exit=${cmd.exitCode}${durationPart}] \`${cmd.command}\`${summaryPart}`
      )
    }
  }
  if (ledger.unresolvedErrors.length > 0) {
    lines.push(`Unresolved tool errors (${ledger.unresolvedErrors.length}):`)
    for (const err of ledger.unresolvedErrors) {
      lines.push(`- [${err.toolName}] ${err.target}: ${err.preview}`)
    }
  }
  if (ledger.transcriptPath || ledger.spillDir || ledger.spillFiles.length > 0) {
    lines.push("Recovery pointers (use `read` if any omitted historical detail is needed):")
    if (ledger.transcriptPath) lines.push(`- Session JSONL: ${ledger.transcriptPath}`)
    if (ledger.spillDir) lines.push(`- Spill directory: ${ledger.spillDir}`)
    for (const spill of ledger.spillFiles) lines.push(`- Persisted tool output: ${spill}`)
  }
  lines.push(SMOLSCAN_LEDGER_CLOSE_TAG)
  return lines.join("\n")
}
