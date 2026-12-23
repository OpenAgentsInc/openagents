/**
 * Isomorphic ATIF-v2.0 & Multi-Harness Conversation Importer (#14334).
 *
 * Converts ATIF-v2.0 (`.atif.jsonl`, `.atif.json`) as well as native session
 * logs from Claude Code (`.jsonl`), Codex CLI (`.jsonl`), Antigravity
 * (`transcript.jsonl`), OpenAgents snapshots/exports (`.json`), and generic
 * `{ messages }` JSON into:
 *   1. Canonical ATIF-v2.0 JSONL (for validation, digesting, secret-gating,
 *      and optional archival in `TraceArchiveStore`), AND
 *   2. Ordered `turnEvents` (`user_message`, `started`, `thinking_delta`,
 *      `tool_call`, `tool_result`, `text_delta`, `usage`, `completed`) ready
 *      to persist into Convex `conversations` + `turnEvents` via
 *      `SessionEventStore` and continue seamlessly in OpenAgents Cloud.
 *
 * Zero `node:*` imports — safe in both browser (`apps/web/src/client`) and
 * server (`apps/web/src/server`).
 */
import {
  ATIF_TRACE_SOURCES,
  normalizeAtifSource,
  parseAndValidateAtif,
  redactAtifContent,
  scanAtifForSecrets,
  type AtifTraceSource,
  type ParsedAtifTrace
} from "./atif-traces.ts"
import type { CloudEventKind, CloudUsage } from "./cloud-wire.ts"
import {
  IMPORT_CONVERSATION_FORMATS,
  ImportConversationFormatSchema,
  type DetectedImportFormat,
  type ImportConversationFormat
} from "./atif-conversation-adapters.ts"

export {
  IMPORT_CONVERSATION_FORMATS,
  ImportConversationFormatSchema,
  type DetectedImportFormat,
  type ImportConversationFormat
}

/** Maximum decoded conversation transcript size accepted by single, batch, and multi-part imports (64 MiB). */
export const MAX_CONVERSATION_IMPORT_BYTES = 64 * 1024 * 1024

/** Max UTF-16 characters per individual turnEvent text / toolArgs field so Convex 1 MiB doc limits are never breached. */
export const MAX_IMPORT_EVENT_TEXT_CHARS = 60_000
export const MAX_IMPORT_TOOL_ARGS_CHARS = 32_000
export const MAX_IMPORT_TURNS = 2_000
export const MAX_IMPORT_EVENTS = 12_000

export interface ImportedTurnEventInput {
  readonly turn: string
  readonly sequence: number
  readonly kind: CloudEventKind
  readonly text: string
  readonly toolId: string
  readonly toolName: string
  readonly toolArgs: string
  readonly diff: string
  readonly failed: boolean
  readonly approvalStatus: "" | "requested" | "approved" | "denied" | "steered"
  readonly compute: "cloud" | "local" | "sandbox"
  readonly model: string
  readonly costMsat: number
  readonly sourceDevice: string
  readonly workspace: string
  readonly usage: CloudUsage | null
  readonly stopReason: string
  readonly createdAtMs: number
}

export interface ImportedConversationPlan {
  readonly detectedFormat: DetectedImportFormat
  readonly source: AtifTraceSource
  readonly title: string
  readonly model: string
  readonly workspace: string
  readonly canonicalAtifJsonl: string
  readonly artifactSha256: string
  readonly stepsDigest: string
  readonly byteLength: number
  readonly redacted: boolean
  readonly importedTurns: number
  readonly importedMessages: number
  readonly stepCount: number
  readonly parsedTrace: ParsedAtifTrace
  readonly events: ReadonlyArray<ImportedTurnEventInput>
}

export interface ConvertConversationImportOptions {
  readonly format?: ImportConversationFormat | undefined
  readonly source?: string | undefined
  readonly title?: string | undefined
  readonly workspace?: string | undefined
  readonly model?: string | undefined
  readonly redact?: boolean | undefined
  readonly nowMs?: number | undefined
}

export type ConvertConversationImportResult =
  | { readonly ok: true; readonly plan: ImportedConversationPlan }
  | {
      readonly ok: false
      readonly status: 400 | 413 | 422
      readonly code: string
      readonly message: string
      readonly rule?: string | undefined
    }

export interface ConversationImportPreview {
  readonly ok: true
  readonly detectedFormat: DetectedImportFormat
  readonly source: AtifTraceSource
  readonly title: string
  readonly model: string
  readonly turnCount: number
  readonly stepCount: number
  readonly messageCount: number
  readonly byteLength: number
}

export type ConversationImportPreviewResult =
  | ConversationImportPreview
  | { readonly ok: false; readonly code: string; readonly message: string }

import {
  asFiniteNumber,
  asNonEmptyString,
  boundText,
  cleanImportedMarkdownText,
  convertAntigravityJsonlToAtif,
  convertClaudeJsonlToAtif,
  convertCodexJsonlToAtif,
  convertOpenAgentsOrMessagesJsonToAtif,
  DETERMINISTIC_FALLBACK_EPOCH_MS,
  detectConversationImportFormat,
  isRecord,
  normalizeFlatAtifJsonlIfNeeded,
  parseJsonSafe,
  parseTimestampMs,
  stringifyUnknown,
  unwrapToolArgs,
  utf8ByteLength,
  type RawAtifObservationResult,
  type RawAtifStep,
  type RawAtifToolCall
} from "./atif-conversation-adapters.ts"
import {
  convertChatGptJsonToAtif,
  convertClaudeExportJsonToAtif,
  convertClineJsonToAtif,
  convertCursorTranscriptToAtif,
  convertGeminiCliJsonToAtif,
  convertGrokJsonlToAtif,
  convertHermesJsonlToAtif,
  defaultSourceForForeignFormat
} from "./atif-foreign-adapters.ts"
export { splitMultiConversationExport, type SplitConversationEntry } from "./atif-foreign-adapters.ts"
export { detectConversationImportFormat } from "./atif-conversation-adapters.ts"

