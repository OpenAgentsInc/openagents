/**
 * Native multi-harness conversation adapters -> canonical ATIF-v2.0 JSONL (#14334, #14834).
 * Zero node:* imports — browser and server safe.
 */
import { Option } from "effect"
import * as Schema from "effect/Schema"
import {
  buildConsolidatedTrajectoriesDocument,
  serializeAtifRecordsToJsonl
} from "./atif-v2-consolidate.ts"
import {
  ATIF_EXT_OPENAGENTS_TRACE,
  inferActionExecutor,
  inferCanonicalAction,
  normalizeInclusiveStepMetrics,
  type AtifAction,
  type AtifContentPart,
  type AtifStep,
  type AtifTokenProviderFlavor
} from "./atif-v2-types.ts"
import { sha256Hex } from "./sha256.ts"

const decodeAtifAdapterJsonUnknownOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown)
)
import type { AtifTraceSource } from "./atif-traces.ts"

export const IMPORT_CONVERSATION_FORMATS = [
  "auto",
  "atif_jsonl",
  "atif_json",
  "claude_jsonl",
  "claude_export_json",
  "codex_jsonl",
  "chatgpt_json",
  "hermes_jsonl",
  "grok_jsonl",
  "gemini_cli_json",
  "cursor_jsonl",
  "cline_json",
  "antigravity_jsonl",
  "openagents_json",
  "messages_json"
] as const

export const ImportConversationFormatSchema = Schema.Literals(IMPORT_CONVERSATION_FORMATS)
export type ImportConversationFormat = typeof ImportConversationFormatSchema.Type
export type DetectedImportFormat = Exclude<ImportConversationFormat, "auto">

export interface RawAtifToolCall {
  readonly tool_call_id: string
  readonly function_name: string
  readonly arguments: unknown
}

export interface RawAtifObservationResult {
  readonly source_call_id?: string | undefined
  readonly content: string
  readonly is_error?: boolean | undefined
}

