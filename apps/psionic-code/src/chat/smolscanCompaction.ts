/**
 * Smolscan Keep-Mark Semantic Compaction with Deterministic Session Ledger (`OMP-06` / `#14889`).
 *
 * Replaces lossy full-history prose rewriting on deep multi-turn sessions with:
 * 1. **Atomic Cell Partitioning (`partitionHistoryIntoSmolscanCells`):**
 *    - Preserves `repairToolPairInvariants` by never splitting an `assistant(toolCalls)` from
 *      its matching `role: "tool"` result messages.
 *    - Small turns (`<= 10_000` chars and `<= 20` tool records) = 1 `"turn"` cell.
 *    - Larger turns = chronological `"dialogue"` cell(s) + `"tools"` sub-cells (`<= 20` tool records).
 *    - The latest active turn is excluded from marking and ALWAYS preserved verbatim.
 * 2. **Deterministic Session Ledger (`buildDeterministicSessionLedger`):**
 *    - Extracted directly from structured messages/tool records (zero LLM hallucination):
 *      touched files (`read`/`edit`/`write`, deduplicated, max 80), verification/git commands
 *      (`pnpm|vitest|bun|tsc|git|gh` with exact exit status & duration), issue numbers,
 *      unresolved tool errors, and session JSONL / spill recovery pointers.
 * 3. **Prefix-Valid Crockford Base32 Keep-Mark Auxiliary Call (`requestSmolscanMarks`):**
 *    - Routes cloud calls exclusively through OpenAgents API (`buildOpenAgentsCloudEndpoint`
 *      -> `${origin}/api/v1`, timeout `<= 15s`, max output `1_500` tokens).
 *    - Local-pure in `--local` mode (`assertLocalPsionicEndpointUrl`, zero cloud bundle strings),
 *      falling back seamlessly to deterministic `shake` (`OMP-02`) when local inference is busy
 *      or on any timeout/error.
 */
import crypto from "node:crypto"
import * as Effect from "effect/Effect"
import { cloudCapabilities } from "#capabilities/cloud"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import { assertLocalPsionicEndpointUrl } from "../runtime/localInferenceGuard.ts"
import {
  estimateHistoryChars,
  estimateHistoryTokens,
  isCompactionImmuneMessage,
  planProgressiveShakeCompaction,
  repairToolPairInvariants,
  resolveModelContextWindowTokens,
  type DecisionCompactionResult,
  type ScoredHistoryChunk
} from "./compaction.ts"
import {
  OPENAGENTS_CARBON_MODEL_ID,
  buildOpenAgentsCloudEndpoint,
  isSingleSlotLocalEndpoint,
  type ChatEndpoint,
  type ChatMessage,
  type ExecutionMode
} from "./provider.ts"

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
export const SMOLSCAN_LEDGER_OPEN_TAG = "<smolscan_session_ledger>"
export const SMOLSCAN_LEDGER_CLOSE_TAG = "</smolscan_session_ledger>"

export type CompactionDriverMode = "auto" | "shake" | "smolscan"

export type SmolscanCellKind = "turn" | "dialogue" | "tools"

export interface SmolscanCell {
  readonly key: string
  readonly index: number
  readonly turnIndex: number
  readonly kind: SmolscanCellKind
  readonly messages: ReadonlyArray<ChatMessage>
  readonly chars: number
  readonly tokens: number
  readonly toolRecordCount: number
  readonly immune: boolean
  readonly anchorDigest: string
}