const extractRawAtifStepsFromCanonicalJsonl = (canonicalJsonl: string): Array<RawAtifStep> => {
  const lines = canonicalJsonl.split("\n").filter((l) => l.trim().length > 0)
  const steps: Array<RawAtifStep> = []
  let rootTrajectoryId: string | undefined

  for (let i = 0; i < lines.length; i++) {
    const raw = parseJsonSafe(lines[i]!)
    if (!isRecord(raw)) continue

    // ATIF v2.0 record handling
    if (raw["type"] === "meta" || raw["type"] === "session" || raw["type"] === "extension") {
      continue
    }
    if (raw["type"] === "trajectory") {
      const traj = isRecord(raw["trajectory"]) ? raw["trajectory"] : null
      if (!rootTrajectoryId && !traj?.["parent_trajectory_id"]) {
        rootTrajectoryId = asNonEmptyString(raw["trajectory_id"])
      }
      continue
    }
    if (raw["type"] === "step" && isRecord(raw["step"])) {
      const tid = asNonEmptyString(raw["trajectory_id"])
      if (rootTrajectoryId && tid && tid !== rootTrajectoryId) {
        // Keep root conversation steps linear in Cloud event stream
        continue
      }
      const st = raw["step"]
      const source = st["source"]
      if (source !== "system" && source !== "user" && source !== "agent") continue
      const stepId = asFiniteNumber(st["step_id"]) ?? steps.length + 1
      const timestamp = asNonEmptyString(st["start_time"]) ?? asNonEmptyString(st["end_time"])
      const modelObj = isRecord(st["model"]) ? st["model"] : null
      const modelName = asNonEmptyString(modelObj?.["name"])

      const textParts: Array<string> = []
      const reasoningParts: Array<string> = []
      if (Array.isArray(st["content"])) {
        for (const p of st["content"]) {
          if (!isRecord(p)) continue
          if ((p["type"] === "text" || p["type"] === undefined) && typeof p["text"] === "string") {
            textParts.push(p["text"])
          } else if (p["type"] === "reasoning" || isRecord(p["reasoning"])) {
            const rObj = isRecord(p["reasoning"]) ? p["reasoning"] : null
            if (typeof rObj?.["text"] === "string" && rObj["text"].length > 0) {
              reasoningParts.push(rObj["text"])
            }
          }
        }
      }
      const message = textParts.join("\n")
      const reasoning = reasoningParts.length > 0 ? reasoningParts.join("\n") : undefined

      const toolCalls: Array<RawAtifToolCall> = []
      const obsResults: Array<RawAtifObservationResult> = []
      if (Array.isArray(st["actions"])) {
        for (let t = 0; t < st["actions"].length; t++) {
          const act = st["actions"][t]
          if (!isRecord(act)) continue
          const actionId = asNonEmptyString(act["action_id"]) ?? `call_${stepId}_${t + 1}`
          const fnName = asNonEmptyString(act["name"]) ?? "tool"
          if (act["type"] !== "internal") {
            toolCalls.push({
              tool_call_id: actionId,
              function_name: fnName,
              arguments: act["arguments"] ?? {}
            })
          }
          if (Array.isArray(act["output"]) || act["errored"] === true) {
            const outStr = Array.isArray(act["output"])
              ? act["output"]
                  .map((o) =>
                    isRecord(o) && typeof o["text"] === "string"
                      ? o["text"]
                      : stringifyUnknown(o)
                  )
                  .join("\n")
              : ""
            const isErr = act["errored"] === true || isRecord(act["error"])
            obsResults.push({
              source_call_id: actionId,
              content: outStr,
              ...(isErr ? { is_error: true } : {})
            })
          }
        }
      }

      const metricsObj = isRecord(st["metrics"]) ? st["metrics"] : null
      const inTok = asFiniteNumber(metricsObj?.["input_tokens"])
      const outTok = asFiniteNumber(metricsObj?.["output_tokens"])
      const cacheRead = asFiniteNumber(metricsObj?.["cache_read_tokens"])
      const cacheWrite = asFiniteNumber(metricsObj?.["cache_write_tokens"])
      const reasTok = asFiniteNumber(metricsObj?.["reasoning_tokens"])
      const costUsd = asFiniteNumber(metricsObj?.["cost_usd"])
      const metrics =
        inTok !== undefined ||
        outTok !== undefined ||
        cacheRead !== undefined ||
        cacheWrite !== undefined ||
        reasTok !== undefined ||
        costUsd !== undefined
          ? {
              ...(inTok !== undefined ? { prompt_tokens: inTok } : {}),
              ...(outTok !== undefined ? { completion_tokens: outTok } : {}),
              ...(cacheRead !== undefined ? { cached_tokens: cacheRead } : {}),
              ...(cacheWrite !== undefined ? { cache_write_tokens: cacheWrite } : {}),
              ...(reasTok !== undefined ? { reasoning_tokens: reasTok } : {}),
              ...(costUsd !== undefined ? { cost_usd: costUsd } : {})
            }
          : undefined

      steps.push({
        step_id: Math.floor(stepId),
        ...(timestamp ? { timestamp } : {}),
        source,
        ...(modelName ? { model_name: modelName } : {}),
        message,
        ...(reasoning ? { reasoning_content: reasoning } : {}),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        ...(obsResults.length > 0 ? { observation: { results: obsResults } } : {}),
        ...(metrics ? { metrics } : {})
      })
      continue
    }

    // Legacy record-enveloped v1 fallback
    if (raw["record"] === "end" || raw["record"] === "session" || raw["record"] === "header") continue
    const obj = raw["record"] === "step" && isRecord(raw["step"]) ? raw["step"] : raw
    const source = obj["source"]
    if (source !== "system" && source !== "user" && source !== "agent") continue
    const stepId = asFiniteNumber(obj["step_id"]) ?? steps.length + 1
    const rawMsg = obj["message"]
    const message = typeof rawMsg === "string" ? rawMsg : stringifyUnknown(rawMsg)
    const timestamp = asNonEmptyString(obj["timestamp"])
    const modelName = asNonEmptyString(obj["model_name"])
    const reasoning = typeof obj["reasoning_content"] === "string" ? obj["reasoning_content"] : undefined

    const toolCalls: Array<RawAtifToolCall> = []
    if (Array.isArray(obj["tool_calls"])) {
      for (let t = 0; t < obj["tool_calls"].length; t++) {
        const tc = obj["tool_calls"][t]
        if (!isRecord(tc)) continue
        const fname = asNonEmptyString(tc["function_name"]) ?? asNonEmptyString(tc["name"])
        if (!fname) continue
        const id = asNonEmptyString(tc["tool_call_id"]) ?? `call_${stepId}_${t + 1}`
        toolCalls.push({
          tool_call_id: id,
          function_name: fname,
          arguments: tc["arguments"] ?? tc["input"] ?? {}
        })
      }
    }

    const obsResults: Array<RawAtifObservationResult> = []
    if (isRecord(obj["observation"]) && Array.isArray(obj["observation"]["results"])) {
      for (const res of obj["observation"]["results"]) {
        if (!isRecord(res)) continue
        const sourceCallId = asNonEmptyString(res["source_call_id"])
        const content = typeof res["content"] === "string" ? res["content"] : stringifyUnknown(res["content"])
        const extraObj = isRecord(res["extra"]) ? res["extra"] : null
        const isErr =
          res["is_error"] === true ||
          res["failed"] === true ||
          extraObj?.["is_error"] === true ||
          (typeof res["exit_code"] === "number" && res["exit_code"] !== 0)
        obsResults.push({
          ...(sourceCallId ? { source_call_id: sourceCallId } : {}),
          content,
          ...(isErr ? { is_error: true } : {})
        })
      }
    }

    const metricsObj = isRecord(obj["metrics"]) ? obj["metrics"] : null
    const metrics = metricsObj
      ? {
          ...(asFiniteNumber(metricsObj["prompt_tokens"]) !== undefined
            ? { prompt_tokens: asFiniteNumber(metricsObj["prompt_tokens"]) }
            : {}),
          ...(asFiniteNumber(metricsObj["completion_tokens"]) !== undefined
            ? { completion_tokens: asFiniteNumber(metricsObj["completion_tokens"]) }
            : {}),
          ...(asFiniteNumber(metricsObj["cached_tokens"]) !== undefined
            ? { cached_tokens: asFiniteNumber(metricsObj["cached_tokens"]) }
            : {}),
          ...(asFiniteNumber(metricsObj["cost_usd"]) !== undefined
            ? { cost_usd: asFiniteNumber(metricsObj["cost_usd"]) }
            : {})
        }
      : undefined

    steps.push({
      step_id: Math.floor(stepId),
      ...(timestamp ? { timestamp } : {}),
      source,
      ...(modelName ? { model_name: modelName } : {}),
      message,
      ...(reasoning ? { reasoning_content: reasoning } : {}),
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      ...(obsResults.length > 0 ? { observation: { results: obsResults } } : {}),
      ...(metrics ? { metrics } : {})
    })
  }
  return steps
}