export interface RawAtifStep {
  readonly step_id: number
  readonly timestamp?: string | undefined
  readonly source: "system" | "user" | "agent"
  readonly model_name?: string | undefined
  readonly message: string
  readonly reasoning_content?: string | undefined
  readonly tool_calls?: ReadonlyArray<RawAtifToolCall> | undefined
  readonly observation?: {
    readonly results?: ReadonlyArray<RawAtifObservationResult> | undefined
  } | undefined
  readonly metrics?: {
    readonly prompt_tokens?: number | undefined
    readonly completion_tokens?: number | undefined
    readonly cached_tokens?: number | undefined
    readonly cache_write_tokens?: number | undefined
    readonly reasoning_tokens?: number | undefined
    readonly cost_usd?: number | undefined
  } | undefined
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

export const asNonEmptyString = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined

export const asFiniteNumber = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined

export const utf8ByteLength = (text: string): number => new TextEncoder().encode(text).byteLength

export const boundText = (text: string, maxChars: number): string => {
  if (text.length <= maxChars) return text
  const omitted = text.length - maxChars
  return `${text.slice(0, maxChars)}\n\n… [truncated ${omitted} chars on import]`
}

export const stringifyUnknown = (value: unknown): string => {
  if (typeof value === "string") return value
  if (value === null || value === undefined) return ""
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/** Deterministic epoch fallback (`1970-01-01T00:00:00.000Z`) when source logs omit timestamps (#15032). */
export const DETERMINISTIC_FALLBACK_EPOCH_MS = 0

/**
 * Derive a deterministic content-based session/trajectory identifier (`<prefix>_<20-hex>`)
 * from normalized ATIF steps so rescans and `earn import` copies never mint non-deterministic
 * `Date.now()` IDs (#15032).
 */
export const deriveDeterministicSessionId = (
  prefix: string,
  steps: ReadonlyArray<RawAtifStep>,
  extraSeed?: string
): string => {
  const canonicalPayload = JSON.stringify({
    prefix,
    ...(extraSeed ? { extraSeed } : {}),
    steps: steps.map((s) => ({
      source: s.source,
      message: s.message,
      ...(s.reasoning_content ? { reasoning: s.reasoning_content } : {}),
      ...(s.model_name ? { model: s.model_name } : {}),
      ...(s.tool_calls
        ? {
            tool_calls: s.tool_calls.map((tc) => ({
              id: tc.tool_call_id,
              name: tc.function_name,
              args: tc.arguments
            }))
          }
        : {}),
      ...(s.observation?.results
        ? {
            obs: s.observation.results.map((r) => ({
              id: r.source_call_id ?? "",
              content: r.content,
              err: r.is_error === true
            }))
          }
        : {})
    }))
  })
  return `${prefix}_${sha256Hex(canonicalPayload).slice(0, 20)}`
}

export const parseTimestampMs = (raw: unknown, fallbackMs: number): number => {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw < 10_000_000_000 ? Math.floor(raw * 1000) : Math.floor(raw)
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = Date.parse(raw.trim())
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return fallbackMs
}

export const isoFromMs = (ms: number): string => {
  try {
    return new Date(ms).toISOString()
  } catch {
    return new Date(0).toISOString()
  }
}

export const parseJsonSafe = (text: string): unknown => {
  const decoded = decodeAtifAdapterJsonUnknownOption(text)
  return Option.isSome(decoded) ? decoded.value : undefined
}

export const parseJsonlRecords = (rawText: string): Array<Record<string, unknown>> => {
  const out: Array<Record<string, unknown>> = []
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    const parsed = parseJsonSafe(trimmed)
    if (isRecord(parsed)) out.push(parsed)
  }
  return out
}

export const extractTextFromContentBlocks = (content: unknown): {
  readonly text: string
  readonly thinking: string
  readonly toolCalls: Array<RawAtifToolCall>
  readonly toolResults: Array<RawAtifObservationResult>
} => {
  if (typeof content === "string") {
    return { text: content, thinking: "", toolCalls: [], toolResults: [] }
  }
  if (!Array.isArray(content)) {
    return { text: stringifyUnknown(content), thinking: "", toolCalls: [], toolResults: [] }
  }
  const textParts: Array<string> = []
  const thinkingParts: Array<string> = []
  const toolCalls: Array<RawAtifToolCall> = []
  const toolResults: Array<RawAtifObservationResult> = []

  for (let i = 0; i < content.length; i++) {
    const item = content[i]
    if (typeof item === "string") {
      if (item.length > 0) textParts.push(item)
      continue
    }
    if (!isRecord(item)) continue
    const type = asNonEmptyString(item["type"])?.toLowerCase() ?? ""
    if (type === "text" || type === "output_text" || type === "input_text") {
      const t = typeof item["text"] === "string" ? item["text"] : ""
      if (t.length > 0) textParts.push(t)
    } else if (type === "thinking" || type === "reasoning") {
      const t =
        typeof item["thinking"] === "string"
          ? item["thinking"]
          : typeof item["text"] === "string"
            ? item["text"]
            : ""
      if (t.length > 0) thinkingParts.push(t)
    } else if (type === "tool_use" || type === "tool_call" || type === "function_call") {
      const id =
        asNonEmptyString(item["id"]) ??
        asNonEmptyString(item["call_id"]) ??
        asNonEmptyString(item["tool_call_id"]) ??
        `call_${i + 1}`
      const name =
        asNonEmptyString(item["name"]) ??
        asNonEmptyString(item["function_name"]) ??
        "tool"
      const args = item["input"] ?? item["arguments"] ?? {}
      toolCalls.push({ tool_call_id: id, function_name: name, arguments: args })
    } else if (type === "tool_result" || type === "function_call_output") {
      const callId =
        asNonEmptyString(item["tool_use_id"]) ??
        asNonEmptyString(item["call_id"]) ??
        asNonEmptyString(item["source_call_id"])
      const inner = item["content"] ?? item["output"]
      const outText =
        typeof inner === "string"
          ? inner
          : Array.isArray(inner)
            ? inner
                .map((p) =>
                  isRecord(p) && typeof p["text"] === "string"
                    ? p["text"]
                    : isRecord(p) && (p["type"] === "image" || p["type"] === "input_image")
                      ? "[image]"
                      : stringifyUnknown(p)
                )
                .filter((s) => s.length > 0)
                .join("\n")
            : stringifyUnknown(inner)
      toolResults.push({
        ...(callId ? { source_call_id: callId } : {}),
        content: outText,
        ...(item["is_error"] === true ? { is_error: true } : {})
      })
    } else if (typeof item["text"] === "string" && item["text"].length > 0) {
      textParts.push(item["text"])
    }
  }
  return {
    text: textParts.join("\n"),
    thinking: thinkingParts.join("\n"),
    toolCalls,
    toolResults
  }
}

/**
 * Auto-detects the input conversation format from raw file/pasted text.
 */
export const detectConversationImportFormat = (rawText: string): DetectedImportFormat | null => {
  const trimmed = rawText.trim()
  if (trimmed.length === 0) return null

  // Single JSON document?
  const whole = parseJsonSafe(trimmed)
  if (isRecord(whole)) {
    const sv = asNonEmptyString(whole["schema_version"])
    if (sv && sv.startsWith("ATIF-v1.") && Array.isArray(whole["steps"])) {
      return "atif_json"
    }
    if (isRecord(whole["mapping"])) {
      return "chatgpt_json"
    }
    if (Array.isArray(whole["chat_messages"])) {
      return "claude_export_json"
    }
    if (
      (typeof whole["localSessionId"] === "string" || typeof whole["cliSessionId"] === "string") &&
      (Array.isArray(whole["messages"]) || Array.isArray(whole["transcript"]))
    ) {
      return "claude_export_json"
    }
    if (Array.isArray(whole["conversation"]) || Array.isArray(whole["bubbles"])) {
      return "cursor_jsonl"
    }
    if (Array.isArray(whole["messages"])) {
      const msgs = whole["messages"]
      const looksGeminiCli = msgs.some(
        (m) => isRecord(m) && (m["type"] === "gemini" || (m["type"] === "user" && ("thoughts" in m || "toolCalls" in m)))
      )
      if (looksGeminiCli) return "gemini_cli_json"
      const looksOpenAgents = msgs.some(
        (m) =>
          isRecord(m) &&
          (Array.isArray(m["tools"]) ||
            typeof m["thinking"] === "string" ||
            typeof m["streaming"] === "boolean")
      )
      return looksOpenAgents ? "openagents_json" : "messages_json"
    }
    if (Array.isArray(whole["events"])) {
      return "openagents_json"
    }
  } else if (Array.isArray(whole)) {
    const firstObj = whole.find(isRecord)
    if (firstObj && isRecord(firstObj["mapping"])) return "chatgpt_json"
    if (firstObj && Array.isArray(firstObj["chat_messages"])) return "claude_export_json"
    const looksCline = whole.some(
      (m) =>
        isRecord(m) &&
        (m["role"] === "assistant" || m["role"] === "user") &&
        Array.isArray(m["content"]) &&
        m["content"].some(
          (b) => isRecord(b) && (b["type"] === "tool_use" || b["type"] === "tool_result")
        )
    )
    if (looksCline) return "cline_json"
    const looksMessages = whole.some(
      (m) => isRecord(m) && typeof m["role"] === "string" && ("content" in m || "text" in m)
    )
    if (looksMessages) return "messages_json"
  }

  // JSONL stream
  const records = parseJsonlRecords(trimmed)
  if (records.length === 0) return null

  const first = records[0]!
  if (
    (first["type"] === "meta" &&
      isRecord(first["meta"]) &&
      (first["meta"]["document_type"] === "trajectories" ||
        first["meta"]["document_type"] === "events")) ||
    first["type"] === "event"
  ) {
    return "atif_jsonl"
  }
  const firstSv =
    asNonEmptyString(first["schema_version"]) ??
    (isRecord(first["session"]) ? asNonEmptyString(first["session"]["schema_version"]) : undefined)
  if ((firstSv && firstSv.startsWith("ATIF-v1.")) || first["record"] === "session") {
    return "atif_jsonl"
  }

  // Check Codex JSONL signatures
  const looksCodex = records.some((r) => {
    const t = asNonEmptyString(r["type"])
    return t === "session_meta" || t === "response_item" || t === "event_msg"
  })
  if (looksCodex) return "codex_jsonl"

  // Check Claude Code JSONL signatures
  const looksClaude = records.some((r) => {
    const t = asNonEmptyString(r["type"])
    return (
      (t === "user" || t === "assistant") &&
      isRecord(r["message"]) &&
      typeof r["message"]["role"] === "string"
    )
  })
  if (looksClaude) return "claude_jsonl"

  // Check Grok Build updates.jsonl signatures
  const looksGrok = records.some((r) => {
    const env = isRecord(r["update"]) ? r["update"] : r
    const kind = (
      asNonEmptyString(env["sessionUpdate"]) ??
      asNonEmptyString(env["type"]) ??
      asNonEmptyString(env["kind"]) ??
      ""
    ).toLowerCase()
    return (
      kind === "user_message" ||
      kind === "user_message_chunk" ||
      kind === "assistant_message" ||
      kind === "agent_message_chunk" ||
      kind === "agent_thought" ||
      kind === "agent_thought_chunk" ||
      kind === "tool_call" ||
      kind === "tool_call_update"
    )
  })
  if (looksGrok) return "grok_jsonl"

  // Check Hermes / OpenAI-compatible tool-call JSONL signatures
  const looksHermes = records.some((r) => {
    const role = (asNonEmptyString(r["role"]) ?? "").toLowerCase()
    if (role === "tool" && (typeof r["tool_call_id"] === "string" || typeof r["toolCallId"] === "string")) {
      return true
    }
    if (role === "assistant" && Array.isArray(r["tool_calls"])) return true
    if (Array.isArray(r["messages"]) && r["messages"].some((m) => isRecord(m) && typeof m["role"] === "string")) {
      return true
    }
    return false
  })
  if (looksHermes) return "hermes_jsonl"

  // Check Cursor agent-transcripts JSONL signatures
  const looksCursor = records.some(
    (r) =>
      typeof r["bubbleId"] === "string" ||
      typeof r["composerId"] === "string" ||
      ((r["role"] === "assistant" || r["role"] === "user") &&
        Array.isArray(r["content"]) &&
        r["content"].some(
          (b) => isRecord(b) && (b["type"] === "tool_use" || b["type"] === "tool_result")
        ))
  )
  if (looksCursor) return "cursor_jsonl"

  // Check Antigravity transcript JSONL signatures (both real brain transcript.jsonl and simplified role-based JSONL)
  const looksAntigravity = records.some((r) => {
    const type = asNonEmptyString(r["type"])
    const src = asNonEmptyString(r["source"])
    if (
      type === "USER_INPUT" ||
      type === "PLANNER_RESPONSE" ||
      src === "USER_EXPLICIT" ||
      (src === "MODEL" && typeof r["step_index"] === "number")
    ) {
      return true
    }
    const role = asNonEmptyString(r["role"]) ?? asNonEmptyString(r["author"]) ?? type
    return (
      role === "user" ||
      role === "model" ||
      role === "assistant" ||
      role === "tool" ||
      "parts" in r ||
      "toolCall" in r ||
      "toolResult" in r ||
      "message" in r
    )
  })
  if (looksAntigravity) return "antigravity_jsonl"

  return null
}

const providerFlavorForSource = (source: AtifTraceSource): AtifTokenProviderFlavor => {
  if (source === "claude") return "anthropic"
  if (source === "antigravity") return "gemini"
  if (source === "opencode") return "opencode"
  return "inclusive"
}

export const buildCanonicalAtifFromSteps = (opts: {
  readonly source: AtifTraceSource
  readonly sourceAgent?: string | undefined
  readonly sessionId: string
  readonly title?: string | undefined
  readonly cwd?: string | undefined
  readonly agentName: string
  readonly modelName?: string | undefined
  readonly steps: ReadonlyArray<RawAtifStep>
  readonly startedAtMs: number
  readonly endedAtMs: number
}): string => {
  const flavor = providerFlavorForSource(opts.source)
  const usedActionIds = new Set<string>()
  const v2Steps: Array<AtifStep> = opts.steps.map((s, idx) => {
    const stepId = idx + 1
    const content: Array<AtifContentPart> = []
    if (s.reasoning_content && s.reasoning_content.length > 0) {
      content.push({ type: "reasoning", reasoning: { text: s.reasoning_content } })
    }
    if (s.message.length > 0 || s.source === "user" || s.source === "system") {
      content.push({ type: "text", text: s.message })
    }

    const resByCallId = new Map<string, Array<RawAtifObservationResult>>()
    const unlinked: Array<RawAtifObservationResult> = []
    for (const r of s.observation?.results ?? []) {
      if (r.source_call_id) {
        const arr = resByCallId.get(r.source_call_id) ?? []
        arr.push(r)
        resByCallId.set(r.source_call_id, arr)
      } else {
        unlinked.push(r)
      }
    }

    const actions: Array<AtifAction> = []
    for (let t = 0; t < (s.tool_calls?.length ?? 0); t += 1) {
      const tc = s.tool_calls![t]!
      let actionId = tc.tool_call_id || `call_${stepId}_${t + 1}`
      if (usedActionIds.has(actionId)) {
        actionId = `${stepId}:${actionId}`
      }
      usedActionIds.add(actionId)
      const argsObj: Record<string, unknown> = isRecord(tc.arguments)
        ? tc.arguments
        : tc.arguments === undefined
          ? {}
          : { value: tc.arguments }
      const matched = resByCallId.get(tc.tool_call_id) ?? []
      resByCallId.delete(tc.tool_call_id)
      const errored = matched.some((m) => m.is_error === true)
      const outParts = matched.map((m) => ({ type: "text" as const, text: m.content }))
      const outText = matched.map((m) => m.content).join("\n")
      const canonical = inferCanonicalAction({
        name: tc.function_name,
        arguments: argsObj,
        outputText: outText,
        errored,
        cwd: opts.cwd
      })
      content.push({ type: "action", action_id: actionId })
      actions.push({
        action_id: actionId,
        type: "tool",
        executor: inferActionExecutor(tc.function_name),
        name: tc.function_name,
        arguments: argsObj,
        ...(errored ? { errored: true } : {}),
        ...(outParts.length > 0 ? { output: outParts } : {}),
        ...(canonical ? { canonical } : {}),
        ...(s.timestamp ? { start_time: s.timestamp, end_time: s.timestamp } : {})
      })
    }

    let orphanIdx = 0
    for (const [, rem] of resByCallId) {
      for (const r of rem) unlinked.push(r)
    }
    for (const r of unlinked) {
      orphanIdx += 1
      const rawId = r.source_call_id ?? `${stepId}-obs-${orphanIdx}`
      const actionId = usedActionIds.has(rawId) ? `${stepId}:${rawId}` : rawId
      usedActionIds.add(actionId)
      content.push({ type: "action", action_id: actionId })
      actions.push({
        action_id: actionId,
        type: r.source_call_id ? "tool" : "internal",
        name: "observation",
        ...(r.is_error ? { errored: true } : {}),
        output: [{ type: "text", text: r.content }]
      })
    }

    const metrics = s.metrics
      ? normalizeInclusiveStepMetrics(
          {
            inputTokens: s.metrics.prompt_tokens,
            outputTokens: s.metrics.completion_tokens,
            cacheReadTokens: s.metrics.cached_tokens,
            cacheWriteTokens: s.metrics.cache_write_tokens,
            reasoningTokens: s.metrics.reasoning_tokens,
            costUsd: s.metrics.cost_usd
          },
          flavor
        )
      : undefined

    return {
      step_id: stepId,
      source: s.source,
      ...(s.timestamp ? { start_time: s.timestamp, end_time: s.timestamp } : {}),
      ...(s.model_name ? { model: { name: s.model_name } } : {}),
      ...(content.length > 0 ? { content } : {}),
      ...(actions.length > 0 ? { actions } : {}),
      ...(s.source === "agent"
        ? { stop_reason: actions.some((a) => a.type === "tool") ? "tools" : "completed" }
        : {}),
      ...(metrics ? { metrics } : {})
    }
  })

  const records = buildConsolidatedTrajectoriesDocument({
    trajectories: [
      {
        sessionId: opts.sessionId,
        trajectoryId: opts.sessionId,
        trajectory: {
          ...(opts.title ? { title: opts.title } : {}),
          status: "completed",
          agent: {
            name: opts.agentName,
            version: "import-v2",
            ...(opts.modelName ? { model: { name: opts.modelName } } : {})
          },
          ...(opts.cwd ? { environments: [{ cwd: opts.cwd }] } : {}),
          extensions: {
            [ATIF_EXT_OPENAGENTS_TRACE]: {
              source_harness: opts.source,
              ...(opts.sourceAgent ? { source_agent: opts.sourceAgent } : {}),
              started_at: isoFromMs(opts.startedAtMs),
              ended_at: isoFromMs(opts.endedAtMs)
            }
          }
        },
        steps: v2Steps
      }
    ],
    createTime: isoFromMs(opts.endedAtMs),
    includeManifest: true
  })

  return serializeAtifRecordsToJsonl(records)
}

export const normalizeFlatAtifJsonlIfNeeded = (rawText: string, nowMs: number): string => {
  const records = parseJsonlRecords(rawText)
  if (records.length === 0) return rawText
  const first = records[0]!
  if (first["type"] === "meta" || first["type"] === "event") return rawText
  // Already in canonical record-enveloped `.atif.jsonl` format?
  if (first["record"] === "session") return rawText
  const sv = asNonEmptyString(first["schema_version"])
  if (!sv || !sv.startsWith("ATIF-v1.")) return rawText

  const sessionId =
    asNonEmptyString(first["trajectory_id"]) ??
    asNonEmptyString(first["session_id"]) ??
    `atif_${sha256Hex(rawText.trim()).slice(0, 20)}`
  const agentObj = isRecord(first["agent"]) ? first["agent"] : null
  const extraObj = isRecord(first["extra"]) ? first["extra"] : null
  const sessionRec = {
    record: "session",
    schema_version: sv,
    at: asNonEmptyString(first["created_at"]) ?? asNonEmptyString(extraObj?.["started_at"]) ?? isoFromMs(nowMs),
    session: {
      trajectory_id: sessionId,
      session_id: sessionId,
      ...(agentObj ? { agent: agentObj } : { agent: { name: "imported" } }),
      ...(extraObj ? { extra: extraObj } : {})
    }
  }
  const lines = [JSON.stringify(sessionRec)]
  for (let i = 1; i < records.length; i++) {
    const rec = records[i]!
    if (rec["record"] === "step" || rec["record"] === "end") {
      lines.push(JSON.stringify(rec))
    } else if (rec["source"] === "user" || rec["source"] === "agent" || rec["source"] === "system") {
      lines.push(JSON.stringify({ record: "step", step: rec }))
    }
  }
  if (!records.some((r) => r["record"] === "end")) {
    lines.push(JSON.stringify({ record: "end", at: isoFromMs(nowMs), state: "ended" }))
  }
  return `${lines.join("\n")}\n`
}

export const convertClaudeJsonlToAtif = (rawText: string, nowMs: number): string | null => {
  const records = parseJsonlRecords(rawText)
  if (records.length === 0) return null
  const steps: Array<RawAtifStep> = []
  let sessionId: string | undefined
  let cwd: string | undefined
  let modelName: string | undefined
  let startedAtMs = nowMs
  let endedAtMs = nowMs

  for (const r of records) {
    const sid = asNonEmptyString(r["sessionId"])
    if (sid) sessionId = sid
    const rCwd = asNonEmptyString(r["cwd"])
    if (rCwd && !cwd) cwd = rCwd
    const tsMs = parseTimestampMs(r["timestamp"], endedAtMs)
    if (steps.length === 0) startedAtMs = tsMs
    if (tsMs > endedAtMs) endedAtMs = tsMs
    const tsIso = isoFromMs(tsMs)

    const type = asNonEmptyString(r["type"])
    // Claude Code also writes api-request-blob and similar records that repeat
    // earlier messages; only user and assistant records are transcript turns.
    if (type !== undefined && type !== "user" && type !== "assistant") continue
    const msg = isRecord(r["message"]) ? r["message"] : null
    if (!msg) continue
    const role = asNonEmptyString(msg["role"]) ?? type
    const extracted = extractTextFromContentBlocks(msg["content"])

    if (role === "user") {
      // Claude Code stores tool_result blocks inside user records; attach them to the previous agent step when possible.
      if (extracted.toolResults.length > 0 && extracted.text.trim().length === 0) {
        const prev = steps[steps.length - 1]
        if (prev && prev.source === "agent") {
          const existing = prev.observation?.results ?? []
          steps[steps.length - 1] = {
            ...prev,
            observation: { results: [...existing, ...extracted.toolResults] }
          }
          continue
        }
      }
      const cleanedClaudeUser = cleanHarnessUserMessage(extracted.text)
      if (cleanedClaudeUser.length > 0) {
        steps.push({
          step_id: steps.length + 1,
          timestamp: tsIso,
          source: "user",
          message: cleanedClaudeUser
        })
      }
    } else if (role === "assistant") {
      const m = asNonEmptyString(msg["model"])
      if (m) modelName = m
      const usageObj = isRecord(msg["usage"]) ? msg["usage"] : null
      const promptTokens = asFiniteNumber(usageObj?.["input_tokens"])
      const completionTokens = asFiniteNumber(usageObj?.["output_tokens"])
      const cachedTokens = asFiniteNumber(usageObj?.["cache_read_input_tokens"])
      const metrics =
        promptTokens !== undefined || completionTokens !== undefined || cachedTokens !== undefined
          ? {
              ...(promptTokens !== undefined ? { prompt_tokens: promptTokens } : {}),
              ...(completionTokens !== undefined ? { completion_tokens: completionTokens } : {}),
              ...(cachedTokens !== undefined ? { cached_tokens: cachedTokens } : {})
            }
          : undefined
      if (
        extracted.text.length > 0 ||
        extracted.thinking.length > 0 ||
        extracted.toolCalls.length > 0
      ) {
        steps.push({
          step_id: steps.length + 1,
          timestamp: tsIso,
          source: "agent",
          ...(m ? { model_name: m } : {}),
          message: extracted.text,
          ...(extracted.thinking.length > 0 ? { reasoning_content: extracted.thinking } : {}),
          ...(extracted.toolCalls.length > 0 ? { tool_calls: extracted.toolCalls } : {}),
          ...(metrics ? { metrics } : {})
        })
      }
    }
  }

  if (steps.length === 0) return null
  return buildCanonicalAtifFromSteps({
    source: "claude",
    sessionId: sessionId ?? deriveDeterministicSessionId("claude", steps),
    cwd,
    agentName: "claude-code",
    modelName,
    steps,
    startedAtMs,
    endedAtMs
  })
}

export const convertCodexJsonlToAtif = (rawText: string, nowMs: number): string | null => {
  const records = parseJsonlRecords(rawText)
  if (records.length === 0) return null
  const steps: Array<RawAtifStep> = []
  let sessionId: string | undefined
  let cwd: string | undefined
  let modelName: string | undefined
  let startedAtMs = nowMs
  let endedAtMs = nowMs

  for (const r of records) {
    const tsMs = parseTimestampMs(r["timestamp"], endedAtMs)
    if (steps.length === 0) startedAtMs = tsMs
    if (tsMs > endedAtMs) endedAtMs = tsMs
    const tsIso = isoFromMs(tsMs)

    const type = asNonEmptyString(r["type"])
    const payload = isRecord(r["payload"]) ? r["payload"] : r

    if (type === "session_meta") {
      const id = asNonEmptyString(payload["id"])
      if (id) sessionId = id
      const pCwd = asNonEmptyString(payload["cwd"])
      if (pCwd) cwd = pCwd
      const pModel = asNonEmptyString(payload["model"])
      if (pModel) modelName = pModel
      continue
    }

    if (type === "response_item") {
      const itemType = asNonEmptyString(payload["type"])
      if (itemType === "message") {
        const role = asNonEmptyString(payload["role"])
        const extracted = extractTextFromContentBlocks(payload["content"])
        if (role === "user") {
          const cleanedCodexUser = cleanHarnessUserMessage(extracted.text)
          if (cleanedCodexUser.length > 0) {
            steps.push({
              step_id: steps.length + 1,
              timestamp: tsIso,
              source: "user",
              message: cleanedCodexUser
            })
          }
        } else if (role === "assistant" && (extracted.text.length > 0 || extracted.thinking.length > 0)) {
          steps.push({
            step_id: steps.length + 1,
            timestamp: tsIso,
            source: "agent",
            ...(modelName ? { model_name: modelName } : {}),
            message: extracted.text,
            ...(extracted.thinking.length > 0 ? { reasoning_content: extracted.thinking } : {})
          })
        }
      } else if (itemType === "function_call") {
        const callId = asNonEmptyString(payload["call_id"]) ?? `codex_call_${steps.length + 1}`
        const name = asNonEmptyString(payload["name"]) ?? "tool"
        const rawArgs = payload["arguments"]
        const parsedArgs = typeof rawArgs === "string" ? (parseJsonSafe(rawArgs) ?? rawArgs) : (rawArgs ?? {})
        steps.push({
          step_id: steps.length + 1,
          timestamp: tsIso,
          source: "agent",
          ...(modelName ? { model_name: modelName } : {}),
          message: "",
          tool_calls: [{ tool_call_id: callId, function_name: name, arguments: parsedArgs }]
        })
      } else if (itemType === "function_call_output") {
        const callId = asNonEmptyString(payload["call_id"])
        const out = stringifyUnknown(payload["output"])
        const prev = steps[steps.length - 1]
        if (prev && prev.source === "agent") {
          const existing = prev.observation?.results ?? []
          steps[steps.length - 1] = {
            ...prev,
            observation: {
              results: [...existing, { ...(callId ? { source_call_id: callId } : {}), content: out }]
            }
          }
        } else {
          steps.push({
            step_id: steps.length + 1,
            timestamp: tsIso,
            source: "agent",
            message: "",
            observation: { results: [{ ...(callId ? { source_call_id: callId } : {}), content: out }] }
          })
        }
      } else if (itemType === "reasoning") {
        const summary = Array.isArray(payload["summary"])
          ? payload["summary"]
              .map((s) => (isRecord(s) && typeof s["text"] === "string" ? s["text"] : stringifyUnknown(s)))
              .join("\n")
          : stringifyUnknown(payload["summary"] ?? payload["text"])
        if (summary.trim().length > 0) {
          steps.push({
            step_id: steps.length + 1,
            timestamp: tsIso,
            source: "agent",
            ...(modelName ? { model_name: modelName } : {}),
            message: "",
            reasoning_content: summary
          })
        }
      }
      continue
    }

    if (type === "event_msg") {
      const evType = asNonEmptyString(payload["type"])
      if (evType === "user_message") {
        const msg = asNonEmptyString(payload["message"])
        if (msg) {
          steps.push({ step_id: steps.length + 1, timestamp: tsIso, source: "user", message: msg })
        }
      } else if (evType === "agent_message") {
        const msg = asNonEmptyString(payload["message"])
        if (msg) {
          steps.push({
            step_id: steps.length + 1,
            timestamp: tsIso,
            source: "agent",
            ...(modelName ? { model_name: modelName } : {}),
            message: msg
          })
        }
      }
    }
  }

  if (steps.length === 0) return null
  return buildCanonicalAtifFromSteps({
    source: "codex",
    sessionId: sessionId ?? deriveDeterministicSessionId("codex", steps),
    cwd,
    agentName: "codex",
    modelName,
    steps,
    startedAtMs,
    endedAtMs
  })
}

export const ANTIGRAVITY_CHROME_TOOL_NAMES = new Set([
  "update_focus",
  "update_steps"
])

/**
 * Strips Antigravity harness wrappers (`<USER_REQUEST>`, `<ADDITIONAL_METADATA>`,
 * `<USER_SETTINGS_CHANGE>`, `<SYSTEM_MESSAGE>`, and omitted-file boilerplate)
 * from imported user messages so only the human's actual prompt remains.
 */
export const cleanAntigravityUserMessage = (raw: string): string => {
  if (!raw || raw.trim().length === 0) return ""
  let text = raw

  const requestBlocks: Array<string> = []
  const reqRegex = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/gi
  let match: RegExpExecArray | null
  while ((match = reqRegex.exec(text)) !== null) {
    const inner = (match[1] ?? "").trim()
    if (inner.length > 0) requestBlocks.push(inner)
  }

  if (requestBlocks.length > 0) {
    text = requestBlocks.join("\n\n")
  } else {
    // Handle unclosed <USER_REQUEST> followed by harness metadata, or bare text with metadata blocks
    text = text
      .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "")
      .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, "")
      .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, "")
      .replace(/<\/?USER_REQUEST>/gi, "")
      .replace(/\[file\s+"[^"]*"[^\]]*was omitted because its type[^\]]*\]/gi, "")
  }

  return text
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "")
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, "")
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, "")
    .replace(/<\/?USER_REQUEST>/gi, "")
    .replace(/\[file\s+"[^"]*"[^\]]*was omitted because its type[^\]]*\]/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

/**
 * Strips harness-injected XML metadata wrappers from Claude Code / Codex user prompts.
 */
const cleanHarnessUserMessage = (raw: string): string =>
  raw
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "")
    .replace(/<environment_context>[\s\S]*?<\/environment_context>/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()

/**
 * Converts local `file:///` markdown links into clean inline code labels so
 * imported chats never render dead local paths like `(file:///Users/...)`.
 */
export const cleanImportedMarkdownText = (raw: string): string => {
  if (!raw || !raw.includes("file://")) return raw
  return raw.replace(/\[([^\]]+)\]\(file:\/\/\/[^)\s]+\)/g, (_full, label: string) => {
    const trimmed = label.trim()
    if (trimmed.startsWith("`") && trimmed.endsWith("`")) return trimmed
    return `\`${trimmed}\``
  })
}

