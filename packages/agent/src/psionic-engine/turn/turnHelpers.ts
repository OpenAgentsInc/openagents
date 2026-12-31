import crypto from "node:crypto"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { canonicalizeToolCallInput } from "../../harness/loopBreaker.ts"
import type { createQwen4WorkspaceContextTracker } from "../../providers/qwen4WorkspaceContext.ts"
import type { ThreadGoal } from "../GoalService.ts"
import {
  ChatTurnEvent,
  type ChatHarnessMetrics,
  type ReasoningEffortProfile
} from "../providers/index.ts"
import type { RsiSessionLoop } from "../rsi/index.ts"
import type { PersistedToolDiffMetadata } from "../transcript/index.ts"
export function parseJsonArgsStrict(
  rawArgs: string
):
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly error: string } {
  const trimmed = rawArgs.trim()
  if (trimmed.length === 0) {
    return { ok: true, value: {} }
  }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, error: "Expected a JSON object for tool arguments." }
    }
    return { ok: true, value: parsed as Record<string, unknown> }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    return { ok: false, error: `Malformed JSON arguments: ${detail}` }
  }
}
export function extractToolFilePath(rawArgs: string): string | undefined {
  const parsed = parseJsonArgsStrict(rawArgs)
  if (!parsed.ok) return undefined
  for (const key of [
    "filePath",
    "path",
    "file_path",
    "output_path",
    "notebook_path",
    "notebookPath"
  ]) {
    const val = parsed.value[key]
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim()
    }
  }
  return undefined
}
export type Qwen4WorkspaceContextTracker = ReturnType<typeof createQwen4WorkspaceContextTracker>
export interface RichToolCallResultMetadata {
  readonly fullOutput?: string | undefined
  readonly exitCode?: number | undefined
  readonly stderr?: string | undefined
  readonly diff?: PersistedToolDiffMetadata | undefined
}
type ToolCallResultEvent = Extract<ChatTurnEvent, { readonly _tag: "ToolCallResult" }>
interface RichToolCallResultFields {
  readonly fullOutput?: unknown
  readonly exitCode?: unknown
  readonly stderr?: unknown
  readonly diff?: unknown
}
function isPersistedToolDiffMetadata(val: unknown): val is PersistedToolDiffMetadata {
  if (typeof val !== "object" || val === null) return false
  const rec = val as Record<string, unknown>
  return (
    typeof rec["filePath"] === "string" &&
    (rec["toolName"] === "edit" || rec["toolName"] === "write") &&
    typeof rec["addedLines"] === "number" &&
    typeof rec["removedLines"] === "number" &&
    typeof rec["summary"] === "string" &&
    Array.isArray(rec["hunks"])
  )
}
export function parseBashToolResultMetadata(
  content: string,
  preview: string,
  ok: boolean,
  rawOutput?: string | undefined
): RichToolCallResultMetadata {
  if (/^backgrounded \(/i.test(preview.trim()) && rawOutput === undefined) {
    try {
      const parsedBg = JSON.parse(content) as {
        readonly taskId?: string
        readonly prePromotionOutput?: string
      }
      if (typeof parsedBg.taskId === "string" && parsedBg.taskId.length > 0) {
        const settled = `Backgrounded (${parsedBg.taskId} · /tasks to inspect)`
        const pre = parsedBg.prePromotionOutput?.trimEnd() ?? ""
        return { fullOutput: pre.length > 0 ? `${pre}\n\n${settled}` : settled }
      }
    } catch {}
  }
  const source = rawOutput ?? content
  const lines = source.split(/\r?\n/)
  const firstLine = lines[0]?.trim() ?? ""
  const exitMatch = /^exit\s+(\d+)\b/i.exec(preview.trim()) ?? /^exit\s+(\d+)\b/i.exec(firstLine)
  const exitCode =
    exitMatch?.[1] !== undefined ? Number.parseInt(exitMatch[1], 10) : ok ? 0 : undefined
  const body =
    /^exit\s+(?:\d+|error)\b/i.test(firstLine) || /^timed out after/i.test(firstLine)
      ? lines.slice(1).join("\n")
      : source
  const fullOutput = body.length > 0 ? body : source
  let stderr: string | undefined
  const stderrIdx = fullOutput.indexOf("\nstderr:\n")
  if (stderrIdx >= 0) {
    const tail = fullOutput.slice(stderrIdx + "\nstderr:\n".length).trim()
    if (tail.length > 0) stderr = tail
  } else if (!ok && exitCode !== undefined && exitCode !== 0 && body.trim().length > 0) {
    stderr = body.trim()
  }
  return {
    ...(fullOutput.length > 0 ? { fullOutput } : {}),
    ...(exitCode !== undefined && Number.isFinite(exitCode) ? { exitCode } : {}),
    ...(stderr !== undefined ? { stderr } : {})
  }
}
export function extractRichToolCallResultMetadata(
  event: ChatTurnEvent
): RichToolCallResultMetadata | undefined {
  if (!ChatTurnEvent.guards.ToolCallResult(event)) return undefined
  const rich: ToolCallResultEvent & RichToolCallResultFields = event
  const fullOutput = typeof rich.fullOutput === "string" ? rich.fullOutput : undefined
  const exitCode = typeof rich.exitCode === "number" ? rich.exitCode : undefined
  const stderr = typeof rich.stderr === "string" ? rich.stderr : undefined
  const diff = isPersistedToolDiffMetadata(rich.diff) ? rich.diff : undefined
  if (
    fullOutput === undefined &&
    exitCode === undefined &&
    stderr === undefined &&
    diff === undefined
  ) {
    return undefined
  }
  return {
    ...(fullOutput !== undefined ? { fullOutput } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(stderr !== undefined ? { stderr } : {}),
    ...(diff !== undefined ? { diff } : {})
  }
}
export function attachRichToolResultMetadata(
  event: ToolCallResultEvent,
  meta: RichToolCallResultMetadata | undefined
): ChatTurnEvent {
  if (!meta) return event
  const extra: Partial<RichToolCallResultMetadata> = {
    ...(meta.fullOutput !== undefined ? { fullOutput: meta.fullOutput } : {}),
    ...(meta.exitCode !== undefined ? { exitCode: meta.exitCode } : {}),
    ...(meta.stderr !== undefined ? { stderr: meta.stderr } : {}),
    ...(meta.diff !== undefined ? { diff: meta.diff } : {})
  }
  if (Object.keys(extra).length === 0) return event
  return Object.assign({}, event, extra)
}
const NON_MUTATING_INSPECTION_GIT_SUBCOMMANDS = new Set([
  "status",
  "log",
  "diff",
  "show",
  "branch",
  "rev-parse",
  "ls-files",
  "ls-tree",
  "check-ignore",
  "remote",
  "merge-base",
  "cat-file",
  "describe",
  "tag",
  "for-each-ref",
  "shortlog",
  "blame",
  "grep",
  "rev-list",
  "show-ref",
  "name-rev",
  "symbolic-ref"
])
const NON_MUTATING_INSPECTION_BINARIES = new Set([
  "ls",
  "cat",
  "head",
  "tail",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "wc",
  "echo",
  "printf",
  "pwd",
  "stat",
  "file",
  "which",
  "type",
  "ps",
  "ss",
  "env",
  "printenv",
  "uname",
  "hostname",
  "id",
  "whoami",
  "credits",
  "claim",
  "sort",
  "uniq",
  "cut",
  "tr",
  "diff",
  "true",
  "false",
  "test",
  "[",
  "readlink",
  "realpath",
  "basename",
  "dirname",
  "du",
  "df"
])
function splitInspectionShellSegments(command: string): ReadonlyArray<string> | undefined {
  const trimmed = command.trim()
  if (trimmed.length === 0) return undefined
  const cleaned = trimmed
    .replace(/(^|\s)2>&1(?=\s|[;|&)]|$)/g, "$1 ")
    .replace(/(^|\s)2>\s*\/dev\/null(?=\s|[;|&)]|$)/g, "$1 ")
  const segments: Array<string> = []
  let current = ""
  let quote: "'" | '"' | null = null
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]!
    if (quote !== null) {
      if (quote === '"' && (ch === "`" || (ch === "$" && cleaned[i + 1] === "("))) {
        return undefined
      }
      current += ch
      if (ch === "\\" && quote === '"' && i + 1 < cleaned.length) {
        i += 1
        current += cleaned[i]!
      } else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      current += ch
      continue
    }
    if (ch === ">" || ch === "<" || ch === "`" || (ch === "$" && cleaned[i + 1] === "(")) {
      return undefined
    }
    if (ch === ";" || ch === "\n") {
      if (current.trim().length > 0) segments.push(current.trim())
      current = ""
      continue
    }
    if (ch === "&" && cleaned[i + 1] === "&") {
      if (current.trim().length > 0) segments.push(current.trim())
      current = ""
      i += 1
      continue
    }
    if (ch === "|") {
      if (current.trim().length > 0) segments.push(current.trim())
      current = ""
      if (cleaned[i + 1] === "|") i += 1
      continue
    }
    current += ch
  }
  if (quote !== null) return undefined
  if (current.trim().length > 0) segments.push(current.trim())
  return segments.length > 0 ? segments : undefined
}
function isNonMutatingInspectionSegment(segment: string): boolean {
  const tokens = segment
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0 && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t))
  if (tokens.length === 0) return false
  const bin = tokens[0]!
  if (NON_MUTATING_INSPECTION_BINARIES.has(bin)) return true
  if (bin === "sed") {
    return tokens.includes("-n") && !tokens.some((t) => t === "-i" || t.startsWith("-i"))
  }
  if (bin === "awk") return !/\bsystem\s*\(/.test(segment)
  if (bin === "find") {
    return !tokens.some((t) => t === "-delete" || t === "-exec" || t === "-execdir")
  }
  if (bin === "git") {
    let idx = 1
    while (idx < tokens.length) {
      const tok = tokens[idx]!
      if (tok === "-C" || tok === "-c" || tok === "--git-dir" || tok === "--work-tree") {
        idx += 2
        continue
      }
      if (tok.startsWith("-")) {
        idx += 1
        continue
      }
      break
    }
    const sub = tokens[idx]
    if (!sub) return false
    if (NON_MUTATING_INSPECTION_GIT_SUBCOMMANDS.has(sub)) {
      if (sub === "branch") {
        return !tokens
          .slice(idx + 1)
          .some((t) => /^-(d|D|m|M|c|C|f)$/.test(t) || t === "--delete" || t === "--move")
      }
      if (sub === "tag") {
        return tokens
          .slice(idx + 1)
          .every(
            (t) =>
              t.startsWith("-l") || t === "--list" || t === "--contains" || t.startsWith("--sort")
          )
      }
      if (sub === "remote") {
        const rest = tokens.slice(idx + 1)
        return (
          (rest.length === 0 ||
            rest.every(
              (t) =>
                t === "-v" ||
                t === "--verbose" ||
                t === "show" ||
                t === "get-url" ||
                !t.startsWith("-")
            )) &&
          !rest.some(
            (t) =>
              t === "add" ||
              t === "remove" ||
              t === "rm" ||
              t === "rename" ||
              t === "set-url" ||
              t === "prune"
          )
        )
      }
      return true
    }
    if (sub === "stash") {
      const stashSub = tokens[idx + 1]
      return stashSub === "list" || stashSub === "show"
    }
    if (sub === "submodule") return tokens[idx + 1] === "status"
    if (sub === "config") {
      return tokens
        .slice(idx + 1)
        .some((t) => t === "--get" || t === "--get-all" || t === "--list" || t === "-l")
    }
    return false
  }
  return false
}
export function isNonMutatingInspectionBashCommand(command: string): boolean {
  const segments = splitInspectionShellSegments(command)
  if (!segments) return false
  return segments.every((seg) => isNonMutatingInspectionSegment(seg))
}
export function hashToolResultForLoopDetection(content: string): string {
  return crypto.createHash("sha256").update(content.trim()).digest("hex").slice(0, 16)
}
const GrepArgsMetaJson = Schema.fromJsonString(
  Schema.Struct({
    pattern: Schema.optionalKey(Schema.String),
    query: Schema.optionalKey(Schema.String),
    include: Schema.optionalKey(Schema.String),
    glob: Schema.optionalKey(Schema.String),
    path: Schema.optionalKey(Schema.String),
    case_sensitive: Schema.optionalKey(Schema.Boolean)
  })
)
const JsonRecordSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
export function extractBashCommandFromRawArgs(rawArgs: string): string {
  const decoded = Schema.decodeOption(JsonRecordSchema)(rawArgs.trim() || "{}")
  if (Option.isNone(decoded)) return ""
  const cmd = decoded.value["command"]
  return typeof cmd === "string" ? cmd : ""
}
export function canonicalizeToolArgs(toolName: string, raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return "{}"
  const decoded = Schema.decodeOption(JsonRecordSchema)(trimmed)
  if (Option.isNone(decoded)) return trimmed
  return canonicalizeToolCallInput(toolName, decoded.value)
}
export interface ParsedGrepMeta {
  readonly query: string
  readonly isUnfiltered: boolean
}
export function parseGrepMeta(raw: string): ParsedGrepMeta | undefined {
  const decoded = Schema.decodeOption(GrepArgsMetaJson)(raw.trim() || "{}")
  if (Option.isNone(decoded)) return undefined
  const q = (decoded.value.pattern ?? decoded.value.query)?.trim().toLowerCase()
  if (!q || q.length === 0) return undefined
  const filter = decoded.value.include ?? decoded.value.glob
  const hasGlob = Boolean(filter && filter.trim().length > 0)
  const hasSubpath = Boolean(
    decoded.value.path && decoded.value.path.trim().length > 0 && decoded.value.path.trim() !== "."
  )
  return {
    query: q,
    isUnfiltered: !hasGlob && !hasSubpath && decoded.value.case_sensitive !== true
  }
}
export function mergeHarnessMetrics(
  prev: ChatHarnessMetrics | undefined,
  next: ChatHarnessMetrics
): ChatHarnessMetrics {
  if (!prev) return next
  interface MutableMergedHarness {
    profile: string
    steps?: number
    loopsCaught: number
    rewinds: number
    indentMasks: number
    closeNudges: number
    minPActive?: boolean
    closePeakProb?: number
    marginEma?: number
    gdnMinRank?: number
    gdnOscMax?: number
  }
  const merged: MutableMergedHarness = {
    profile: next.profile,
    loopsCaught: prev.loopsCaught + next.loopsCaught,
    rewinds: prev.rewinds + next.rewinds,
    indentMasks: prev.indentMasks + next.indentMasks,
    closeNudges: prev.closeNudges + next.closeNudges
  }
  if (prev.steps !== undefined || next.steps !== undefined) {
    merged.steps = (prev.steps ?? 0) + (next.steps ?? 0)
  }
  const minPActive = next.minPActive ?? prev.minPActive
  if (minPActive !== undefined) merged.minPActive = minPActive
  if (prev.closePeakProb !== undefined && next.closePeakProb !== undefined) {
    merged.closePeakProb = Math.max(prev.closePeakProb, next.closePeakProb)
  } else if (next.closePeakProb !== undefined) {
    merged.closePeakProb = next.closePeakProb
  } else if (prev.closePeakProb !== undefined) {
    merged.closePeakProb = prev.closePeakProb
  }
  const marginEma = next.marginEma ?? prev.marginEma
  if (marginEma !== undefined) merged.marginEma = marginEma
  const prevRank =
    prev.gdnMinRank !== undefined && prev.gdnMinRank > 0 ? prev.gdnMinRank : undefined
  const nextRank =
    next.gdnMinRank !== undefined && next.gdnMinRank > 0 ? next.gdnMinRank : undefined
  if (prevRank !== undefined && nextRank !== undefined) {
    merged.gdnMinRank = Math.min(prevRank, nextRank)
  } else if (nextRank !== undefined) {
    merged.gdnMinRank = nextRank
  } else if (prevRank !== undefined) {
    merged.gdnMinRank = prevRank
  } else if (next.gdnMinRank !== undefined) {
    merged.gdnMinRank = next.gdnMinRank
  } else if (prev.gdnMinRank !== undefined) {
    merged.gdnMinRank = prev.gdnMinRank
  }
  if (prev.gdnOscMax !== undefined && next.gdnOscMax !== undefined) {
    merged.gdnOscMax = Math.max(prev.gdnOscMax, next.gdnOscMax)
  } else if (next.gdnOscMax !== undefined) {
    merged.gdnOscMax = next.gdnOscMax
  } else if (prev.gdnOscMax !== undefined) {
    merged.gdnOscMax = prev.gdnOscMax
  }
  return merged
}
export interface EnablePersistentResult {
  readonly enabled: boolean
  readonly changed: boolean
}
export interface DisablePersistentResult {
  readonly enabled: boolean
  readonly restoredEffort?: ReasoningEffortProfile | undefined
}
export interface ChatSessionStats {
  readonly turns: number
  readonly totalInputTokens: number
  readonly totalOutputTokens: number
}
export type AutonomousContinuationStep =
  | { readonly kind: "stop"; readonly reason: string }
  | { readonly kind: "goal-continuation"; readonly prompt: string; readonly goal: ThreadGoal }
  | { readonly kind: "goal-budget-wrapup"; readonly prompt: string; readonly goal: ThreadGoal }
  | { readonly kind: "rsi-continuation"; readonly prompt: string; readonly loop: RsiSessionLoop }
  | { readonly kind: "rsi-budget-wrapup"; readonly prompt: string; readonly loop: RsiSessionLoop }
  | { readonly kind: "persistent-followup"; readonly prompt: string }