const pickStringField = (rec: Record<string, unknown>, keys: ReadonlyArray<string>): string | undefined => {
  for (const k of keys) {
    const v = rec[k]
    if (typeof v === "string" && v.trim().length > 0) return v.trim()
  }
  return undefined
}

const formatToolArgsForCloudEvent = (toolName: string, args: unknown): string => {
  const lower = toolName.trim().toLowerCase()
  const unwrapped = unwrapToolArgs(args)
  if (isRecord(unwrapped)) {
    const filePath = pickStringField(unwrapped, ["Path", "path", "file_path", "TargetFile", "AbsolutePath"])
    if ((lower === "read" || lower === "view") && filePath) {
      return boundText(filePath, MAX_IMPORT_TOOL_ARGS_CHARS)
    }
    if ((lower === "read_file" || lower === "view_file") && filePath) {
      return boundText(`Read ${filePath}`, MAX_IMPORT_TOOL_ARGS_CHARS)
    }
    if (
      (lower === "edit" ||
        lower === "edit_file" ||
        lower === "replace_file_content" ||
        lower === "multi_replace_file_content" ||
        lower === "str_replace_editor") &&
      filePath
    ) {
      return boundText(`Edit ${filePath}`, MAX_IMPORT_TOOL_ARGS_CHARS)
    }
    if ((lower === "write" || lower === "write_file" || lower === "write_to_file") && filePath) {
      return boundText(`Write ${filePath}`, MAX_IMPORT_TOOL_ARGS_CHARS)
    }
    if (
      lower === "shell" ||
      lower === "bash" ||
      lower === "exec" ||
      lower === "exec_command" ||
      lower === "run_command"
    ) {
      const cmd = pickStringField(unwrapped, ["CommandLine", "command", "cmd", "toolSummary"])
      if (cmd) return boundText(cmd, MAX_IMPORT_TOOL_ARGS_CHARS)
    }
    if (lower === "search_web" || lower === "web_search" || lower === "websearch") {
      const q = pickStringField(unwrapped, ["query", "Query", "q"])
      if (q) return boundText(`WebSearch ${q}`, MAX_IMPORT_TOOL_ARGS_CHARS)
    }
    if (lower === "read_url_content" || lower === "web_fetch" || lower === "webfetch" || lower === "fetch_url") {
      const u = pickStringField(unwrapped, ["Url", "url"])
      if (u) return boundText(`WebFetch ${u}`, MAX_IMPORT_TOOL_ARGS_CHARS)
    }
    if (lower === "grep" || lower === "grep_search" || lower === "ripgrep") {
      const pat = pickStringField(unwrapped, ["Query", "pattern", "query"])
      if (pat) return boundText(`Grep ${pat}`, MAX_IMPORT_TOOL_ARGS_CHARS)
    }
    if (lower === "glob" || lower === "find_by_name" || lower === "list_dir") {
      const pat = pickStringField(unwrapped, ["Pattern", "pattern", "SearchDirectory", "DirectoryPath", "path"])
      if (pat) return boundText(`Glob ${pat}`, MAX_IMPORT_TOOL_ARGS_CHARS)
    }
    if (lower === "invoke_subagent" || lower === "task" || lower === "agent") {
      const role = pickStringField(unwrapped, ["Role", "subagent_type", "TypeName", "agent"])
      const desc = pickStringField(unwrapped, ["description", "Prompt"])
      const label = role
        ? desc
          ? `${role}: ${desc.split(/\r?\n/)[0]!.slice(0, 100)}`
          : role
        : (desc?.split(/\r?\n/)[0]!.slice(0, 120) ?? "")
      if (label.length > 0) return boundText(`subagent ${label}`, MAX_IMPORT_TOOL_ARGS_CHARS)
    }
  }
  return boundText(stringifyUnknown(unwrapped), MAX_IMPORT_TOOL_ARGS_CHARS)
}

const MAX_IMPORT_DIFF_CHARS = 24_000