/**
 * Unwraps double-JSON-encoded tool argument values produced by compact Antigravity
 * `transcript.jsonl` logs (e.g. `{ CommandLine: "\"git status\"" }` -> `{ CommandLine: "git status" }`).
 */
export const unwrapToolArgs = (args: unknown): unknown => {
  let current = args
  if (typeof current === "string") {
    const t = current.trim()
    if ((t.startsWith("{") && t.endsWith("}")) || (t.startsWith("[") && t.endsWith("]"))) {
      const parsed = parseJsonSafe(t)
      if (parsed !== undefined) current = parsed
    }
  }
  if (!isRecord(current)) return current
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(current)) {
    if (typeof v === "string") {
      const t = v.trim()
      if (
        (t.startsWith('"') && t.endsWith('"') && t.length >= 2) ||
        (t.startsWith("{") && t.endsWith("}")) ||
        (t.startsWith("[") && t.endsWith("]"))
      ) {
        const parsed = parseJsonSafe(t)
        if (parsed !== undefined) {
          out[k] = parsed
          continue
        }
      }
    }
    out[k] = v
  }
  return out
}

export const convertAntigravityJsonlToAtif = (rawText: string, nowMs: number): string | null => {
  const records = parseJsonlRecords(rawText)
  if (records.length === 0) return null
  const steps: Array<RawAtifStep> = []
  let sessionId: string | undefined
  let modelName: string | undefined
  let startedAtMs = nowMs
  let endedAtMs = nowMs
  // Tracks the ordered tool call slots of the most recent PLANNER_RESPONSE so
  // GENERIC outputs for skipped UI-chrome tools (update_focus/update_steps) are
  // cleanly discarded without misaligning kept tool outputs.
  const pendingToolSlots: Array<{ readonly kept: boolean; readonly callId?: string | undefined }> = []

  for (const r of records) {
    const sid = asNonEmptyString(r["conversationId"]) ?? asNonEmptyString(r["session_id"])
    if (sid) sessionId = sid
    const m = asNonEmptyString(r["model"]) ?? asNonEmptyString(r["model_name"])
    if (m) modelName = m
    const tsMs = parseTimestampMs(r["timestamp"] ?? r["createdAt"] ?? r["created_at"], endedAtMs)
    if (steps.length === 0) startedAtMs = tsMs
    if (tsMs > endedAtMs) endedAtMs = tsMs
    const tsIso = isoFromMs(tsMs)

    const rawType = (asNonEmptyString(r["type"]) ?? "").toUpperCase()
    const rawSource = (asNonEmptyString(r["source"]) ?? "").toUpperCase()
    const rawRole = (
      asNonEmptyString(r["role"]) ??
      asNonEmptyString(r["author"]) ??
      asNonEmptyString(r["type"]) ??
      ""
    ).toLowerCase()

    const contentSource = r["parts"] ?? r["content"] ?? r["text"] ?? r["message"]
    const extracted = extractTextFromContentBlocks(contentSource)
    const reasoning =
      extracted.thinking ||
      (typeof r["thinking"] === "string" ? r["thinking"] : "") ||
      (typeof r["thought"] === "string" ? r["thought"] : "") ||
      (typeof r["reasoning"] === "string" ? r["reasoning"] : "")

    if (rawRole === "user" || rawRole === "human" || rawType === "USER_INPUT" || rawSource === "USER_EXPLICIT") {
      pendingToolSlots.length = 0
      const cleanedUser = cleanAntigravityUserMessage(extracted.text)
      if (cleanedUser.length > 0) {
        steps.push({ step_id: steps.length + 1, timestamp: tsIso, source: "user", message: cleanedUser })
      }
    } else if (rawRole === "tool" || "toolResult" in r || rawType === "GENERIC") {
      const tr = isRecord(r["toolResult"]) ? r["toolResult"] : r
      const callId = asNonEmptyString(tr["id"]) ?? asNonEmptyString(tr["callId"]) ?? asNonEmptyString(tr["tool_call_id"])
      const slot = pendingToolSlots.length > 0 ? pendingToolSlots.shift() : undefined
      if (slot && !slot.kept) {
        continue
      }
      const out = stringifyUnknown(tr["output"] ?? tr["result"] ?? tr["content"] ?? extracted.text)
      const prev = steps[steps.length - 1]
      if (prev && prev.source === "agent") {
        const existing = prev.observation?.results ?? []
        const matchedCallId =
          callId ??
          slot?.callId ??
          (prev.tool_calls && prev.tool_calls[existing.length]
            ? prev.tool_calls[existing.length]!.tool_call_id
            : undefined)
        steps[steps.length - 1] = {
          ...prev,
          observation: {
            results: [...existing, { ...(matchedCallId ? { source_call_id: matchedCallId } : {}), content: out }]
          }
        }
      } else if (out.length > 0) {
        steps.push({
          step_id: steps.length + 1,
          timestamp: tsIso,
          source: "agent",
          message: "",
          observation: { results: [{ ...(callId ? { source_call_id: callId } : {}), content: out }] }
        })
      }
    } else if (
      rawRole === "model" ||
      rawRole === "assistant" ||
      rawRole === "agent" ||
      rawType === "PLANNER_RESPONSE" ||
      rawSource === "MODEL" ||
      "toolCall" in r
    ) {
      pendingToolSlots.length = 0
      const rawCalls: Array<RawAtifToolCall> = [...extracted.toolCalls]
      if (isRecord(r["toolCall"])) {
        const tc = r["toolCall"]
        rawCalls.push({
          tool_call_id: asNonEmptyString(tc["id"]) ?? `ag_call_${steps.length + 1}`,
          function_name: asNonEmptyString(tc["name"]) ?? "tool",
          arguments: tc["args"] ?? tc["arguments"] ?? {}
        })
      }
      if (Array.isArray(r["tool_calls"])) {
        for (let t = 0; t < r["tool_calls"].length; t++) {
          const tc = r["tool_calls"][t]
          if (!isRecord(tc)) continue
          rawCalls.push({
            tool_call_id:
              asNonEmptyString(tc["id"]) ??
              asNonEmptyString(tc["tool_call_id"]) ??
              `ag_call_${steps.length + 1}_${t + 1}`,
            function_name: asNonEmptyString(tc["name"]) ?? asNonEmptyString(tc["function_name"]) ?? "tool",
            arguments: tc["args"] ?? tc["arguments"] ?? {}
          })
        }
      }

      const toolCalls: Array<RawAtifToolCall> = []
      for (const tc of rawCalls) {
        if (ANTIGRAVITY_CHROME_TOOL_NAMES.has(tc.function_name.trim().toLowerCase())) {
          pendingToolSlots.push({ kept: false })
          continue
        }
        const cleanedCall: RawAtifToolCall = {
          tool_call_id: tc.tool_call_id,
          function_name: tc.function_name,
          arguments: unwrapToolArgs(tc.arguments)
        }
        toolCalls.push(cleanedCall)
        pendingToolSlots.push({ kept: true, callId: cleanedCall.tool_call_id })
      }

      const cleanedText = cleanImportedMarkdownText(extracted.text)
      const promptTokens = asFiniteNumber(r["input_tokens"])
      const completionTokens = asFiniteNumber(r["output_tokens"])
      const cachedTokens = asFiniteNumber(r["cache_read_tokens"])
      const metrics =
        promptTokens !== undefined || completionTokens !== undefined || cachedTokens !== undefined
          ? {
              ...(promptTokens !== undefined ? { prompt_tokens: promptTokens } : {}),
              ...(completionTokens !== undefined ? { completion_tokens: completionTokens } : {}),
              ...(cachedTokens !== undefined ? { cached_tokens: cachedTokens } : {})
            }
          : undefined
      if (cleanedText.length > 0 || reasoning.length > 0 || toolCalls.length > 0) {
        steps.push({
          step_id: steps.length + 1,
          timestamp: tsIso,
          source: "agent",
          ...(modelName ? { model_name: modelName } : {}),
          message: cleanedText,
          ...(reasoning.length > 0 ? { reasoning_content: reasoning } : {}),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
          ...(metrics ? { metrics } : {})
        })
      }
    }
  }

  if (steps.length === 0) return null
  return buildCanonicalAtifFromSteps({
    source: "antigravity",
    sessionId: sessionId ?? deriveDeterministicSessionId("antigravity", steps),
    agentName: "antigravity",
    modelName,
    steps,
    startedAtMs,
    endedAtMs
  })
}