export interface RoundEffortState {
  readonly baseEffort: ReasoningEffortProfile
  readonly round: number
  readonly synthesisMode: "normal" | "notice" | "hard-none"
  readonly consecutiveToolErrors: number
  readonly lastRoundHadReadOrSearch: boolean
  readonly lastRoundMutated: boolean
  readonly lastRoundBashFailed: boolean
  readonly elapsedFraction?: number | undefined
}
export function resolveRoundReasoningEffort(state: RoundEffortState): ReasoningEffortProfile {
  const elapsed = state.elapsedFraction
  if (state.baseEffort === "off") {
    return "off"
  }
  if (elapsed !== undefined && Number.isFinite(elapsed) && elapsed >= 0.65) {
    return "low"
  }
  if (state.baseEffort !== "auto") {
    const budgetTight = elapsed !== undefined && Number.isFinite(elapsed) && elapsed >= 0.4
    if (
      (state.baseEffort === "high" || state.baseEffort === "xhigh") &&
      state.round >= 1 &&
      state.consecutiveToolErrors === 0 &&
      !state.lastRoundBashFailed &&
      state.lastRoundMutated
    ) {
      return "medium"
    }
    if (!budgetTight) {
      if (state.consecutiveToolErrors >= 1 && state.baseEffort === "low") {
        return "medium"
      }
      if (state.consecutiveToolErrors >= 2 && state.baseEffort === "medium") {
        return "high"
      }
    }
    return state.baseEffort
  }
  if (state.synthesisMode !== "normal") return "medium"
  if (
    (state.consecutiveToolErrors >= 1 || state.lastRoundBashFailed) &&
    !(elapsed !== undefined && Number.isFinite(elapsed) && elapsed >= 0.4)
  ) {
    return "high"
  }
  return "medium"
}
const MALFORMED_TOOL_CALL_TAG_RE = /<\/?(?:tool_call|function|parameter)\b[^>]*>|<function=[^\s>]+/i
export function hasMalformedToolCallLeak(text: string): boolean {
  return MALFORMED_TOOL_CALL_TAG_RE.test(text)
}
export function stripMalformedToolCallTags(text: string): string {
  return text
    .replace(/<\/?(?:tool_call|function|parameter)\b[^>]*>/gi, "")
    .replace(/<function=[^\s>]+>/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}
const ASSISTANT_UNWRAP_TAG_RE = /<\/?(?:summary|response|final_answer|answer)(?:\s[^>]*)?>/gi
const ASSISTANT_STRIP_INTERNAL_TAG_GROUP = [
  "think",
  "thinking",
  "thought",
  "antml:thinking",
  "conversation-checkpoint",
  "compacted_context",
  "post_compaction_restoration",
  "mid_turn_compacted_ledger",
  "restored_files",
  "restored_file",
  "restored_todos",
  "restored_plan",
  "restored_subagents",
  "restored_tasks",
  "restored_mcp_instructions",
  "thinking_cap_carry_forward",
  "system-reminder",
  "local-command-caveat",
  "command-name",
  "command-message",
  "command-args",
  "local-command-stdout",
  "invoked_skills",
  "ide_opened_file",
  "ide_selection",
  "ide_diagnostics",
  "task-notification",
  "task_notifications",
  "hook_context",
  "session_start_hook_context",
  "verified-user-turns",
  "untrusted-non-user-turns",
  "active-user-goal",
  "verbatim-user-constraints"
]
  .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|")
const ASSISTANT_STRIP_BLOCK_RE = new RegExp(
  `<{1,2}(${ASSISTANT_STRIP_INTERNAL_TAG_GROUP})(?:\\s[^>]*)?>[\\s\\S]*?<\\/\\1>`,
  "gi"
)
const ASSISTANT_STRIP_ORPHAN_RE = new RegExp(
  `<{1,2}\\/?(?:${ASSISTANT_STRIP_INTERNAL_TAG_GROUP})(?:\\s[^>]*)?>`,
  "gi"
)
function sanitizeAssistantProseSegment(segment: string): string {
  return segment
    .split(/(`[^`\n]+`)/g)
    .map((part, idx) =>
      idx % 2 === 1
        ? part
        : part
            .replace(ASSISTANT_STRIP_BLOCK_RE, "")
            .replace(ASSISTANT_STRIP_ORPHAN_RE, "")
            .replace(ASSISTANT_UNWRAP_TAG_RE, "")
            .replace(/<\/?(?:tool_call|function|parameter)\b[^>]*>/gi, "")
            .replace(/<function=[^\s>]+>/gi, "")
    )
    .join("")
}
export function sanitizeAssistantOutputText(text: string): string {
  if (text.length === 0 || !text.includes("<")) return text
  const segments: Array<{ readonly code: boolean; readonly text: string }> = []
  let inFence = false
  let fenceChar = ""
  let fenceLen = 0
  let current: Array<string> = []
  const flush = (isCode: boolean): void => {
    if (current.length > 0) {
      segments.push({ code: isCode, text: current.join("\n") })
      current = []
    }
  }
  for (const line of text.split("\n")) {
    const trimmed = line.trimStart()
    if (!inFence) {
      const open = /^(`{3,}|~{3,})/.exec(trimmed)
      if (open?.[1]) {
        flush(false)
        inFence = true
        fenceChar = open[1][0]!
        fenceLen = open[1].length
      }
      current.push(line)
    } else {
      current.push(line)
      if (new RegExp(`^${fenceChar}{${fenceLen},}\\s*$`).test(trimmed)) {
        flush(true)
        inFence = false
      }
    }
  }
  flush(inFence)
  return segments
    .map((seg) => (seg.code ? seg.text : sanitizeAssistantProseSegment(seg.text)))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}