const EDIT_DIFF_TOOLS = new Set([
  "edit",
  "edit_file",
  "replace_file_content",
  "multi_replace_file_content",
  "str_replace_editor"
])

const WRITE_DIFF_TOOLS = new Set(["write", "write_file", "write_to_file"])

const splitLinesNormalized = (text: string): ReadonlyArray<string> =>
  text.length === 0 ? [] : text.replace(/\r\n/g, "\n").split("\n")

const buildUnifiedDiffHunksFromPair = (
  oldText: string,
  newText: string,
  baseStartLine: number,
  contextRadius = 3
): string => {
  const oldLines = splitLinesNormalized(oldText)
  const newLines = splitLinesNormalized(newText)
  if (oldLines.length === 0 && newLines.length === 0) return ""

  // Trim identical leading/trailing lines while preserving up to `contextRadius` lines of context.
  let prefix = 0
  const minLen = Math.min(oldLines.length, newLines.length)
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1
  }
  if (prefix === oldLines.length && prefix === newLines.length) return ""

  const leadCtxStart = Math.max(0, prefix - contextRadius)
  const trailCtxEndOld = Math.min(oldLines.length, oldLines.length - suffix + contextRadius)
  const trailCtxEndNew = Math.min(newLines.length, newLines.length - suffix + contextRadius)

  const midOld = oldLines.slice(prefix, oldLines.length - suffix)
  const midNew = newLines.slice(prefix, newLines.length - suffix)

  type DiffOp = { readonly kind: "ctx" | "del" | "add"; readonly line: string }
  const ops: Array<DiffOp> = []
  for (let i = leadCtxStart; i < prefix; i += 1) {
    ops.push({ kind: "ctx", line: oldLines[i]! })
  }

  // Exact LCS line diff for reasonable middle spans; direct del/add hunk for massive rewrites.
  if (midOld.length > 0 && midNew.length > 0 && midOld.length * midNew.length <= 200_000) {
    const m = midOld.length
    const n = midNew.length
    const dp = new Int32Array((m + 1) * (n + 1))
    const stride = n + 1
    for (let i = m - 1; i >= 0; i -= 1) {
      const a = midOld[i]!
      const row = i * stride
      const nextRow = (i + 1) * stride
      for (let j = n - 1; j >= 0; j -= 1) {
        if (a === midNew[j]) {
          dp[row + j] = dp[nextRow + j + 1]! + 1
        } else {
          const down = dp[nextRow + j]!
          const right = dp[row + j + 1]!
          dp[row + j] = down >= right ? down : right
        }
      }
    }
    let i = 0
    let j = 0
    while (i < m && j < n) {
      if (midOld[i] === midNew[j]) {
        ops.push({ kind: "ctx", line: midOld[i]! })
        i += 1
        j += 1
      } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + j + 1]!) {
        ops.push({ kind: "del", line: midOld[i]! })
        i += 1
      } else {
        ops.push({ kind: "add", line: midNew[j]! })
        j += 1
      }
    }
    while (i < m) {
      ops.push({ kind: "del", line: midOld[i]! })
      i += 1
    }
    while (j < n) {
      ops.push({ kind: "add", line: midNew[j]! })
      j += 1
    }
  } else {
    for (const line of midOld) ops.push({ kind: "del", line })
    for (const line of midNew) ops.push({ kind: "add", line })
  }

  for (let i = oldLines.length - suffix; i < trailCtxEndOld; i += 1) {
    ops.push({ kind: "ctx", line: oldLines[i]! })
  }

  const oldStart = Math.max(1, baseStartLine + leadCtxStart)
  const oldCount = trailCtxEndOld - leadCtxStart
  const newStart = Math.max(1, baseStartLine + leadCtxStart)
  const newCount = trailCtxEndNew - leadCtxStart

  const out: Array<string> = [`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`]
  for (const op of ops) {
    const prefixChar = op.kind === "add" ? "+" : op.kind === "del" ? "-" : " "
    out.push(`${prefixChar}${op.line}`)
  }
  return out.join("\n")
}

const parseStartLineFromObservation = (obsText?: string): number => {
  if (!obsText) return 1
  const match = /\bstarting at line\s+(\d+)\b/i.exec(obsText)
  if (!match) return 1
  const parsed = Number.parseInt(match[1]!, 10)
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1
}