export interface SmolscanPartitionResult {
  readonly cells: ReadonlyArray<SmolscanCell>
  readonly historicalMessages: ReadonlyArray<ChatMessage>
  readonly activeTurnMessages: ReadonlyArray<ChatMessage>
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

export interface SmolscanMarkCallerInput {
  readonly systemPrompt: string
  readonly userPrompt: string
  readonly cells: ReadonlyArray<SmolscanCell>
  readonly targetTokens: number
  readonly focus?: string | undefined
  readonly signal?: AbortSignal | undefined
}

export type SmolscanMarkCaller = (
  input: SmolscanMarkCallerInput
) => Promise<string> | string

export interface SmolscanAssemblyResult {
  readonly compactedMessages: Array<ChatMessage>
  readonly ledgerMessage: ChatMessage
  readonly beforeMessages: number
  readonly afterMessages: number
  readonly beforeTokens: number
  readonly afterTokens: number
  readonly cellsTotal: number
  readonly cellsKeptVerbatim: number
  readonly cellsNoted: number
  readonly cellsDropped: number
}

export interface SmolscanCompactionOptions {
  readonly focus?: string | undefined
  readonly targetTokens?: number | undefined
  readonly contextWindowTokens?: number | undefined
  readonly cwd?: string | undefined
  readonly transcriptPath?: string | undefined
  readonly spillDir?: string | undefined
  readonly mode?: ExecutionMode | undefined
  readonly cloudAuth?: OpenAgentsStoredAuth | undefined
  readonly localEndpoint?: ChatEndpoint | undefined
  readonly forceLocalAuxiliaryCall?: boolean | undefined
  readonly model?: string | undefined
  readonly timeoutMs?: number | undefined
  readonly seed?: number | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly signal?: AbortSignal | undefined
  readonly markCaller?: SmolscanMarkCaller | undefined
}

export interface SmolscanCompactionResult extends DecisionCompactionResult {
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
  if (trimmed.length === 0) {
    return { driver: "auto" }
  }
  const match = /^(shake|smolscan)(?:\s+([\s\S]*))?$/i.exec(trimmed)
  if (match) {
    const driver = match[1]!.toLowerCase() as "shake" | "smolscan"
    const rest = (match[2] ?? "").trim()
    return {
      driver,
      ...(rest.length > 0 ? { focus: rest } : {})
    }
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
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[il]/g, "1")
    .replace(/o/g, "0")
  if (normalized.length !== SMOLSCAN_KEY_LENGTH) return undefined
  for (let i = 0; i < normalized.length; i++) {
    if (!CROCKFORD_SET.has(normalized[i]!)) return undefined
  }
  return normalized
}

export function generateCrockfordKeys(
  count: number,
  seed?: number
): ReadonlyArray<string> {
  const used = new Set<string>()
  const out: Array<string> = []
  const rng = seed !== undefined ? mulberry32(seed) : undefined

  while (out.length < count) {
    let key = ""
    if (rng) {
      for (let i = 0; i < SMOLSCAN_KEY_LENGTH; i++) {
        const idx = Math.floor(rng() * CROCKFORD_BASE32.length) % CROCKFORD_BASE32.length
        key += CROCKFORD_BASE32[idx]!
      }
    } else {
      const bytes = crypto.randomBytes(SMOLSCAN_KEY_LENGTH)
      for (let i = 0; i < SMOLSCAN_KEY_LENGTH; i++) {
        key += CROCKFORD_BASE32[bytes[i]! & 31]!
      }
    }
    if (!used.has(key)) {
      used.add(key)
      out.push(key)
    }
  }
  return out
}

function isSyntheticHistoryWrapperMessage(msg: ChatMessage): boolean {
  if (msg.role !== "user") return false
  const trimmed = msg.content.trimStart()
  return (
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

function isRealUserTurnMessage(msg: ChatMessage): boolean {
  return msg.role === "user" && !isSyntheticHistoryWrapperMessage(msg)
}

interface AtomicUnit {
  readonly kind: "dialogue" | "tool_round"
  readonly messages: ReadonlyArray<ChatMessage>
  readonly chars: number
  readonly toolRecordCount: number
}

function groupIntoAtomicUnits(messages: ReadonlyArray<ChatMessage>): ReadonlyArray<AtomicUnit> {
  const units: Array<AtomicUnit> = []
  let idx = 0
  while (idx < messages.length) {
    const msg = messages[idx]!
    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      const group: Array<ChatMessage> = [msg]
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

function safeParseJsonObject(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // ignore malformed tool arguments
  }
  return undefined
}

function normalizeRecordedFilePath(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/\\/g, "/")
  if (trimmed.startsWith("./") && trimmed.length > 2) {
    return trimmed.slice(2)
  }
  return trimmed
}

function classifyFileToolAction(toolName: string): TouchedFileAction | undefined {
  const lower = toolName.toLowerCase()
  if (lower === "read" || lower === "read_file" || lower === "read_image") {
    return "read"
  }
  if (
    lower === "edit" ||
    lower === "edit_file" ||
    lower === "multi_edit" ||
    lower === "notebook_edit"
  ) {
    return "edit"
  }
  if (lower === "write" || lower === "write_file") {
    return "write"
  }
  return undefined
}

function extractFilePathFromArgs(args: Record<string, unknown>): string | undefined {
  const candidate = args.file_path ?? args.filePath ?? args.path ?? args.notebook_path
  if (typeof candidate === "string" && candidate.trim().length > 0) {
    return normalizeRecordedFilePath(candidate)
  }
  return undefined
}

function extractBashCommandFromArgs(args: Record<string, unknown>): string | undefined {
  const candidate = args.command ?? args.cmd
  if (typeof candidate === "string" && candidate.trim().length > 0) {
    return candidate.trim().replace(/\s+/g, " ")
  }
  return undefined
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

  if (explicitFailure && exitCode === 0) {
    exitCode = 1
  }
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
    .filter((l) => l.length > 0 && !l.startsWith("<persisted-output>") && !l.startsWith("</persisted-output>"))

  const keyLine = ok
    ? lines.find((l) => /\b(?:passed|ok=true|Tests\s+\d+|built in|clean)\b/i.test(l)) ?? lines[0]
    : lines.find((l) => /\b(?:FAIL|error TS\d+|Error:|AssertionError|ok=false|timed out)\b/i.test(l)) ??
      lines[0]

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

export function buildCellAnchorDigest(messages: ReadonlyArray<ChatMessage>): string {
  const totalChars = estimateHistoryChars(messages)
  if (totalChars <= 720) {
    return messages
      .map((m) => {
        const label = m.role === "tool" ? `tool:${m.toolName ?? "result"}` : m.role
        const callPart =
          m.toolCalls && m.toolCalls.length > 0
            ? ` calls=[${m.toolCalls.map((tc) => tc.name).join(",")}]`
            : ""
        const text = m.content.replace(/\s+/g, " ").trim().slice(0, 260)
        return `${label}${callPart}: ${text}`
      })
      .join(" | ")
      .slice(0, 760)
  }

  const dialogueSnippets: Array<string> = []
  const toolSummaries: Array<string> = []
  const errorSnippets: Array<string> = []
  const issues = new Set<string>()
  const toolResultById = new Map<string, ChatMessage>()

  for (const m of messages) {
    extractIssueRefsFromText(m.content, issues)
    if (m.role === "tool" && m.toolCallId) {
      toolResultById.set(m.toolCallId, m)
    }
  }

  for (const m of messages) {
    if ((m.role === "user" || m.role === "assistant") && m.content.trim().length > 0) {
      const clean = m.content.replace(/\s+/g, " ").trim()
      if (dialogueSnippets.length < 3) {
        dialogueSnippets.push(`${m.role}: ${clean.slice(0, 140)}`)
      }
    }
    if (m.role === "assistant" && m.toolCalls) {
      for (const tc of m.toolCalls) {
        const args = safeParseJsonObject(tc.arguments) ?? {}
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

export function partitionHistoryIntoSmolscanCells(
  history: ReadonlyArray<ChatMessage>,
  options: { readonly seed?: number | undefined } = {}
): SmolscanPartitionResult {
  const repaired = repairToolPairInvariants(history)
  if (repaired.length === 0) {
    return {
      cells: [],
      historicalMessages: [],
      activeTurnMessages: [],
      userTurnCount: 0
    }
  }

  const realUserIndices: Array<number> = []
  for (let i = 0; i < repaired.length; i++) {
    if (isRealUserTurnMessage(repaired[i]!)) {
      realUserIndices.push(i)
    }
  }

  let activeTurnStartIdx: number
  if (realUserIndices.length >= 2) {
    activeTurnStartIdx = realUserIndices[realUserIndices.length - 1]!
  } else if (repaired.length <= 2) {
    activeTurnStartIdx = 0
  } else {
    // Single-turn deep session: keep the latest atomic round verbatim and allow earlier rounds to be marked.
    const units = groupIntoAtomicUnits(repaired)
    if (units.length <= 2) {
      activeTurnStartIdx = 0
    } else {
      const tailMsgCount = units[units.length - 1]!.messages.length
      activeTurnStartIdx = Math.max(1, repaired.length - tailMsgCount)
    }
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

  // Group historical messages into chronological turn spans.
  const turnSpans: Array<{ readonly turnIndex: number; readonly messages: Array<ChatMessage> }> = []
  let currentTurnIndex = 0
  let currentSpan: Array<ChatMessage> = []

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

  interface RawCellDraft {
    readonly turnIndex: number
    readonly kind: SmolscanCellKind
    readonly messages: ReadonlyArray<ChatMessage>
    readonly chars: number
    readonly toolRecordCount: number
  }

  const drafts: Array<RawCellDraft> = []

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

    // Larger turn: split into chronological `dialogue` and `tools` sub-cells (`<= 20` tool records).
    let pendingKind: "dialogue" | "tools" | undefined
    let pendingMessages: Array<ChatMessage> = []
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
        if (pendingKind === "tools") {
          flushPending()
        } else if (
          pendingKind === "dialogue" &&
          pendingMessages.length > 0 &&
          pendingChars + unit.chars > OPEN_CELL_CHARS
        ) {
          flushPending()
        }
        pendingKind = "dialogue"
        pendingMessages.push(...unit.messages)
        pendingChars += unit.chars
      } else {
        if (pendingKind === "dialogue") {
          flushPending()
        } else if (
          pendingKind === "tools" &&
          pendingMessages.length > 0 &&
          (pendingTools + unit.toolRecordCount > MAX_TOOLS_PER_SUBCELL ||
            pendingChars + unit.chars > OPEN_CELL_CHARS)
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
  const cells: Array<SmolscanCell> = drafts.map((draft, index) => ({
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

  return {
    cells,
    historicalMessages,
    activeTurnMessages,
    userTurnCount: realUserIndices.length
  }
}

export function buildDeterministicSessionLedger(
  messages: ReadonlyArray<ChatMessage>,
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

  const toolResultById = new Map<string, ChatMessage>()
  for (const msg of messages) {
    extractIssueRefsFromText(msg.content, issues)
    PERSISTED_PATH_RE.lastIndex = 0
    let spillMatch = PERSISTED_PATH_RE.exec(msg.content)
    while (spillMatch !== null) {
      if (spillFiles.size < MAX_LEDGER_SPILL_PATHS) {
        spillFiles.add(spillMatch[1]!)
      }
      spillMatch = PERSISTED_PATH_RE.exec(msg.content)
    }
    if (msg.role === "tool" && msg.toolCallId) {
      toolResultById.set(msg.toolCallId, msg)
    }
  }

  for (const msg of messages) {
    if (msg.role !== "assistant" || !msg.toolCalls) continue
    for (const tc of msg.toolCalls) {
      extractIssueRefsFromText(tc.arguments, issues)
      const args = safeParseJsonObject(tc.arguments) ?? {}
      const resultMsg = toolResultById.get(tc.id)
      const output = resultMsg?.content ?? ""

      const fileAction = classifyFileToolAction(tc.name)
      const filePath = extractFilePathFromArgs(args)
      if (fileAction && filePath) {
        let actionSet = fileActions.get(filePath)
        if (!actionSet) {
          actionSet = new Set<TouchedFileAction>()
          fileActions.set(filePath, actionSet)
        }
        actionSet.add(fileAction)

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
          // Passing broad verification clears transient compile/test errors on earlier runs of the same runner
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
          if (existingIdx !== undefined) {
            commands[existingIdx] = entry
          } else {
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

  // Prioritize mutated files (`edit`/`write`) ahead of `read`-only files when capping at 80 paths.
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
  const touchedFiles = [...mutatedFiles, ...readOnlyFiles].slice(0, MAX_LEDGER_TOUCHED_FILES)

  return {
    touchedFiles,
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
    for (const file of ledger.touchedFiles) {
      lines.push(`- ${file.path} [${file.actions.join(", ")}]`)
    }
  }

  if (ledger.commands.length > 0) {
    lines.push(`Verification & git commands (${ledger.commands.length}):`)
    for (const cmd of ledger.commands) {
      const status = cmd.ok ? "PASS" : "FAIL"
      const durationPart = cmd.duration ? ` duration=${cmd.duration}` : ""
      const summaryPart = cmd.summary ? ` — ${cmd.summary}` : ""
      lines.push(`- [${status} exit=${cmd.exitCode}${durationPart}] \`${cmd.command}\`${summaryPart}`)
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
    if (ledger.transcriptPath) {
      lines.push(`- Session JSONL: ${ledger.transcriptPath}`)
    }
    if (ledger.spillDir) {
      lines.push(`- Spill directory: ${ledger.spillDir}`)
    }
    for (const spill of ledger.spillFiles) {
      lines.push(`- Persisted tool output: ${spill}`)
    }
  }

  lines.push(SMOLSCAN_LEDGER_CLOSE_TAG)
  return lines.join("\n")
}

function unescapeQuotedMarkNote(raw: string): string {
  let out = ""
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!
    if (ch === "\\" && i + 1 < raw.length) {
      const next = raw[i + 1]!
      if (next === "n") {
        out += "\n"
      } else if (next === "t") {
        out += "\t"
      } else if (next === "r") {
        out += "\r"
      } else {
        out += next
      }
      i += 1
      continue
    }
    if (ch === "\\" && i + 1 === raw.length) {
      // Truncated trailing escape at EOF — drop the dangling backslash cleanly.
      break
    }
    out += ch
  }
  return out
}

/**
 * Permissive prefix-valid parser for `<key>` and `<key>="<note>"` / `<key>=<note>` lines.
 * Tolerates `<think>` blocks, markdown code fences, unknown keys, and truncated/partial
 * responses cut off mid-note or mid-line at EOF.
 */
export function parseSmolscanKeepMarks(
  rawOutput: string,
  validKeys: ReadonlySet<string>
): Map<string, SmolscanKeepMark> {
  const marks = new Map<string, SmolscanKeepMark>()
  if (!rawOutput || validKeys.size === 0) return marks

  // Strip completed `<think>...</think>` blocks; if an unclosed `<think>` has `</think>`, take after it.
  let cleaned = rawOutput.replace(/<think>[\s\S]*?<\/think>/gi, "")
  if (/<think>/i.test(cleaned)) {
    cleaned = cleaned.replace(/<think>/gi, "")
  }

  const lines = cleaned.split(/\r?\n/)
  let idx = 0

  while (idx < lines.length) {
    const rawLine = lines[idx]!
    const trimmed = rawLine.trim()
    idx += 1

    if (trimmed.length === 0 || trimmed.startsWith("```") || trimmed.startsWith("#")) {
      continue
    }

    const withoutBullet = trimmed.replace(/^[-*•]\s+/, "")
    const match = /^([0-9a-zA-Z]{6})(?:\s*=\s*([\s\S]*))?$/.exec(withoutBullet)
    if (!match) {
      continue
    }

    const key = normalizeCrockfordKey(match[1]!)
    if (!key || !validKeys.has(key)) {
      continue
    }

    const rhs = match[2]
    if (rhs === undefined) {
      marks.set(key, { key, action: "keep_verbatim" })
      continue
    }

    const trimmedRhs = rhs.trim()
    if (trimmedRhs.length === 0) {
      marks.set(key, { key, action: "keep_verbatim" })
      continue
    }

    const quoteChar = trimmedRhs[0] === '"' || trimmedRhs[0] === "'" ? trimmedRhs[0] : undefined
    let noteText = ""

    if (quoteChar) {
      let buffer = trimmedRhs.slice(1)
      let closed = false

      const findClosingQuote = (segment: string): number => {
        for (let i = 0; i < segment.length; i++) {
          if (segment[i] === "\\") {
            i += 1
            continue
          }
          if (segment[i] === quoteChar) {
            return i
          }
        }
        return -1
      }

      let closeIdx = findClosingQuote(buffer)
      if (closeIdx >= 0) {
        buffer = buffer.slice(0, closeIdx)
        closed = true
      } else {
        // Multi-line or EOF-truncated quoted note: consume until closing quote or next valid `<key>=` line.
        const acc = [buffer]
        while (idx < lines.length) {
          const nextLine = lines[idx]!
          const nextCandidate = nextLine.trim().replace(/^[-*•]\s+/, "")
          const maybeKeyMatch = /^([0-9a-zA-Z]{6})(?:\s*=|\s*$)/.exec(nextCandidate)
          if (maybeKeyMatch && normalizeCrockfordKey(maybeKeyMatch[1]!) && validKeys.has(normalizeCrockfordKey(maybeKeyMatch[1]!)!)) {
            break
          }
          idx += 1
          const nextClose = findClosingQuote(nextLine)
          if (nextClose >= 0) {
            acc.push(nextLine.slice(0, nextClose))
            closed = true
            break
          }
          acc.push(nextLine)
          if (acc.join("\n").length >= MAX_NOTE_CHARS + 64) {
            break
          }
        }
        buffer = acc.join("\n")
      }
      void closed
      noteText = unescapeQuotedMarkNote(buffer).trim()
    } else {
      noteText = trimmedRhs
    }

    const boundedNote = noteText.slice(0, MAX_NOTE_CHARS).trim()
    if (boundedNote.length === 0) {
      marks.set(key, { key, action: "keep_verbatim" })
    } else {
      marks.set(key, { key, action: "keep_note", note: boundedNote })
    }
  }

  return marks
}

export function buildSmolscanMarkerPrompts(input: {
  readonly cells: ReadonlyArray<SmolscanCell>
  readonly targetTokens: number
  readonly focus?: string | undefined
}): { readonly systemPrompt: string; readonly userPrompt: string } {
  const systemPrompt = [
    "You are Smolscan, a precision context-selection pass for a coding agent.",
    "A separate deterministic Session Ledger ALREADY preserves every touched file path, verification/git command outcome, issue number, and recovery pointer.",
    "Review the numbered base32 cells below and output ONLY the cells worth retaining for the active task:",
    "- Output `<key>` on its own line to keep a cell verbatim (use sparingly for cells containing critical active code, exact stack traces, or user requirements).",
    `- Output \`<key>="<concise note>"\` (max ${MAX_NOTE_CHARS} chars) to replace a cell with its distilled architectural decision, root cause, or constraint.`,
    "- Omit `<key>` completely for superseded exploration, noisy logs, or routine steps already covered by the Session Ledger.",
    "Output ONLY `<key>` or `<key>=\"<note>\"` lines — zero prose, zero markdown fences."
  ].join("\n")

  const cellLines = input.cells.map(
    (c) =>
      `[${c.key}] turn=${c.turnIndex} kind=${c.kind} tok=${c.tokens} tools=${c.toolRecordCount}${c.immune ? " immune=true" : ""} :: ${c.anchorDigest}`
  )

  const userPrompt = [
    input.focus ? `Active focus: ${input.focus.slice(0, 400)}` : "Active focus: continue current engineering task",
    `Target post-compaction token budget: <= ${input.targetTokens} tokens.`,
    "",
    "Historical cells:",
    ...cellLines
  ].join("\n")

  return { systemPrompt, userPrompt }
}

function compactOversizedToolOutputsInCell(
  messages: ReadonlyArray<ChatMessage>,
  maxToolChars = 1_200
): ReadonlyArray<ChatMessage> {
  return messages.map((msg) => {
    if (msg.role !== "tool" || msg.content.length <= maxToolChars) {
      return msg
    }
    const head = msg.content.slice(0, Math.floor(maxToolChars * 0.65)).trimEnd()
    const tail = msg.content.slice(-Math.floor(maxToolChars * 0.25)).trimStart()
    return {
      ...msg,
      content: `${head}\n...[smolscan trimmed ${msg.content.length - head.length - tail.length} chars; see <smolscan_session_ledger> recovery pointers]...\n${tail}`
    }
  })
}

export function assembleSmolscanCompactedHistory(input: {
  readonly history: ReadonlyArray<ChatMessage>
  readonly partition: SmolscanPartitionResult
  readonly ledger: DeterministicSessionLedger
  readonly marks: ReadonlyMap<string, SmolscanKeepMark>
  readonly targetTokens: number
  readonly focus?: string | undefined
}): SmolscanAssemblyResult {
  const beforeMessages = input.history.length
  const beforeTokens = estimateHistoryTokens(input.history)
  const ledgerContent = formatDeterministicSessionLedger(input.ledger, { focus: input.focus })
  const ledgerMessage: ChatMessage = { role: "user", content: ledgerContent }

  const { cells, activeTurnMessages } = input.partition
  if (cells.length === 0) {
    const passthrough = repairToolPairInvariants(input.history)
    return {
      compactedMessages: passthrough,
      ledgerMessage,
      beforeMessages,
      afterMessages: passthrough.length,
      beforeTokens,
      afterTokens: estimateHistoryTokens(passthrough),
      cellsTotal: 0,
      cellsKeptVerbatim: 0,
      cellsNoted: 0,
      cellsDropped: 0
    }
  }

  type CellDisposition =
    | { readonly state: "verbatim"; readonly messages: ReadonlyArray<ChatMessage> }
    | { readonly state: "note"; readonly note: string }
    | { readonly state: "drop" }

  const dispositions: Array<CellDisposition> = cells.map((cell) => {
    if (cell.immune) {
      return { state: "verbatim", messages: cell.messages }
    }
    const mark = input.marks.get(cell.key)
    if (!mark) {
      return { state: "drop" }
    }
    if (mark.action === "keep_verbatim") {
      return { state: "verbatim", messages: cell.messages }
    }
    return { state: "note", note: mark.note }
  })

  const buildCandidateMessages = (): Array<ChatMessage> => {
    const assembled: Array<ChatMessage> = [ledgerMessage]
    let dropStartTurn: number | undefined
    let dropEndTurn: number | undefined
    let dropCount = 0
    let pendingNotes: Array<string> = []

    const flushDropsAndNotes = () => {
      const blocks: Array<string> = []
      if (dropCount > 0 && dropStartTurn !== undefined && dropEndTurn !== undefined) {
        const turnRange =
          dropStartTurn === dropEndTurn
            ? `turn ${dropStartTurn}`
            : `turns ${dropStartTurn}–${dropEndTurn}`
        blocks.push(
          `[Smolscan folded ${turnRange} (${dropCount} exploratory cell${dropCount === 1 ? "" : "s"} omitted; see ${SMOLSCAN_LEDGER_OPEN_TAG} recovery pointers to read full output)]`
        )
        dropStartTurn = undefined
        dropEndTurn = undefined
        dropCount = 0
      }
      if (pendingNotes.length > 0) {
        blocks.push(`<smolscan_kept_notes>\n${pendingNotes.join("\n")}\n</smolscan_kept_notes>`)
        pendingNotes = []
      }
      if (blocks.length > 0) {
        assembled.push({ role: "user", content: blocks.join("\n\n") })
      }
    }

    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i]!
      const disp = dispositions[i]!
      if (disp.state === "drop") {
        if (pendingNotes.length > 0) {
          flushDropsAndNotes()
        }
        if (dropStartTurn === undefined) dropStartTurn = cell.turnIndex
        dropEndTurn = cell.turnIndex
        dropCount += 1
        continue
      }
      if (disp.state === "note") {
        if (dropCount > 0) {
          flushDropsAndNotes()
        }
        pendingNotes.push(`- [turn ${cell.turnIndex} · ${cell.key}] ${disp.note}`)
        continue
      }
      flushDropsAndNotes()
      assembled.push(...disp.messages)
    }
    flushDropsAndNotes()
    assembled.push(...activeTurnMessages)
    return repairToolPairInvariants(assembled)
  }

  let candidate = buildCandidateMessages()
  let candidateTokens = estimateHistoryTokens(candidate)

  // Budget enforcement Stage 1: trim oversized tool outputs inside non-immune kept verbatim cells (oldest first).
  if (candidateTokens > input.targetTokens) {
    for (let i = 0; i < cells.length && candidateTokens > input.targetTokens; i++) {
      const cell = cells[i]!
      const disp = dispositions[i]!
      if (!cell.immune && disp.state === "verbatim") {
        const trimmed = compactOversizedToolOutputsInCell(disp.messages, 1_200)
        if (estimateHistoryChars(trimmed) < estimateHistoryChars(disp.messages)) {
          dispositions[i] = { state: "verbatim", messages: trimmed }
          candidate = buildCandidateMessages()
          candidateTokens = estimateHistoryTokens(candidate)
        }
      }
    }
  }

  // Budget enforcement Stage 2: demote oldest/largest non-immune verbatim cells to compact anchor notes.
  if (candidateTokens > input.targetTokens) {
    const verbatimIndices = cells
      .map((cell, idx) => ({ cell, idx, disp: dispositions[idx]! }))
      .filter((entry) => !entry.cell.immune && entry.disp.state === "verbatim")
      .sort((a, b) => a.idx - b.idx)

    for (const entry of verbatimIndices) {
      if (candidateTokens <= input.targetTokens) break
      dispositions[entry.idx] = {
        state: "note",
        note: entry.cell.anchorDigest.slice(0, 480)
      }
      candidate = buildCandidateMessages()
      candidateTokens = estimateHistoryTokens(candidate)
    }
  }

  // Budget enforcement Stage 3: fold oldest non-immune notes into drop stubs until within targetTokens.
  if (candidateTokens > input.targetTokens) {
    for (let i = 0; i < cells.length && candidateTokens > input.targetTokens; i++) {
      const cell = cells[i]!
      if (!cell.immune && dispositions[i]!.state === "note") {
        dispositions[i] = { state: "drop" }
        candidate = buildCandidateMessages()
        candidateTokens = estimateHistoryTokens(candidate)
      }
    }
  }

  let cellsKeptVerbatim = 0
  let cellsNoted = 0
  let cellsDropped = 0
  for (const disp of dispositions) {
    if (disp.state === "verbatim") cellsKeptVerbatim += 1
    else if (disp.state === "note") cellsNoted += 1
    else cellsDropped += 1
  }

  return {
    compactedMessages: candidate,
    ledgerMessage,
    beforeMessages,
    afterMessages: candidate.length,
    beforeTokens,
    afterTokens: candidateTokens,
    cellsTotal: cells.length,
    cellsKeptVerbatim,
    cellsNoted,
    cellsDropped
  }
}

function combineAbortSignals(
  timeoutMs: number,
  parentSignal?: AbortSignal
): { readonly signal: AbortSignal; readonly cleanup: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort(new Error(`Smolscan auxiliary request timed out after ${timeoutMs}ms`))
  }, timeoutMs)

  const onParentAbort = () => {
    controller.abort(parentSignal?.reason ?? new Error("Aborted"))
  }

  if (parentSignal) {
    if (parentSignal.aborted) {
      clearTimeout(timer)
      controller.abort(parentSignal.reason ?? new Error("Aborted"))
      return { signal: controller.signal, cleanup: () => {} }
    }
    parentSignal.addEventListener("abort", onParentAbort, { once: true })
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      if (parentSignal) {
        parentSignal.removeEventListener("abort", onParentAbort)
      }
    }
  }
}

export async function requestSmolscanMarks(
  input: SmolscanMarkCallerInput & {
    readonly mode?: ExecutionMode | undefined
    readonly cloudAuth?: OpenAgentsStoredAuth | undefined
    readonly localEndpoint?: ChatEndpoint | undefined
    readonly forceLocalAuxiliaryCall?: boolean | undefined
    readonly model?: string | undefined
    readonly timeoutMs?: number | undefined
    readonly env?: NodeJS.ProcessEnv | undefined
    readonly fetchImpl?: typeof fetch | undefined
  }
): Promise<
  | { readonly ok: true; readonly rawMarks: string; readonly latencyMs: number; readonly usedModel: boolean }
  | { readonly ok: false; readonly reason: string; readonly latencyMs: number }
> {
  const started = Date.now()
  const timeoutMs = Math.max(250, input.timeoutMs ?? SMOLSCAN_TIMEOUT_MS)

  if (input.cells.length === 0) {
    return { ok: true, rawMarks: "", latencyMs: 0, usedModel: false }
  }

  let targetEndpoint: ChatEndpoint | undefined
  if (
    cloudCapabilities.cloudEnabled &&
    input.mode !== "local" &&
    input.cloudAuth?.accessToken
  ) {
    targetEndpoint = buildOpenAgentsCloudEndpoint(
      input.cloudAuth,
      input.model ?? OPENAGENTS_CARBON_MODEL_ID,
      input.env
    )
  } else if (input.localEndpoint) {
    assertLocalPsionicEndpointUrl(input.localEndpoint.baseUrl, {
      context: "smolscanCompaction",
      enforceLocalOnly: true
    })
    if (isSingleSlotLocalEndpoint(input.localEndpoint) && !input.forceLocalAuxiliaryCall) {
      return {
        ok: false,
        reason: "local_single_slot_busy_fallback_to_shake",
        latencyMs: Date.now() - started
      }
    }
    if (!input.forceLocalAuxiliaryCall) {
      return {
        ok: false,
        reason: "no_cloud_auth_fallback_to_shake",
        latencyMs: Date.now() - started
      }
    }
    targetEndpoint = input.localEndpoint
  } else {
    return {
      ok: false,
      reason: "no_auxiliary_endpoint_available",
      latencyMs: Date.now() - started
    }
  }

  const { signal, cleanup } = combineAbortSignals(timeoutMs, input.signal)
  const fetchFn = input.fetchImpl ?? globalThis.fetch
  const url = `${targetEndpoint.baseUrl.replace(/\/+$/, "")}/chat/completions`

  try {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...(targetEndpoint.headers ?? {})
    }
    if (targetEndpoint.apiKey) {
      headers.authorization = `Bearer ${targetEndpoint.apiKey}`
    }

    const response = await fetchFn(url, {
      method: "POST",
      headers,
      signal,
      body: JSON.stringify({
        model: targetEndpoint.model,
        messages: [
          { role: "system", content: input.systemPrompt },
          { role: "user", content: input.userPrompt }
        ],
        max_tokens: SMOLSCAN_MAX_OUTPUT_TOKENS,
        temperature: 0,
        stream: false
      })
    })

    if (!response.ok) {
      return {
        ok: false,
        reason: `http_${response.status}`,
        latencyMs: Date.now() - started
      }
    }

    const body = (await response.json()) as {
      readonly choices?: ReadonlyArray<{
        readonly message?: { readonly content?: string | null }
      }>
    }
    const content = body.choices?.[0]?.message?.content
    if (typeof content !== "string") {
      return {
        ok: false,
        reason: "empty_auxiliary_choices",
        latencyMs: Date.now() - started
      }
    }

    return {
      ok: true,
      rawMarks: content,
      latencyMs: Date.now() - started,
      usedModel: true
    }
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : String(err),
      latencyMs: Date.now() - started
    }
  } finally {
    cleanup()
  }
}

export function computeSmolscanDefaultTargetTokens(
  beforeTokens: number,
  contextWindowTokens: number
): number {
  const windowCap = Math.max(2_048, Math.floor(0.38 * contextWindowTokens))
  const historyCap = Math.max(1_024, Math.floor(0.38 * beforeTokens))
  return Math.min(SMOLSCAN_MAX_DEFAULT_TARGET_TOKENS, windowCap, historyCap)
}

function buildChunksMetadataFromMessages(
  messages: ReadonlyArray<ChatMessage>
): Array<ScoredHistoryChunk> {
  return messages.map((message, index) => ({
    index,
    message,
    score: 3,
    action: "keep_verbatim" as const,
    immune: isCompactionImmuneMessage(message)
  }))
}

export function runSmolscanCompaction(
  history: ReadonlyArray<ChatMessage>,
  options: SmolscanCompactionOptions = {}
): Effect.Effect<SmolscanCompactionResult> {
  return Effect.promise(async () => {
    const beforeMessages = history.length
    const beforeTokens = estimateHistoryTokens(history)

    if (beforeMessages === 0) {
      const emptyLedger = buildDeterministicSessionLedger([], {
        transcriptPath: options.transcriptPath,
        spillDir: options.spillDir
      })
      return {
        driverUsed: "smolscan",
        ledger: emptyLedger,
        compactedMessages: [],
        summary: "Nothing to compact — conversation history is empty.",
        beforeMessages: 0,
        afterMessages: 0,
        beforeTokens: 0,
        afterTokens: 0,
        usedModel: false,
        chunks: [],
        fallback: true,
        cellsTotal: 0,
        cellsKeptVerbatim: 0,
        cellsNoted: 0,
        cellsDropped: 0
      }
    }

    const effectiveWindow =
      options.contextWindowTokens ??
      (options.localEndpoint ? resolveModelContextWindowTokens(options.localEndpoint) : 128_000)
    const targetTokens =
      options.targetTokens ?? computeSmolscanDefaultTargetTokens(beforeTokens, effectiveWindow)

    const partition = partitionHistoryIntoSmolscanCells(history, { seed: options.seed })
    const ledger = buildDeterministicSessionLedger(history, {
      transcriptPath: options.transcriptPath,
      spillDir: options.spillDir
    })

    if (partition.cells.length === 0) {
      const passthrough = repairToolPairInvariants(history)
      return {
        driverUsed: "smolscan",
        ledger,
        compactedMessages: passthrough,
        summary: "History is already within the active verbatim turn.",
        beforeMessages,
        afterMessages: passthrough.length,
        beforeTokens,
        afterTokens: estimateHistoryTokens(passthrough),
        usedModel: false,
        chunks: buildChunksMetadataFromMessages(passthrough),
        fallback: false,
        cellsTotal: 0,
        cellsKeptVerbatim: 0,
        cellsNoted: 0,
        cellsDropped: 0
      }
    }

    const nonImmuneCells = partition.cells.filter((c) => !c.immune)
    const prompts = buildSmolscanMarkerPrompts({
      cells: nonImmuneCells,
      targetTokens,
      focus: options.focus
    })

    let rawMarks = ""
    let usedModel = false
    let markCallOk = true
    let failureReason = ""

    if (nonImmuneCells.length > 0) {
      if (options.markCaller) {
        const timeoutMs = Math.max(250, options.timeoutMs ?? SMOLSCAN_TIMEOUT_MS)
        const { signal, cleanup } = combineAbortSignals(timeoutMs, options.signal)
        try {
          rawMarks = await Promise.race([
            Promise.resolve(
              options.markCaller({
                systemPrompt: prompts.systemPrompt,
                userPrompt: prompts.userPrompt,
                cells: nonImmuneCells,
                targetTokens,
                focus: options.focus,
                signal
              })
            ),
            new Promise<never>((_, reject) => {
              signal.addEventListener(
                "abort",
                () => reject(signal.reason ?? new Error("Smolscan markCaller timed out")),
                { once: true }
              )
            })
          ])
          usedModel = true
        } catch (err) {
          markCallOk = false
          failureReason = err instanceof Error ? err.message : String(err)
        } finally {
          cleanup()
        }
      } else {
        const auxResult = await requestSmolscanMarks({
          systemPrompt: prompts.systemPrompt,
          userPrompt: prompts.userPrompt,
          cells: nonImmuneCells,
          targetTokens,
          focus: options.focus,
          mode: options.mode,
          cloudAuth: options.cloudAuth,
          localEndpoint: options.localEndpoint,
          forceLocalAuxiliaryCall: options.forceLocalAuxiliaryCall,
          model: options.model,
          timeoutMs: options.timeoutMs,
          env: options.env,
          fetchImpl: options.fetchImpl,
          signal: options.signal
        })
        if (auxResult.ok) {
          rawMarks = auxResult.rawMarks
          usedModel = auxResult.usedModel
        } else {
          markCallOk = false
          failureReason = auxResult.reason
        }
      }
    }

    // Total auxiliary failure (timeout, HTTP error, offline, or busy local slot): fall back seamlessly to `shake`!
    if (!markCallOk) {
      const shaken = planProgressiveShakeCompaction(history, {
        targetTokens,
        keepRecentRounds: 2,
        protectActiveUserPrompt: true,
        activeUserPrompt: options.focus
      })
      const fallbackMessages =
        shaken.compactedMessages.length > 0
          ? repairToolPairInvariants(shaken.compactedMessages)
          : repairToolPairInvariants(history)
      const shakenAfterTokens = estimateHistoryTokens(fallbackMessages)
      return {
        driverUsed: "shake_fallback",
        ledger,
        compactedMessages: fallbackMessages,
        summary: `Smolscan fallback to deterministic shake (${failureReason || "auxiliary unavailable"}): ${beforeTokens} → ${shakenAfterTokens} tok (stage ${shaken.stageReached}).`,
        beforeMessages,
        afterMessages: fallbackMessages.length,
        beforeTokens,
        afterTokens: shakenAfterTokens,
        usedModel: false,
        chunks: buildChunksMetadataFromMessages(fallbackMessages),
        fallback: true,
        cellsTotal: partition.cells.length,
        cellsKeptVerbatim: 0,
        cellsNoted: 0,
        cellsDropped: 0
      }
    }

    const validKeys = new Set(nonImmuneCells.map((c) => c.key))
    const parsedMarks = parseSmolscanKeepMarks(rawMarks, validKeys)
    const assembled = assembleSmolscanCompactedHistory({
      history,
      partition,
      ledger,
      marks: parsedMarks,
      targetTokens,
      focus: options.focus
    })

    const summary = `Smolscan keep-mark compaction: ${beforeTokens} → ${assembled.afterTokens} tok (${assembled.cellsKeptVerbatim} verbatim, ${assembled.cellsNoted} noted, ${assembled.cellsDropped} folded; ${ledger.touchedFiles.length} files, ${ledger.commands.length} cmds in ledger).`

    return {
      driverUsed: "smolscan",
      ledger,
      compactedMessages: assembled.compactedMessages,
      summary,
      beforeMessages,
      afterMessages: assembled.afterMessages,
      beforeTokens,
      afterTokens: assembled.afterTokens,
      usedModel,
      chunks: buildChunksMetadataFromMessages(assembled.compactedMessages),
      fallback: false,
      cellsTotal: assembled.cellsTotal,
      cellsKeptVerbatim: assembled.cellsKeptVerbatim,
      cellsNoted: assembled.cellsNoted,
      cellsDropped: assembled.cellsDropped
    }
  })
}