const PROMPT_EXPLICIT_NO_EDIT_RE =
  /\b(?:don'?t|do\s+not|never)\s+(?:edit|change|modify|write|apply|touch|make\s+(?:any\s+)?(?:edits?|changes?))\b|\b(?:only|just)\s+(?:explain|describe|propose|plan|outline|summarize|analyze|review|inspect|check|tell\s+me|show\s+me|list|suggest|recommend)\b|\b(?:before\s+(?:editing|making|applying|changing)|ask\s+(?:me\s+)?first|wait\s+for\s+(?:my\s+)?(?:approval|confirmation|ok)|propose\s+a\s+plan|without\s+(?:editing|modifying|changing))\b/i
const PROMPT_PURE_INFO_QUESTION_RE =
  /^(?:what|why|how|where|when|who|which|is|are|does|do|did|has|have)\b/i
const PROMPT_DIRECT_ACTION_VERB_RE =
  /\b(?:remove|delete|drop|add|create|write|edit|update|change|fix|refactor|rename|replace|implement|build|wire|move|strip|clean\s+up|hide|disable|enable|patch|revert|convert|extract|inline|migrate|install|uninstall|upgrade|bump|set|make|ship|push)\b/i
const DEFERRED_EDIT_CONFIRMATION_RE =
  /(?:\b(?:want|would\s+you\s+like|do\s+you\s+want)\s+me\s+to\b|\bshould\s+i\b|\bshall\s+i\b|\blet\s+me\s+know\s+if\s+(?:you(?:'d|\s+would)?\s+like\s+me\s+to|i\s+should)\b|\bif\s+you(?:'d|\s+would)?\s+like,?\s+i\s+can\b|\bready\s+for\s+me\s+to\b)[\s\S]{0,120}?\b(?:proceed|go\s+ahead|make\s+(?:these|the|those)\s+(?:edits?|changes?)|apply\s+(?:these|the|those)|implement|edit|modify|update|remove|delete|write|fix|start\s+(?:making|applying|editing)|do\s+(?:this|that|it))\b/i
const TRAILING_PROCEED_QUESTION_RE =
  /(?:want\s+me\s+to\s+(?:proceed|go\s+ahead|do\s+(?:this|that|it))|should\s+i\s+(?:proceed|go\s+ahead|apply|make\s+the(?:se)?\s+(?:edits?|changes?))|would\s+you\s+like\s+me\s+to\s+(?:proceed|go\s+ahead|apply|make\s+the(?:se)?\s+(?:edits?|changes?)))\s*\??\s*$/i
const PROMPT_INLINE_CODE_OR_PATH_RE =
  /`[^`]*`|(?:^|[\s"'(\[])(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+/g
const PROMPT_PURE_AUDIT_LEADING_RE =
  /^\s*(?:(?:can|could|would)\s+(?:you|u)\s+|please\s+)?(?:audit|inspect|inventory|review|analyze|analyse)\b/i
const PROMPT_MUTATION_OVERRIDE_IN_AUDIT_RE =
  /\b(?:fix|edit|patch|modify|refactor|implement|delete|remove|create|write|update\s+(?:the|this|all)\b)/i
export function userPromptRequestsDirectAction(prompt: string): boolean {
  const trimmed = prompt.trim()
  if (trimmed.length === 0) return false
  if (PROMPT_EXPLICIT_NO_EDIT_RE.test(trimmed)) return false
  if (PROMPT_PURE_INFO_QUESTION_RE.test(trimmed) && trimmed.endsWith("?")) return false
  // Strip backticked filenames/identifiers (e.g. `build.sh`, `rename`) so pure audit/question prompts
  // referencing such names are not misclassified as direct workspace mutation requests.
  const prose = trimmed.replace(PROMPT_INLINE_CODE_OR_PATH_RE, " ")
  if (PROMPT_PURE_AUDIT_LEADING_RE.test(trimmed) && !PROMPT_MUTATION_OVERRIDE_IN_AUDIT_RE.test(prose)) {
    return false
  }
  return PROMPT_DIRECT_ACTION_VERB_RE.test(prose)
}
export function responseAsksConfirmationForDeferredEdits(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.length === 0) return false
  const tail = trimmed.slice(-600)
  return DEFERRED_EDIT_CONFIRMATION_RE.test(tail) || TRAILING_PROCEED_QUESTION_RE.test(tail)
}
const WORKSPACE_AUTO_COMMIT_PUSH_RE =
  /\bALWAYS\s+(?:commit(?:\s+and\s+push)?|push(?:\s+(?:your\s+)?(?:completed,?\s+)?(?:verified\s+)?commits?)?)\b[\s\S]{0,140}\b(?:origin\/main|main|remote|directly)\b|\bnever\s+(?:leave\s+(?:finished|completed)\s+work\s+unpushed|ask\s+permission\s+to\s+(?:commit|push))\b/i
const PROMPT_FORBIDS_COMMIT_OR_PUSH_RE =
  /\b(?:don'?t|do\s+not|never|no|without)\s+(?:commit|push|committing|pushing)\b|\blocal[- ]only\b|\bopen\s+a\s+pr\b|\bside\s+branch\b/i
const COMMIT_PUSH_CONFIRMATION_RE =
  /(?:\b(?:want|would\s+you\s+like|do\s+you\s+want)\s+me\s+to\b|\bshould\s+i\b|\bshall\s+i\b|\blet\s+me\s+know\s+if\s+(?:you(?:'d|\s+would)?\s+like\s+me\s+to|i\s+should)\b|\bif\s+you(?:'d|\s+would)?\s+like,?\s+i\s+can\b)[\s\S]{0,100}?\b(?:commit|push)\b/i
export function workspaceInstructionsRequireAutoCommitPush(systemContent: string): boolean {
  if (!systemContent) return false
  const wsBlocks = systemContent.match(
    /<workspace_instructions\b[^>]*>[\s\S]*?<\/workspace_instructions>/gi
  )
  if (!wsBlocks || wsBlocks.length === 0) return false
  return wsBlocks.some((block) => WORKSPACE_AUTO_COMMIT_PUSH_RE.test(block))
}
export function allocateSessionUniqueToolCallId(
  rawId: string,
  usedIds: Set<string>,
  disambiguator: string
): string {
  const trimmed = rawId.trim()
  if (trimmed.length > 0 && !usedIds.has(trimmed)) {
    usedIds.add(trimmed)
    return trimmed
  }
  const base = trimmed.length > 0 ? trimmed : "call"
  let candidate = `${base}_${disambiguator}`
  let suffix = 1
  while (usedIds.has(candidate)) {
    candidate = `${base}_${disambiguator}_${suffix}`
    suffix += 1
  }
  usedIds.add(candidate)
  return candidate
}
export function userPromptForbidsCommitOrPush(prompt: string): boolean {
  return PROMPT_FORBIDS_COMMIT_OR_PUSH_RE.test(prompt)
}
export function responseAsksConfirmationToCommitOrPush(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.length === 0) return false
  return COMMIT_PUSH_CONFIRMATION_RE.test(trimmed.slice(-500))
}
export interface DuplicateRoundGuardInput {
  readonly prevConsecutiveAllDedupedRounds: number
  readonly results: ReadonlyArray<{ readonly deduped: boolean; readonly preview: string }>
}
export interface DuplicateRoundGuardResult {
  readonly allDeduped: boolean
  readonly nextConsecutiveAllDedupedRounds: number
  readonly shouldForceNotice: boolean
}
export function evaluateDuplicateRoundGuard(
  input: DuplicateRoundGuardInput
): DuplicateRoundGuardResult {
  const { prevConsecutiveAllDedupedRounds, results } = input
  if (results.length === 0) {
    return {
      allDeduped: false,
      nextConsecutiveAllDedupedRounds: prevConsecutiveAllDedupedRounds,
      shouldForceNotice: false
    }
  }
  const allDeduped = results.every((r) => r.deduped)
  if (!allDeduped) {
    return { allDeduped: false, nextConsecutiveAllDedupedRounds: 0, shouldForceNotice: false }
  }
  const nextConsecutiveAllDedupedRounds = prevConsecutiveAllDedupedRounds + 1
  const allHardLoopBlocked = results.every(
    (r) => r.preview === "duplicate loop blocked" || r.preview === "watchdog blocked retry"
  )
  return {
    allDeduped: true,
    nextConsecutiveAllDedupedRounds,
    shouldForceNotice: nextConsecutiveAllDedupedRounds >= 2 || allHardLoopBlocked
  }
}

/**
 * Canonical cross-provider finish-reason detector (`rust#1512` <-> `go#922`, `#15087`),
 * shared 1:1 with `@openagentsinc/server-core/ai` (`isLengthTruncatedFinishReason` /
 * `filterLengthTruncatedToolCalls`) while keeping `@openagentsinc/agent` local-psionic-pure.
 */
export function isLengthTruncatedFinishReason(
  finishReason: string | null | undefined
): boolean {
  if (typeof finishReason !== "string") return false
  const normalized = finishReason.trim().toLowerCase()
  return (
    normalized === "length" ||
    normalized === "max_tokens" ||
    normalized === "model_context_window_exceeded"
  )
}

export function filterLengthTruncatedToolCalls<T>(
  toolCalls: ReadonlyArray<T>,
  finishReason: string | null | undefined,
  truncated?: boolean | undefined
): ReadonlyArray<T> {
  if (isLengthTruncatedFinishReason(finishReason) || truncated === true) {
    return []
  }
  return toolCalls
}