const extractUnifiedDiffFromToolCall = (
  toolName: string,
  args: unknown,
  obsText?: string
): string => {
  const lower = toolName.trim().toLowerCase()
  const unwrapped = unwrapToolArgs(args)
  if (!isRecord(unwrapped)) return ""

  if (lower === "apply_patch") {
    const rawPatch = pickStringField(unwrapped, ["patch", "input", "diff"])
    return rawPatch ? boundText(rawPatch, MAX_IMPORT_DIFF_CHARS) : ""
  }

  if (WRITE_DIFF_TOOLS.has(lower)) {
    const content =
      typeof unwrapped["Content"] === "string"
        ? unwrapped["Content"]
        : typeof unwrapped["content"] === "string"
          ? unwrapped["content"]
          : typeof unwrapped["CodeContent"] === "string"
            ? unwrapped["CodeContent"]
            : undefined
    if (content === undefined || content.length === 0) return ""
    const lines = splitLinesNormalized(content)
    const patch = [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((l) => `+${l}`)].join("\n")
    return boundText(patch, MAX_IMPORT_DIFF_CHARS)
  }

  if (EDIT_DIFF_TOOLS.has(lower)) {
    const startLineFromArgs = asFiniteNumber(unwrapped["StartLine"])
    const baseStartLine =
      startLineFromArgs !== undefined && startLineFromArgs >= 1
        ? Math.floor(startLineFromArgs)
        : parseStartLineFromObservation(obsText)

    const pairs: Array<{ readonly oldStr: string; readonly newStr: string; readonly startLine: number }> = []
    const multi = unwrapped["Edits"] ?? unwrapped["edits"] ?? unwrapped["ReplacementChunks"]
    if (Array.isArray(multi)) {
      for (const entry of multi) {
        if (!isRecord(entry)) continue
        const oldStr =
          typeof entry["Target"] === "string"
            ? entry["Target"]
            : typeof entry["old_string"] === "string"
              ? entry["old_string"]
              : typeof entry["oldString"] === "string"
                ? entry["oldString"]
                : typeof entry["TargetContent"] === "string"
                  ? entry["TargetContent"]
                  : undefined
        const newStr =
          typeof entry["Replacement"] === "string"
            ? entry["Replacement"]
            : typeof entry["new_string"] === "string"
              ? entry["new_string"]
              : typeof entry["newString"] === "string"
                ? entry["newString"]
                : typeof entry["ReplacementContent"] === "string"
                  ? entry["ReplacementContent"]
                  : undefined
        if (oldStr !== undefined && newStr !== undefined && oldStr !== newStr) {
          const entryStart = asFiniteNumber(entry["StartLine"])
          pairs.push({
            oldStr,
            newStr,
            startLine: entryStart !== undefined && entryStart >= 1 ? Math.floor(entryStart) : baseStartLine
          })
        }
      }
    } else {
      const oldStr =
        typeof unwrapped["Target"] === "string"
          ? unwrapped["Target"]
          : typeof unwrapped["old_string"] === "string"
            ? unwrapped["old_string"]
            : typeof unwrapped["oldString"] === "string"
              ? unwrapped["oldString"]
              : typeof unwrapped["TargetContent"] === "string"
                ? unwrapped["TargetContent"]
                : undefined
      const newStr =
        typeof unwrapped["Replacement"] === "string"
          ? unwrapped["Replacement"]
          : typeof unwrapped["new_string"] === "string"
            ? unwrapped["new_string"]
            : typeof unwrapped["newString"] === "string"
              ? unwrapped["newString"]
              : typeof unwrapped["ReplacementContent"] === "string"
                ? unwrapped["ReplacementContent"]
                : undefined
      if (oldStr !== undefined && newStr !== undefined && oldStr !== newStr) {
        pairs.push({ oldStr, newStr, startLine: baseStartLine })
      }
    }

    if (pairs.length === 0) return ""
    const hunks = pairs
      .map((p) => buildUnifiedDiffHunksFromPair(p.oldStr, p.newStr, p.startLine))
      .filter((h) => h.length > 0)
    if (hunks.length === 0) return ""
    return boundText(hunks.join("\n"), MAX_IMPORT_DIFF_CHARS)
  }

  return ""
}

const isObservationError = (obs: RawAtifObservationResult): boolean => {
  if (obs.is_error === true) return true
  const trimmed = obs.content.trimStart()
  return (
    trimmed.startsWith("Error:") ||
    trimmed.startsWith("error:") ||
    trimmed.startsWith("EXIT_CODE:") ||
    /\bexit code [1-9]\d*\b/i.test(trimmed.slice(0, 200))
  )
}