export const convertOpenAgentsOrMessagesJsonToAtif = (
  rawText: string,
  format: "openagents_json" | "messages_json",
  nowMs: number
): string | null => {
  const parsed = parseJsonSafe(rawText)
  const root = isRecord(parsed) ? parsed : null
  const rawMessages = Array.isArray(parsed)
    ? parsed
    : root && Array.isArray(root["messages"])
      ? root["messages"]
      : null
  if (!rawMessages) return null

  const steps: Array<RawAtifStep> = []
  const explicitSessionId = asNonEmptyString(root?.["sessionId"]) ?? asNonEmptyString(root?.["id"])
  const title = asNonEmptyString(root?.["title"])
  const cwd = asNonEmptyString(root?.["cwd"]) ?? asNonEmptyString(root?.["workspace"])
  const modelName = asNonEmptyString(root?.["model"])

  for (let i = 0; i < rawMessages.length; i++) {
    const m = rawMessages[i]
    if (!isRecord(m)) continue
    const role = (asNonEmptyString(m["role"]) ?? "").toLowerCase()
    const tsIso = isoFromMs(parseTimestampMs(m["timestamp"] ?? m["createdAtMs"], nowMs + i * 1000))
    const text =
      typeof m["text"] === "string"
        ? m["text"]
        : typeof m["content"] === "string"
          ? m["content"]
          : extractTextFromContentBlocks(m["content"]).text
    const thinking = typeof m["thinking"] === "string" ? m["thinking"] : ""

    if (role === "user") {
      if (text.trim().length > 0) {
        steps.push({ step_id: steps.length + 1, timestamp: tsIso, source: "user", message: text })
      }
    } else if (role === "assistant" || role === "model" || role === "agent") {
      const toolCalls: Array<RawAtifToolCall> = []
      const obsResults: Array<RawAtifObservationResult> = []
      if (Array.isArray(m["tools"])) {
        for (let t = 0; t < m["tools"].length; t++) {
          const tool = m["tools"][t]
          if (!isRecord(tool)) continue
          const tid = asNonEmptyString(tool["id"]) ?? `tool_${i}_${t}`
          const kind = asNonEmptyString(tool["kind"]) ?? "command"
          const fname = kind === "view" ? "read" : "shell"
          const args =
            kind === "view"
              ? { path: typeof tool["path"] === "string" ? tool["path"] : "" }
              : { command: typeof tool["command"] === "string" ? tool["command"] : "" }
          toolCalls.push({ tool_call_id: tid, function_name: fname, arguments: args })
          const out = typeof tool["output"] === "string" ? tool["output"] : ""
          const exitCode = asFiniteNumber(tool["exit"])
          const failed = (exitCode !== undefined && exitCode !== 0) || tool["found"] === false
          if (out.length > 0 || failed) {
            obsResults.push({ source_call_id: tid, content: out, ...(failed ? { is_error: true } : {}) })
          }
        }
      }
      if (text.length > 0 || thinking.length > 0 || toolCalls.length > 0) {
        const msgModel = asNonEmptyString(m["model"]) ?? modelName
        steps.push({
          step_id: steps.length + 1,
          timestamp: tsIso,
          source: "agent",
          ...(msgModel ? { model_name: msgModel } : {}),
          message: text,
          ...(thinking.length > 0 ? { reasoning_content: thinking } : {}),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
          ...(obsResults.length > 0 ? { observation: { results: obsResults } } : {})
        })
      }
    } else if (role === "system" && text.trim().length > 0) {
      steps.push({ step_id: steps.length + 1, timestamp: tsIso, source: "system", message: text })
    }
  }

  if (steps.length === 0) return null
  return buildCanonicalAtifFromSteps({
    source: format === "openagents_json" ? "openagents" : "custom",
    sessionId: explicitSessionId ?? deriveDeterministicSessionId("import", steps),
    title,
    cwd,
    agentName: format === "openagents_json" ? "openagents" : "imported",
    modelName,
    steps,
    startedAtMs: nowMs,
    endedAtMs: nowMs + steps.length * 1000
  })
}