const mapAtifStepsToCloudEvents = (opts: {
  readonly steps: ReadonlyArray<RawAtifStep>
  readonly source: AtifTraceSource
  readonly workspace: string
  readonly defaultModel: string
  readonly nowMs: number
}): {
  readonly events: ReadonlyArray<ImportedTurnEventInput>
  readonly importedTurns: number
  readonly importedMessages: number
} => {
  const events: Array<ImportedTurnEventInput> = []
  const sourceDevice = `import:${opts.source}`
  let turnOrdinal = 0
  let currentTurnId = ""
  let currentTurnHasAssistant = false
  let currentTurnModel = opts.defaultModel
  let currentTurnTsMs = opts.nowMs
  let importedMessages = 0

  const pushEvent = (ev: Omit<ImportedTurnEventInput, "sequence">) => {
    if (events.length >= MAX_IMPORT_EVENTS) return
    events.push({
      ...ev,
      sequence: events.length + 1
    })
  }

  const closeCurrentTurn = (endTsMs: number) => {
    if (currentTurnId.length === 0) return
    pushEvent({
      turn: currentTurnId,
      kind: "completed",
      text: "",
      toolId: "",
      toolName: "",
      toolArgs: "",
      diff: "",
      failed: false,
      approvalStatus: "",
      compute: "cloud",
      model: currentTurnModel,
      costMsat: 0,
      sourceDevice,
      workspace: opts.workspace,
      usage: null,
      stopReason: "end_turn",
      createdAtMs: endTsMs
    })
    currentTurnId = ""
    currentTurnHasAssistant = false
  }

  const startTurn = (userText: string, tsMs: number) => {
    if (turnOrdinal >= MAX_IMPORT_TURNS) return
    turnOrdinal += 1
    currentTurnId = `turn_imp_${String(turnOrdinal).padStart(4, "0")}`
    currentTurnHasAssistant = false
    currentTurnTsMs = tsMs
    importedMessages += 1
    pushEvent({
      turn: currentTurnId,
      kind: "user_message",
      text: boundText(userText, MAX_IMPORT_EVENT_TEXT_CHARS),
      toolId: "",
      toolName: "",
      toolArgs: "",
      diff: "",
      failed: false,
      approvalStatus: "",
      compute: "cloud",
      model: currentTurnModel,
      costMsat: 0,
      sourceDevice,
      workspace: opts.workspace,
      usage: null,
      stopReason: "imported",
      createdAtMs: tsMs
    })
  }

  const ensureAssistantStarted = (stepModel: string, tsMs: number) => {
    if (currentTurnId.length === 0) {
      startTurn("Imported conversation context", tsMs)
    }
    if (!currentTurnHasAssistant) {
      currentTurnHasAssistant = true
      importedMessages += 1
      pushEvent({
        turn: currentTurnId,
        kind: "started",
        text: "",
        toolId: "",
        toolName: "",
        toolArgs: "",
        diff: "",
        failed: false,
        approvalStatus: "",
        compute: "cloud",
        model: stepModel,
        costMsat: 0,
        sourceDevice,
        workspace: opts.workspace,
        usage: null,
        stopReason: "imported",
        createdAtMs: tsMs
      })
    }
  }

  for (let i = 0; i < opts.steps.length; i++) {
    const step = opts.steps[i]!
    const tsMs = parseTimestampMs(step.timestamp, currentTurnTsMs + 100)
    currentTurnTsMs = tsMs
    const stepModel = step.model_name && step.model_name.length > 0 ? step.model_name : currentTurnModel
    if (stepModel.length > 0) currentTurnModel = stepModel

    if (step.source === "user") {
      closeCurrentTurn(tsMs)
      const userText = step.message.trim().length > 0 ? step.message : "(empty user message)"
      startTurn(userText, tsMs)
      continue
    }

    if (step.source === "system") {
      if (currentTurnId.length === 0 && step.message.trim().length > 0) {
        startTurn(`[System context]\n${step.message}`, tsMs)
      }
      continue
    }

    // step.source === "agent"
    ensureAssistantStarted(stepModel, tsMs)

    if (step.reasoning_content && step.reasoning_content.trim().length > 0) {
      pushEvent({
        turn: currentTurnId,
        kind: "thinking_delta",
        text: boundText(step.reasoning_content, MAX_IMPORT_EVENT_TEXT_CHARS),
        toolId: "",
        toolName: "",
        toolArgs: "",
        diff: "",
        failed: false,
        approvalStatus: "",
        compute: "cloud",
        model: stepModel,
        costMsat: 0,
        sourceDevice,
        workspace: opts.workspace,
        usage: null,
        stopReason: "",
        createdAtMs: tsMs
      })
    }

    const obsByCallId = new Map<string, RawAtifObservationResult>()
    const unmatchedObs: Array<RawAtifObservationResult> = []
    for (const obs of step.observation?.results ?? []) {
      if (obs.source_call_id && !obsByCallId.has(obs.source_call_id)) {
        obsByCallId.set(obs.source_call_id, obs)
      } else {
        unmatchedObs.push(obs)
      }
    }

    for (const tc of step.tool_calls ?? []) {
      const formattedArgs = formatToolArgsForCloudEvent(tc.function_name, tc.arguments)
      const matched = obsByCallId.get(tc.tool_call_id)
      const synthesizedDiff = extractUnifiedDiffFromToolCall(
        tc.function_name,
        tc.arguments,
        matched?.content
      )
      pushEvent({
        turn: currentTurnId,
        kind: "tool_call",
        text: "",
        toolId: tc.tool_call_id,
        toolName: tc.function_name,
        toolArgs: formattedArgs,
        diff: synthesizedDiff,
        failed: false,
        approvalStatus: "",
        compute: "cloud",
        model: stepModel,
        costMsat: 0,
        sourceDevice,
        workspace: opts.workspace,
        usage: null,
        stopReason: "",
        createdAtMs: tsMs
      })

      if (matched) {
        obsByCallId.delete(tc.tool_call_id)
        const failed = isObservationError(matched)
        pushEvent({
          turn: currentTurnId,
          kind: "tool_result",
          text: boundText(matched.content, MAX_IMPORT_EVENT_TEXT_CHARS),
          toolId: tc.tool_call_id,
          toolName: tc.function_name,
          toolArgs: formattedArgs,
          diff: synthesizedDiff,
          failed,
          approvalStatus: "",
          compute: "cloud",
          model: stepModel,
          costMsat: 0,
          sourceDevice,
          workspace: opts.workspace,
          usage: null,
          stopReason: failed ? "1" : "0",
          createdAtMs: tsMs
        })
      } else {
        // Settle tool entry cleanly so imported tools are never left spinning in UI
        pushEvent({
          turn: currentTurnId,
          kind: "tool_result",
          text: "",
          toolId: tc.tool_call_id,
          toolName: tc.function_name,
          toolArgs: formattedArgs,
          diff: synthesizedDiff,
          failed: false,
          approvalStatus: "",
          compute: "cloud",
          model: stepModel,
          costMsat: 0,
          sourceDevice,
          workspace: opts.workspace,
          usage: null,
          stopReason: "0",
          createdAtMs: tsMs
        })
      }
    }

    for (const obs of [...obsByCallId.values(), ...unmatchedObs]) {
      const failed = isObservationError(obs)
      pushEvent({
        turn: currentTurnId,
        kind: "tool_result",
        text: boundText(obs.content, MAX_IMPORT_EVENT_TEXT_CHARS),
        toolId: obs.source_call_id ?? "",
        toolName: "tool",
        toolArgs: "",
        diff: "",
        failed,
        approvalStatus: "",
        compute: "cloud",
        model: stepModel,
        costMsat: 0,
        sourceDevice,
        workspace: opts.workspace,
        usage: null,
        stopReason: failed ? "1" : "0",
        createdAtMs: tsMs
      })
    }

    if (step.message.length > 0) {
      pushEvent({
        turn: currentTurnId,
        kind: "text_delta",
        text: boundText(cleanImportedMarkdownText(step.message), MAX_IMPORT_EVENT_TEXT_CHARS),
        toolId: "",
        toolName: "",
        toolArgs: "",
        diff: "",
        failed: false,
        approvalStatus: "",
        compute: "cloud",
        model: stepModel,
        costMsat: 0,
        sourceDevice,
        workspace: opts.workspace,
        usage: null,
        stopReason: "",
        createdAtMs: tsMs
      })
    }

    if (step.metrics) {
      const input = Math.max(0, Math.floor(step.metrics.prompt_tokens ?? 0))
      const output = Math.max(0, Math.floor(step.metrics.completion_tokens ?? 0))
      const cacheRead = Math.max(0, Math.floor(step.metrics.cached_tokens ?? 0))
      const cacheWrite = Math.max(0, Math.floor(step.metrics.cache_write_tokens ?? 0))
      const reasoning = Math.max(0, Math.floor(step.metrics.reasoning_tokens ?? 0))
      const costUsdMicros =
        step.metrics.cost_usd !== undefined
          ? Math.max(0, Math.round(step.metrics.cost_usd * 1_000_000))
          : undefined
      if (input > 0 || output > 0 || cacheRead > 0 || cacheWrite > 0 || (costUsdMicros ?? 0) > 0) {
        pushEvent({
          turn: currentTurnId,
          kind: "usage",
          text: "",
          toolId: "",
          toolName: "",
          toolArgs: "",
          diff: "",
          failed: false,
          approvalStatus: "",
          compute: "cloud",
          model: stepModel,
          costMsat: 0,
          sourceDevice,
          workspace: opts.workspace,
          usage: {
            input,
            output,
            cacheRead,
            cacheWrite,
            reasoning,
            ...(costUsdMicros !== undefined ? { costUsdMicros } : {})
          },
          stopReason: "",
          createdAtMs: tsMs
        })
      }
    }
  }

  closeCurrentTurn(currentTurnTsMs + 1)

  return {
    events,
    importedTurns: turnOrdinal,
    importedMessages
  }
}

/**
 * Full conversion pipeline:
 *  raw input (ATIF-v2.0 or native harness log)
 *   → format detection
 *   → secret redaction (ON by default) or fail-closed secret scan
 *   → canonical ATIF-v2.0 validation & digesting
 *   → ordered Convex `turnEvents` ready for persistence & cloud continuation.
 */
export const convertConversationImport = (
  rawText: string,
  opts: ConvertConversationImportOptions = {}
): ConvertConversationImportResult => {
  const byteLength = utf8ByteLength(rawText)
  if (byteLength === 0 || rawText.trim().length === 0) {
    return {
      ok: false,
      status: 400,
      code: "empty_payload",
      message: "Import payload is empty."
    }
  }
  if (byteLength > MAX_CONVERSATION_IMPORT_BYTES) {
    return {
      ok: false,
      status: 413,
      code: "payload_too_large",
      message: `Import payload (${byteLength} bytes) exceeds 64 MiB limit.`
    }
  }

  const nowMs = opts.nowMs ?? Date.now()
  const atifFallbackMs = opts.nowMs ?? DETERMINISTIC_FALLBACK_EPOCH_MS
  const redact = opts.redact !== false
  const requestedFormat = opts.format ?? "auto"
  const detectedFormat: DetectedImportFormat | null =
    requestedFormat === "auto" ? detectConversationImportFormat(rawText) : requestedFormat

  if (!detectedFormat) {
    return {
      ok: false,
      status: 400,
      code: "unsupported_format",
      message:
        "Could not recognize conversation format. Supported: ATIF-v2.0 (.atif.jsonl / .atif-e.jsonl), ATIF-v1.x (.atif.json), Claude Code (.jsonl), Claude Desktop/Claude.ai (.json), ChatGPT (conversations.json), Codex (.jsonl), Hermes (.jsonl), Grok Build (updates.jsonl), Gemini CLI (.json), Cursor (.jsonl/.json), Cline (.json), Antigravity (transcript.jsonl), OpenAgents (.json), or { messages } JSON."
    }
  }

  // Apply redaction BEFORE parsing/converting when redact=true so secrets are scrubbed across all formats;
  // when redact=false, run fail-closed secret tripwire immediately.
  const preparedText = redact ? redactAtifContent(rawText) : rawText
  if (!redact) {
    const tripwire = scanAtifForSecrets(preparedText)
    if (!tripwire.ok) {
      return {
        ok: false,
        status: 422,
        code: "secret_detected",
        rule: tripwire.rule,
        message: `Unredacted secret detected (${tripwire.rule}). Re-run with redaction enabled.`
      }
    }
  }

  let atifInput: string | null = null
  let defaultSource: AtifTraceSource = "custom"

  switch (detectedFormat) {
    case "atif_jsonl":
      atifInput = normalizeFlatAtifJsonlIfNeeded(preparedText, atifFallbackMs)
      defaultSource = "custom"
      break
    case "atif_json":
      atifInput = preparedText
      defaultSource = "custom"
      break
    case "claude_jsonl":
      atifInput = convertClaudeJsonlToAtif(preparedText, atifFallbackMs)
      defaultSource = "claude"
      break
    case "claude_export_json":
      atifInput = convertClaudeExportJsonToAtif(preparedText, atifFallbackMs)
      defaultSource = "claude"
      break
    case "codex_jsonl":
      atifInput = convertCodexJsonlToAtif(preparedText, atifFallbackMs)
      defaultSource = "codex"
      break
    case "chatgpt_json":
      atifInput = convertChatGptJsonToAtif(preparedText, atifFallbackMs)
      defaultSource = defaultSourceForForeignFormat(detectedFormat)
      break
    case "hermes_jsonl":
      atifInput = convertHermesJsonlToAtif(preparedText, atifFallbackMs)
      defaultSource = defaultSourceForForeignFormat(detectedFormat)
      break
    case "grok_jsonl":
      atifInput = convertGrokJsonlToAtif(preparedText, atifFallbackMs)
      defaultSource = defaultSourceForForeignFormat(detectedFormat)
      break
    case "gemini_cli_json":
      atifInput = convertGeminiCliJsonToAtif(preparedText, atifFallbackMs)
      defaultSource = defaultSourceForForeignFormat(detectedFormat)
      break
    case "cursor_jsonl":
      atifInput = convertCursorTranscriptToAtif(preparedText, atifFallbackMs)
      defaultSource = defaultSourceForForeignFormat(detectedFormat)
      break
    case "cline_json":
      atifInput = convertClineJsonToAtif(preparedText, atifFallbackMs)
      defaultSource = defaultSourceForForeignFormat(detectedFormat)
      break
    case "antigravity_jsonl":
      atifInput = convertAntigravityJsonlToAtif(preparedText, atifFallbackMs)
      defaultSource = "antigravity"
      break
    case "openagents_json":
    case "messages_json":
      atifInput = convertOpenAgentsOrMessagesJsonToAtif(preparedText, detectedFormat, atifFallbackMs)
      defaultSource = detectedFormat === "openagents_json" ? "openagents" : "custom"
      break
  }

  if (!atifInput) {
    return {
      ok: false,
      status: 400,
      code: "no_messages_found",
      message: `Parsed ${detectedFormat} input but found zero conversation steps.`
    }
  }

  const explicitSource =
    opts.source && (ATIF_TRACE_SOURCES as ReadonlyArray<string>).includes(opts.source.trim().toLowerCase())
      ? normalizeAtifSource(opts.source)
      : defaultSource === "custom"
        ? undefined
        : defaultSource

  const headerFirstLine = atifInput.split("\n")[0] ?? ""
  const headerParsed = parseJsonSafe(headerFirstLine)
  const headerSession = isRecord(headerParsed) && isRecord(headerParsed["session"]) ? headerParsed["session"] : headerParsed
  const headerExtra = isRecord(headerSession) && isRecord(headerSession["extra"]) ? headerSession["extra"] : null
  const headerTitle = asNonEmptyString(headerExtra?.["title"])

  const parsedRes = parseAndValidateAtif(atifInput, {
    ...(explicitSource !== undefined ? { source: explicitSource } : {}),
    title: opts.title ?? headerTitle,
    // When redact=true we already scrubbed rawText; keep server tripwire active on canonical ATIF too as defense-in-depth!
    skipSecretScan: false,
    maxBytes: MAX_CONVERSATION_IMPORT_BYTES
  })

  if (!parsedRes.ok) {
    return {
      ok: false,
      status: parsedRes.status,
      code: parsedRes.code,
      message: parsedRes.message,
      ...(parsedRes.rule ? { rule: parsedRes.rule } : {})
    }
  }

  const parsed = parsedRes.parsed
  const rawSteps = extractRawAtifStepsFromCanonicalJsonl(parsed.canonicalAtifJsonl)
  if (rawSteps.length === 0) {
    return {
      ok: false,
      status: 400,
      code: "empty_steps",
      message: "ATIF conversation contains zero importable steps."
    }
  }

  const workspace = (opts.workspace ?? parsed.cwd ?? "").trim()
  const model = (opts.model ?? parsed.modelNames[0] ?? "").trim()
  const mapped = mapAtifStepsToCloudEvents({
    steps: rawSteps,
    source: parsed.sourceHarness,
    workspace,
    defaultModel: model,
    nowMs
  })

  if (mapped.events.length === 0) {
    return {
      ok: false,
      status: 400,
      code: "empty_events",
      message: "Converted conversation produced zero cloud events."
    }
  }

  return {
    ok: true,
    plan: {
      detectedFormat,
      source: parsed.sourceHarness,
      title: opts.title?.trim() || parsed.title || "Imported conversation",
      model,
      workspace,
      canonicalAtifJsonl: parsed.canonicalAtifJsonl,
      artifactSha256: parsed.artifactSha256,
      stepsDigest: parsed.stepsDigest,
      byteLength: parsed.byteLength,
      redacted: redact,
      importedTurns: mapped.importedTurns,
      importedMessages: mapped.importedMessages,
      stepCount: rawSteps.length,
      parsedTrace: parsed,
      events: mapped.events
    }
  }
}

/**
 * Lightweight client-side preview used by the Web UI Import modal before upload.
 */
export const previewConversationImport = (
  rawText: string,
  opts: ConvertConversationImportOptions = {}
): ConversationImportPreviewResult => {
  const res = convertConversationImport(rawText, { ...opts, redact: true })
  if (!res.ok) {
    return { ok: false, code: res.code, message: res.message }
  }
  return {
    ok: true,
    detectedFormat: res.plan.detectedFormat,
    source: res.plan.source,
    title: res.plan.title,
    model: res.plan.model,
    turnCount: res.plan.importedTurns,
    stepCount: res.plan.stepCount,
    messageCount: res.plan.importedMessages,
    byteLength: res.plan.byteLength
  }
}

export interface UniversalAtifConversionResult {
  readonly detectedFormat: DetectedImportFormat
  readonly source: AtifTraceSource
  readonly canonicalAtifJsonl: string
}

/**
 * Convert ANY supported coding/chat agent conversation (ATIF, Claude Code, Claude Desktop/Claude.ai,
 * ChatGPT, Codex, Hermes, Grok Build, Gemini CLI, Cursor, Cline, Antigravity, OpenAgents, generic JSON)
 * directly to validated canonical ATIF-v2.0 JSONL (without cloud turnEvent mapping or secret mutation;
 * callers run `#authority` Coax Wasm `secret-scrub` before upload/sale).
 */
export const convertAnyConversationToAtifJsonl = (
  rawText: string,
  nowMs: number = DETERMINISTIC_FALLBACK_EPOCH_MS
): UniversalAtifConversionResult | null => {
  const detectedFormat = detectConversationImportFormat(rawText)
  if (!detectedFormat) return null
  let atifInput: string | null = null
  let defaultSource: AtifTraceSource = "custom"
  switch (detectedFormat) {
    case "atif_jsonl":
      atifInput = normalizeFlatAtifJsonlIfNeeded(rawText, nowMs)
      defaultSource = "custom"
      break
    case "atif_json":
      atifInput = rawText
      defaultSource = "custom"
      break
    case "claude_jsonl":
      atifInput = convertClaudeJsonlToAtif(rawText, nowMs)
      defaultSource = "claude"
      break
    case "claude_export_json":
      atifInput = convertClaudeExportJsonToAtif(rawText, nowMs)
      defaultSource = "claude"
      break
    case "codex_jsonl":
      atifInput = convertCodexJsonlToAtif(rawText, nowMs)
      defaultSource = "codex"
      break
    case "chatgpt_json":
      atifInput = convertChatGptJsonToAtif(rawText, nowMs)
      defaultSource = defaultSourceForForeignFormat(detectedFormat)
      break
    case "hermes_jsonl":
      atifInput = convertHermesJsonlToAtif(rawText, nowMs)
      defaultSource = defaultSourceForForeignFormat(detectedFormat)
      break
    case "grok_jsonl":
      atifInput = convertGrokJsonlToAtif(rawText, nowMs)
      defaultSource = defaultSourceForForeignFormat(detectedFormat)
      break
    case "gemini_cli_json":
      atifInput = convertGeminiCliJsonToAtif(rawText, nowMs)
      defaultSource = defaultSourceForForeignFormat(detectedFormat)
      break
    case "cursor_jsonl":
      atifInput = convertCursorTranscriptToAtif(rawText, nowMs)
      defaultSource = defaultSourceForForeignFormat(detectedFormat)
      break
    case "cline_json":
      atifInput = convertClineJsonToAtif(rawText, nowMs)
      defaultSource = defaultSourceForForeignFormat(detectedFormat)
      break
    case "antigravity_jsonl":
      atifInput = convertAntigravityJsonlToAtif(rawText, nowMs)
      defaultSource = "antigravity"
      break
    case "openagents_json":
    case "messages_json":
      atifInput = convertOpenAgentsOrMessagesJsonToAtif(rawText, detectedFormat, nowMs)
      defaultSource = detectedFormat === "openagents_json" ? "openagents" : "custom"
      break
  }
  if (!atifInput) return null
  const validated = parseAndValidateAtif(atifInput, {
    ...(defaultSource !== "custom" ? { source: defaultSource } : {}),
    skipSecretScan: true,
    maxBytes: MAX_CONVERSATION_IMPORT_BYTES
  })
  if (!validated.ok) return null
  return {
    detectedFormat,
    source: validated.parsed.sourceHarness,
    canonicalAtifJsonl: validated.parsed.canonicalAtifJsonl
  }
}
