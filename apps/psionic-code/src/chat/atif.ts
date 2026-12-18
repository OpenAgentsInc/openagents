/**
 * Layer 2 — Canonical ATIF-v1.8 trajectory exporter & importer for Psionic Code.
 *
 * Ports the `/export` ATIF architecture from previous OpenAgents coding agents
 * (`openagents-terminal`, `coder-new`, `openagents-chat`, `openagents-web`) onto
 * `@openagentsinc/shared/atif-traces.ts`:
 * - Exports valid `ATIF-v1.8` JSON documents (`.atif.json`, default) or canonical
 *   `.atif.jsonl` logs (`session` / `step` / `end`) plus Markdown (`.md`).
 * - Redacts secrets deterministically via `redactAtifContent` by default and runs
 *   fail-closed `parseAndValidateAtif` validation before writing a single byte.
 * - Embeds delegated child runs as `subagent_trajectories` and links parent `agent`
 *   tool observations via `subagent_trajectory_ref`.
 * - Preserves existing files with owner-only permissions (`0o700` dir / `0o600` file)
 *   in `~/.openagents/exports/` by default.
 * - Supports reading `.atif.json` / `.atif.jsonl` files back into a `LoadedSession`
 *   so exported trajectories can be inspected or continued without rerunning tools.
 */
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  parseAndValidateAtif,
  redactAtifContent,
  type ParsedAtifTrace
} from "@openagentsinc/shared/atif-traces.ts"
import { makeSessionId, makeToolCallId } from "../contracts/ids.ts"
import { PSIONIC_CODE_VERSION } from "../version.ts"
import type { DecisionAuditReceipt } from "./decisionGate.ts"
import type { ComponentTraceSpan, PolicyManifest } from "../systemone/manifest.ts"
import type { ThreadGoal } from "./goalMode.ts"
import type { ChatMessage, ExecutionMode, ReasoningEffortProfile } from "./provider.ts"
import type { SubagentRecord } from "./subagent.ts"
import {
  exportConversationMarkdown,
  type LoadedSession,
  type RestoredSessionTurn,
  type RestoredToolCall
} from "./transcript.ts"

export const ATIF_SCHEMA_VERSION = "ATIF-v1.8" as const
export const ATIF_AGENT_NAME = "psionic-code" as const
export const ATIF_SUBAGENT_NAME = "psionic-code-subagent" as const

export type ExportFormat = "atif" | "jsonl" | "markdown"

export interface ParsedExportArgs {
  readonly format?: ExportFormat | undefined
  readonly outputPath?: string | undefined
  readonly redact: boolean
  readonly allSubagents: boolean
  readonly force: boolean
  readonly error?: string | undefined
}

export interface AtifToolCall {
  readonly tool_call_id: string
  readonly function_name: string
  readonly arguments: Record<string, unknown>
  readonly extra?: Record<string, unknown> | undefined
}

export interface AtifSubagentRef {
  readonly session_id: string
  readonly trajectory_id: string
  readonly extra?: Record<string, unknown> | undefined
}

export interface AtifObservationResult {
  readonly source_call_id: string
  readonly content: string
  readonly subagent_trajectory_ref?: ReadonlyArray<AtifSubagentRef> | undefined
  readonly extra?: Record<string, unknown> | undefined
}

export interface AtifStepMetrics {
  readonly prompt_tokens?: number | undefined
  readonly completion_tokens?: number | undefined
  readonly cached_tokens?: number | undefined
  readonly cost_usd?: number | undefined
}

export interface AtifStep {
  readonly step_id: number
  readonly source: "system" | "user" | "agent"
  readonly timestamp?: string | undefined
  readonly model_name?: string | undefined
  readonly message: string
  readonly reasoning_content?: string | undefined
  readonly tool_calls?: ReadonlyArray<AtifToolCall> | undefined
  readonly observation?: {
    readonly results: ReadonlyArray<AtifObservationResult>
  } | undefined
  readonly metrics?: AtifStepMetrics | undefined
  readonly extra?: Record<string, unknown> | undefined
}

export interface AtifDocument {
  readonly schema_version: typeof ATIF_SCHEMA_VERSION
  readonly session_id: string
  readonly trajectory_id: string
  readonly created_at: string
  readonly state: "ended" | "interrupted"
  readonly agent: {
    readonly name: string
    readonly version: string
    readonly model_name: string
    readonly extra: Record<string, unknown>
  }
  readonly steps: ReadonlyArray<AtifStep>
  readonly subagent_trajectories?: ReadonlyArray<AtifDocument> | undefined
  readonly final_metrics: {
    readonly total_prompt_tokens: number
    readonly total_completion_tokens: number
    readonly total_cached_tokens?: number | undefined
    readonly total_steps: number
    readonly extra: Record<string, unknown>
  }
  readonly extra: Record<string, unknown>
}

export interface BuildAtifDocumentOptions {
  readonly sessionId: string
  readonly cwd: string
  readonly model: string
  readonly provider: string
  readonly history: ReadonlyArray<ChatMessage>
  readonly executionMode?: ExecutionMode | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly totalInputTokens?: number | undefined
  readonly totalOutputTokens?: number | undefined
  readonly startedAt?: string | undefined
  readonly exportedAt?: Date | undefined
  readonly state?: "ended" | "interrupted" | undefined
  readonly subagents?: ReadonlyArray<SubagentRecord> | undefined
  readonly goal?: ThreadGoal | undefined
  readonly persistentMode?: boolean | undefined
  readonly decisionReceipts?: ReadonlyArray<DecisionAuditReceipt> | undefined
  readonly policyManifest?: PolicyManifest | undefined
  readonly componentSpans?: ReadonlyArray<ComponentTraceSpan> | undefined
  readonly gitBranch?: string | undefined
  readonly redact?: boolean | undefined
}

export interface ExportSessionOptions extends BuildAtifDocumentOptions {
  readonly format?: ExportFormat | undefined
  readonly outputPath?: string | undefined
  readonly homeDir?: string | undefined
  readonly force?: boolean | undefined
  readonly allowEmpty?: boolean | undefined
}

export interface ExportedSessionResult {
  readonly filePath: string
  readonly format: ExportFormat
  readonly bytes: number
  readonly stepCount: number
  readonly subagentCount: number
  readonly redacted: boolean
  readonly schemaVersion?: typeof ATIF_SCHEMA_VERSION | undefined
  readonly artifactSha256?: string | undefined
  readonly stepsDigest?: string | undefined
}

const UnknownJsonSchema = Schema.fromJsonString(Schema.Unknown)
const decodeJsonUnknown = Schema.decodeUnknownOption(UnknownJsonSchema)

const READ_TOOLS = new Set(["read", "read_file", "list", "list_dir", "env_info"])
const SEARCH_TOOLS = new Set(["glob", "glob_files", "grep", "grep_search", "webfetch", "web_fetch"])

function formatUtcStamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0")
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
}

function sanitizeIdFragment(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, "").slice(-16)
  return cleaned.length > 0 ? cleaned : "session"
}

export function resolveExportsDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".openagents", "exports")
}

export function detectGitBranch(cwd: string): string | undefined {
  try {
    let dir = path.resolve(cwd)
    for (let depth = 0; depth < 8; depth += 1) {
      const gitPath = path.join(dir, ".git")
      if (fs.existsSync(gitPath)) {
        const stat = fs.statSync(gitPath)
        let headFile: string | undefined
        if (stat.isDirectory()) {
          headFile = path.join(gitPath, "HEAD")
        } else if (stat.isFile()) {
          const pointer = fs.readFileSync(gitPath, "utf8").trim()
          const match = /^gitdir:\s*(.+)$/.exec(pointer)
          if (match?.[1]) {
            const resolved = path.resolve(dir, match[1].trim())
            headFile = path.join(resolved, "HEAD")
          }
        }
        if (headFile && fs.existsSync(headFile)) {
          const head = fs.readFileSync(headFile, "utf8").trim()
          const refPrefix = "ref: refs/heads/"
          if (head.startsWith(refPrefix)) {
            const branch = head.slice(refPrefix.length).trim()
            return branch.length > 0 ? branch : undefined
          }
          if (/^[0-9a-f]{7,40}$/i.test(head)) {
            return head.slice(0, 10)
          }
        }
        return undefined
      }
      const parent = path.dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  } catch {
    // Ignore git detection failures
  }
  return undefined
}

function parseFormatToken(token: string): ExportFormat | undefined {
  const lower = token.trim().toLowerCase()
  if (lower === "atif" || lower === "json" || lower === "atif-json") return "atif"
  if (lower === "jsonl" || lower === "atif-jsonl" || lower === "log") return "jsonl"
  if (lower === "md" || lower === "markdown") return "markdown"
  return undefined
}

export function inferExportFormatFromPath(outputPath: string | undefined): ExportFormat {
  if (!outputPath) return "atif"
  const lower = outputPath.trim().toLowerCase()
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "markdown"
  if (lower.endsWith(".atif.jsonl") || lower.endsWith(".jsonl")) return "jsonl"
  return "atif"
}

function tokenizeArgs(raw: string): Array<string> {
  const tokens: Array<string> = []
  let current = ""
  let quote: '"' | "'" | null = null
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!
    if (quote !== null) {
      if (ch === quote) {
        quote = null
      } else if (ch === "\\" && quote === '"' && i + 1 < raw.length) {
        i += 1
        current += raw[i]!
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current)
        current = ""
      }
      continue
    }
    current += ch
  }
  if (current.length > 0) tokens.push(current)
  return tokens
}

export function parseExportArgs(rawArgs: string): ParsedExportArgs {
  const tokens = tokenizeArgs(rawArgs.trim())
  let format: ExportFormat | undefined
  let outputPath: string | undefined
  let redact = true
  let allSubagents = false
  let force = false

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!
    if (token === "--atif" || token === "--json") {
      format = "atif"
      continue
    }
    if (token === "--jsonl" || token === "--atif-jsonl") {
      format = "jsonl"
      continue
    }
    if (token === "--md" || token === "--markdown") {
      format = "markdown"
      continue
    }
    if (token === "--no-redact" || token === "--raw") {
      redact = false
      continue
    }
    if (token === "--redact") {
      redact = true
      continue
    }
    if (token === "--all") {
      allSubagents = true
      continue
    }
    if (token === "--force" || token === "-y") {
      force = true
      continue
    }
    if (token === "--format" || token === "-f") {
      const next = tokens[i + 1]
      if (!next) {
        return {
          redact,
          allSubagents,
          force,
          error: "Missing value for --format. Expected: atif, jsonl, or md."
        }
      }
      const parsedFmt = parseFormatToken(next)
      if (!parsedFmt) {
        return {
          redact,
          allSubagents,
          force,
          error: `Unknown export format "${next}". Expected: atif, jsonl, or md.`
        }
      }
      format = parsedFmt
      i += 1
      continue
    }
    if (token === "--output" || token === "-o") {
      const next = tokens[i + 1]
      if (!next) {
        return {
          redact,
          allSubagents,
          force,
          error: `Missing file path for ${token}.`
        }
      }
      outputPath = next
      i += 1
      continue
    }
    if (token.startsWith("-")) {
      return {
        redact,
        allSubagents,
        force,
        error: `Unknown /export flag "${token}". Usage: /export [path] [--atif|--jsonl|--md] [--no-redact] [--all] [--force]`
      }
    }
    if (!outputPath) {
      outputPath = token
    } else {
      return {
        redact,
        allSubagents,
        force,
        error: `Unexpected extra argument "${token}". Usage: /export [path] [--atif|--jsonl|--md] [--no-redact] [--all] [--force]`
      }
    }
  }

  return { format, outputPath, redact, allSubagents, force }
}

function parseToolArgumentsObject(rawArgs: string): Record<string, unknown> {
  const trimmed = rawArgs.trim()
  if (trimmed.length === 0) return {}
  const decoded = decodeJsonUnknown(trimmed)
  if (Option.isSome(decoded)) {
    const val = decoded.value
    if (typeof val === "object" && val !== null && !Array.isArray(val)) {
      return val as Record<string, unknown>
    }
    return { value: val }
  }
  return { raw: rawArgs }
}

function isToolErrorContent(content: string): boolean {
  const trimmed = content.trim()
  if (trimmed.length === 0) return false
  if (
    trimmed.startsWith("Error:") ||
    trimmed.startsWith("error:") ||
    trimmed.startsWith("Tool error:") ||
    trimmed.startsWith("Permission denied")
  ) {
    return true
  }
  const decoded = decodeJsonUnknown(trimmed)
  if (Option.isSome(decoded)) {
    const val = decoded.value
    if (typeof val === "object" && val !== null && !Array.isArray(val)) {
      const rec = val as Record<string, unknown>
      if (rec["ok"] === false || rec["is_error"] === true || typeof rec["error"] === "string") {
        return true
      }
    }
  }
  return false
}

function redactValueDeep(value: unknown): unknown {
  if (typeof value === "string") {
    return redactAtifContent(value)
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValueDeep(item))
  }
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value)) {
      out[key] = redactValueDeep(val)
    }
    return out
  }
  return value
}

function matchSubagentForToolCall(
  args: Record<string, unknown>,
  content: string,
  subagents: ReadonlyArray<SubagentRecord>,
  matchedIds: Set<string>
): SubagentRecord | undefined {
  for (const record of subagents) {
    if (content.includes(record.id)) {
      matchedIds.add(record.id)
      return record
    }
  }
  const desc = typeof args["description"] === "string" ? args["description"].trim() : ""
  const prompt = typeof args["prompt"] === "string" ? args["prompt"].trim() : ""
  for (const record of subagents) {
    if (matchedIds.has(record.id)) continue
    if (desc.length > 0 && record.description === desc) {
      matchedIds.add(record.id)
      return record
    }
    if (prompt.length > 0 && record.prompt === prompt) {
      matchedIds.add(record.id)
      return record
    }
  }
  return undefined
}

export function buildSubagentAtifDocument(
  record: SubagentRecord,
  options: {
    readonly cwd: string
    readonly provider?: string | undefined
    readonly exportedAt?: Date | undefined
    readonly gitBranch?: string | undefined
    readonly redact?: boolean | undefined
  }
): AtifDocument {
  const exportedAt = options.exportedAt ?? new Date()
  const createdAt = new Date(record.startTime).toISOString()
  const endedAt = record.endTime !== undefined ? new Date(record.endTime).toISOString() : undefined
  const state: "ended" | "interrupted" = record.status === "completed" ? "ended" : "interrupted"

  const steps: Array<AtifStep> = []
  let nextStepId = 1
  let pendingReasoning = ""
  let callsTotal = 0
  let failedCalls = 0
  let readsTotal = 0
  let searchCallsTotal = 0
  let largestToolResultChars = 0

  const stepTag: Record<string, unknown> = {
    agent: record.subagentType,
    delegation_id: record.id
  }

  for (const entry of record.entries) {
    if (entry.kind === "prompt") {
      steps.push({
        step_id: nextStepId,
        source: "user",
        timestamp: createdAt,
        message: entry.text,
        extra: { ...stepTag }
      })
      nextStepId += 1
      continue
    }
    if (entry.kind === "thinking") {
      pendingReasoning = pendingReasoning.length > 0 ? `${pendingReasoning}\n${entry.text}` : entry.text
      continue
    }
    if (entry.kind === "tool") {
      callsTotal += 1
      const isError = entry.status === "error"
      if (isError) failedCalls += 1
      if (READ_TOOLS.has(entry.name)) readsTotal += 1
      if (SEARCH_TOOLS.has(entry.name)) searchCallsTotal += 1
      if (entry.preview.length > largestToolResultChars) {
        largestToolResultChars = entry.preview.length
      }
      const toolStep: AtifStep = {
        step_id: nextStepId,
        source: "agent",
        model_name: record.model,
        message: "",
        ...(pendingReasoning.trim().length > 0 ? { reasoning_content: pendingReasoning.trim() } : {}),
        tool_calls: [
          {
            tool_call_id: entry.id,
            function_name: entry.name,
            arguments: { summary: entry.summary }
          }
        ],
        ...(entry.status !== "running"
          ? {
              observation: {
                results: [
                  {
                    source_call_id: entry.id,
                    content: entry.preview,
                    extra: {
                      is_error: isError,
                      ...(entry.durationMs !== undefined ? { duration_ms: entry.durationMs } : {})
                    }
                  }
                ]
              }
            }
          : {}),
        extra: { ...stepTag }
      }
      pendingReasoning = ""
      steps.push(toolStep)
      nextStepId += 1
      continue
    }
    if (entry.kind === "reply") {
      steps.push({
        step_id: nextStepId,
        source: "agent",
        ...(endedAt !== undefined ? { timestamp: endedAt } : {}),
        model_name: record.model,
        message: entry.text,
        ...(pendingReasoning.trim().length > 0 ? { reasoning_content: pendingReasoning.trim() } : {}),
        extra: { ...stepTag }
      })
      pendingReasoning = ""
      nextStepId += 1
      continue
    }
    if (entry.kind === "error") {
      steps.push({
        step_id: nextStepId,
        source: "agent",
        ...(endedAt !== undefined ? { timestamp: endedAt } : {}),
        model_name: record.model,
        message: `Error: ${entry.text}`,
        ...(pendingReasoning.trim().length > 0 ? { reasoning_content: pendingReasoning.trim() } : {}),
        extra: { ...stepTag, error: true }
      })
      pendingReasoning = ""
      nextStepId += 1
    }
  }

  if (steps.length === 0) {
    steps.push({
      step_id: 1,
      source: "user",
      timestamp: createdAt,
      message: record.prompt,
      extra: { ...stepTag }
    })
  }

  const wallSeconds =
    Math.max(0, (record.endTime ?? exportedAt.getTime()) - record.startTime) / 1000

  const doc: AtifDocument = {
    schema_version: ATIF_SCHEMA_VERSION,
    session_id: record.id,
    trajectory_id: record.id,
    created_at: createdAt,
    state,
    agent: {
      name: ATIF_SUBAGENT_NAME,
      version: PSIONIC_CODE_VERSION,
      model_name: record.model,
      extra: {
        door: ATIF_AGENT_NAME,
        subagent_type: record.subagentType,
        ...(record.harness ? { harness: record.harness } : {}),
        ...(record.billingSource ? { billing_source: record.billingSource } : {}),
        ...(options.provider ? { provider: options.provider } : {}),
        ...(record.reasoningEffort ? { reasoning_effort: record.reasoningEffort } : {})
      }
    },
    steps,
    final_metrics: {
      total_prompt_tokens: 0,
      total_completion_tokens: Math.max(0, Math.floor(record.tokenCount)),
      total_steps: steps.length,
      extra: {
        door: ATIF_AGENT_NAME,
        calls_total: callsTotal,
        tool_calls_total: callsTotal,
        tool_calls_failed: failedCalls,
        reads_total: readsTotal,
        search_calls_total: searchCallsTotal,
        largest_tool_result_chars: largestToolResultChars,
        wall_seconds: Number(wallSeconds.toFixed(3)),
        ...(record.estimatedUsd !== undefined ? { estimated_usd: Number(record.estimatedUsd.toFixed(6)) } : {})
      }
    },
    extra: {
      exporter: ATIF_AGENT_NAME,
      exported_at: exportedAt.toISOString(),
      source_harness: "openagents",
      cwd: options.cwd,
      ...(options.gitBranch ? { git_branch: options.gitBranch } : {}),
      agent: record.subagentType,
      delegation_id: record.id,
      description: record.description,
      task: record.prompt,
      directive: record.prompt,
      status: record.status,
      started_at: createdAt,
      ...(endedAt ? { ended_at: endedAt } : {}),
      state
    }
  }

  return options.redact === false ? doc : (redactValueDeep(doc) as AtifDocument)
}

export function buildAtifDocument(options: BuildAtifDocumentOptions): AtifDocument {
  const exportedAt = options.exportedAt ?? new Date()
  const createdAt = options.startedAt ?? exportedAt.toISOString()
  const gitBranch = options.gitBranch ?? detectGitBranch(options.cwd)
  const subagents = options.subagents ?? []
  const matchedSubagentIds = new Set<string>()

  const steps: Array<AtifStep> = []
  let nextStepId = 1
  let directive = ""
  let callsTotal = 0
  let failedCalls = 0
  let readsTotal = 0
  let searchCallsTotal = 0
  let largestToolResultChars = 0

  const history = options.history
  for (let i = 0; i < history.length; i += 1) {
    const msg = history[i]!
    if (msg.role === "system") {
      if (msg.content.trim().length === 0) continue
      steps.push({
        step_id: nextStepId,
        source: "system",
        timestamp: createdAt,
        message: msg.content
      })
      nextStepId += 1
      continue
    }

    if (msg.role === "user") {
      if (directive.length === 0 && msg.content.trim().length > 0) {
        directive = msg.content.trim()
      }
      steps.push({
        step_id: nextStepId,
        source: "user",
        message: msg.content
      })
      nextStepId += 1
      continue
    }

    if (msg.role === "assistant") {
      const toolCalls: Array<AtifToolCall> = []
      const observations: Array<AtifObservationResult> = []
      const expectedCallIds = new Map<string, AtifToolCall>()

      if (msg.toolCalls && msg.toolCalls.length > 0) {
        for (const call of msg.toolCalls) {
          const parsedArgs = parseToolArgumentsObject(call.arguments)
          const atifCall: AtifToolCall = {
            tool_call_id: call.id,
            function_name: call.name,
            arguments: parsedArgs
          }
          toolCalls.push(atifCall)
          expectedCallIds.set(call.id, atifCall)
          callsTotal += 1
          if (READ_TOOLS.has(call.name)) readsTotal += 1
          if (SEARCH_TOOLS.has(call.name)) searchCallsTotal += 1
        }

        // Consume immediately following `role: "tool"` messages belonging to this assistant turn.
        while (i + 1 < history.length && history[i + 1]!.role === "tool") {
          const toolMsg = history[i + 1]!
          const callId = toolMsg.toolCallId ?? ""
          if (expectedCallIds.size > 0 && callId.length > 0 && !expectedCallIds.has(callId)) {
            break
          }
          i += 1
          const content = toolMsg.content
          if (content.length > largestToolResultChars) {
            largestToolResultChars = content.length
          }
          const isError = isToolErrorContent(content)
          if (isError) failedCalls += 1

          const matchedCall = expectedCallIds.get(callId)
          let subagentRef: ReadonlyArray<AtifSubagentRef> | undefined
          if (matchedCall?.function_name === "agent" && subagents.length > 0) {
            const sub = matchSubagentForToolCall(
              matchedCall.arguments,
              content,
              subagents,
              matchedSubagentIds
            )
            if (sub) {
              subagentRef = [
                {
                  session_id: sub.id,
                  trajectory_id: sub.id,
                  extra: {
                    agent: sub.subagentType,
                    description: sub.description,
                    status: sub.status
                  }
                }
              ]
            }
          }

          observations.push({
            source_call_id: callId || `call-${observations.length + 1}`,
            content,
            ...(subagentRef !== undefined ? { subagent_trajectory_ref: subagentRef } : {}),
            extra: { is_error: isError }
          })
        }
      }

      const step: AtifStep = {
        step_id: nextStepId,
        source: "agent",
        model_name: options.model,
        message: msg.content,
        ...(msg.reasoningContent && msg.reasoningContent.trim().length > 0
          ? { reasoning_content: msg.reasoningContent }
          : {}),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        ...(observations.length > 0 ? { observation: { results: observations } } : {})
      }
      steps.push(step)
      nextStepId += 1
      continue
    }

    if (msg.role === "tool") {
      // Orphan tool result (e.g., after compaction) — preserve as an agent observation step.
      const isError = isToolErrorContent(msg.content)
      if (isError) failedCalls += 1
      if (msg.content.length > largestToolResultChars) {
        largestToolResultChars = msg.content.length
      }
      steps.push({
        step_id: nextStepId,
        source: "agent",
        model_name: options.model,
        message: "",
        observation: {
          results: [
            {
              source_call_id: msg.toolCallId ?? `orphan-${nextStepId}`,
              content: msg.content,
              extra: {
                is_error: isError,
                ...(msg.toolName ? { tool_name: msg.toolName } : {})
              }
            }
          ]
        }
      })
      nextStepId += 1
    }
  }

  const subagentTrajectories: ReadonlyArray<AtifDocument> | undefined =
    subagents.length > 0
      ? subagents.map((record) =>
          buildSubagentAtifDocument(record, {
            cwd: options.cwd,
            provider: options.provider,
            exportedAt,
            gitBranch,
            redact: false
          })
        )
      : undefined

  const totalPromptTokens = Math.max(0, Math.floor(options.totalInputTokens ?? 0))
  const totalCompletionTokens = Math.max(0, Math.floor(options.totalOutputTokens ?? 0))

  // Attach aggregate session token totals on the final agent step if present so
  // `parseAndValidateAtif` indexes the session's token totals cleanly too.
  if ((totalPromptTokens > 0 || totalCompletionTokens > 0) && steps.length > 0) {
    for (let idx = steps.length - 1; idx >= 0; idx -= 1) {
      if (steps[idx]!.source === "agent") {
        steps[idx] = {
          ...steps[idx]!,
          metrics: {
            prompt_tokens: totalPromptTokens,
            completion_tokens: totalCompletionTokens
          }
        }
        break
      }
    }
  }

  const startedMs = Date.parse(createdAt)
  const wallSeconds = Number.isFinite(startedMs)
    ? Math.max(0, (exportedAt.getTime() - startedMs) / 1000)
    : 0
  const state = options.state ?? "ended"

  const doc: AtifDocument = {
    schema_version: ATIF_SCHEMA_VERSION,
    session_id: options.sessionId,
    trajectory_id: options.sessionId,
    created_at: createdAt,
    state,
    agent: {
      name: ATIF_AGENT_NAME,
      version: PSIONIC_CODE_VERSION,
      model_name: options.model,
      extra: {
        door: ATIF_AGENT_NAME,
        provider: options.provider,
        ...(options.executionMode ? { execution_mode: options.executionMode } : {}),
        ...(options.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {})
      }
    },
    steps,
    ...(subagentTrajectories !== undefined ? { subagent_trajectories: subagentTrajectories } : {}),
    final_metrics: {
      total_prompt_tokens: totalPromptTokens,
      total_completion_tokens: totalCompletionTokens,
      total_steps: steps.length,
      extra: {
        door: ATIF_AGENT_NAME,
        calls_total: callsTotal,
        tool_calls_total: callsTotal,
        tool_calls_failed: failedCalls,
        reads_total: readsTotal,
        search_calls_total: searchCallsTotal,
        largest_tool_result_chars: largestToolResultChars,
        subagents_total: subagents.length,
        wall_seconds: Number(wallSeconds.toFixed(3))
      }
    },
    extra: {
      exporter: ATIF_AGENT_NAME,
      exported_at: exportedAt.toISOString(),
      source_harness: "openagents",
      cwd: options.cwd,
      ...(gitBranch ? { git_branch: gitBranch } : {}),
      directive,
      started_at: createdAt,
      ended_at: exportedAt.toISOString(),
      state,
      ...(options.persistentMode ? { persistent: true } : {}),
      ...(options.decisionReceipts && options.decisionReceipts.length > 0
        ? { decision_receipts: options.decisionReceipts }
        : {}),
      ...(options.policyManifest
        ? {
            policy_manifest_digest: options.policyManifest.manifestDigest,
            policy_manifest: options.policyManifest
          }
        : {}),
      ...(options.componentSpans && options.componentSpans.length > 0
        ? { component_spans: options.componentSpans }
        : {}),
      ...(options.goal
        ? {
            goal: {
              id: options.goal.goalId,
              objective: options.goal.objective,
              status: options.goal.status,
              continuations: options.goal.continuationTurns,
              tokens_used: options.goal.tokensUsed,
              time_used_seconds: options.goal.timeUsedSeconds,
              ...(options.goal.tokenBudget !== undefined
                ? { token_budget: options.goal.tokenBudget }
                : {})
            }
          }
        : {})
    }
  }

  return options.redact === false ? doc : (redactValueDeep(doc) as AtifDocument)
}

function expandHomePath(rawPath: string, homeDir: string): string {
  if (rawPath === "~") return homeDir
  if (rawPath.startsWith("~/")) return path.join(homeDir, rawPath.slice(2))
  return rawPath
}

function resolveDefaultExportPath(options: {
  readonly sessionId: string
  readonly format: ExportFormat
  readonly homeDir: string
  readonly exportedAt: Date
}): string {
  const dir = resolveExportsDir(options.homeDir)
  const ext =
    options.format === "jsonl"
      ? ".atif.jsonl"
      : options.format === "markdown"
        ? ".md"
        : ".atif.json"
  const stem = `psionic-code-${formatUtcStamp(options.exportedAt)}-${sanitizeIdFragment(options.sessionId)}`
  for (let n = 1; n < 100; n += 1) {
    const candidate = path.join(dir, n === 1 ? `${stem}${ext}` : `${stem}-${n}${ext}`)
    if (!fs.existsSync(candidate)) {
      return candidate
    }
  }
  return path.join(dir, `${stem}-${Date.now()}${ext}`)
}

function writeOwnerOnlyFile(filePath: string, content: string, force: boolean): number {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const flag = force ? "w" : "wx"
  try {
    fs.writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600, flag })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "EEXIST") {
      throw new Error(
        `Export file already exists: ${filePath}. Existing files are preserved (pass --force to overwrite).`
      )
    }
    throw error
  }
  return Buffer.byteLength(content, "utf8")
}

export function validateAndSerializeAtif(
  doc: AtifDocument,
  options: { readonly format: "atif" | "jsonl"; readonly redact: boolean }
): { readonly content: string; readonly parsed: ParsedAtifTrace } {
  const prettyJson = `${JSON.stringify(doc, null, 2)}\n`
  const validated = parseAndValidateAtif(prettyJson, {
    source: "openagents",
    externalSessionId: doc.session_id,
    skipSecretScan: !options.redact
  })
  if (!validated.ok) {
    throw new Error(`The trajectory is not valid ATIF (${validated.code}): ${validated.message}`)
  }

  // Also validate every embedded subagent trajectory.
  if (doc.subagent_trajectories) {
    for (const sub of doc.subagent_trajectories) {
      const subRes = parseAndValidateAtif(JSON.stringify(sub), {
        source: "openagents",
        externalSessionId: sub.session_id,
        skipSecretScan: !options.redact
      })
      if (!subRes.ok) {
        throw new Error(
          `Subagent trajectory ${sub.session_id} is not valid ATIF (${subRes.code}): ${subRes.message}`
        )
      }
    }
  }

  const content =
    options.format === "jsonl" ? validated.parsed.canonicalAtifJsonl : prettyJson
  return { content, parsed: validated.parsed }
}

export function exportSession(options: ExportSessionOptions): ExportedSessionResult {
  const exportedAt = options.exportedAt ?? new Date()
  const homeDir = options.homeDir ?? os.homedir()
  const redact = options.redact !== false
  const force = options.force === true
  const format = options.format ?? inferExportFormatFromPath(options.outputPath)

  const hasMessages = options.history.some((m) => m.role !== "system")
  if (!hasMessages && options.allowEmpty !== true) {
    throw new Error("This session has no messages to export yet.")
  }

  const explicitTarget = options.outputPath?.trim()
  const filePath =
    explicitTarget && explicitTarget.length > 0
      ? path.resolve(options.cwd, expandHomePath(explicitTarget, homeDir))
      : resolveDefaultExportPath({
          sessionId: options.sessionId,
          format,
          homeDir,
          exportedAt
        })

  if (format === "markdown") {
    const mdHistory = redact
      ? options.history.map((msg) => ({
          ...msg,
          content: redactAtifContent(msg.content),
          ...(msg.reasoningContent !== undefined
            ? { reasoningContent: redactAtifContent(msg.reasoningContent) }
            : {}),
          ...(msg.toolCalls !== undefined
            ? {
                toolCalls: msg.toolCalls.map((tc) => ({
                  ...tc,
                  arguments: redactAtifContent(tc.arguments)
                }))
              }
            : {})
        }))
      : options.history

    const mdSubagents =
      options.subagents && redact
        ? options.subagents.map((sub) => ({
            ...sub,
            description: redactAtifContent(sub.description)
          }))
        : options.subagents

    if (!force && explicitTarget && fs.existsSync(filePath)) {
      throw new Error(
        `Export file already exists: ${filePath}. Existing files are preserved (pass --force to overwrite).`
      )
    }
    const md = exportConversationMarkdown({
      sessionId: options.sessionId,
      cwd: options.cwd,
      model: options.model,
      provider: options.provider,
      history: mdHistory,
      outputPath: filePath,
      homeDir,
      exportedAt,
      startedAt: options.startedAt,
      state: options.state,
      totalInputTokens: options.totalInputTokens,
      totalOutputTokens: options.totalOutputTokens,
      subagents: mdSubagents
    })
    return {
      filePath: md.filePath,
      format: "markdown",
      bytes: md.bytes,
      stepCount: options.history.length,
      subagentCount: options.subagents?.length ?? 0,
      redacted: redact
    }
  }

  const doc = buildAtifDocument({ ...options, exportedAt, redact })
  const { content, parsed } = validateAndSerializeAtif(doc, { format, redact })
  const bytes = writeOwnerOnlyFile(filePath, content, force)
  return {
    filePath,
    format,
    bytes,
    stepCount: parsed.stepCount,
    subagentCount: doc.subagent_trajectories?.length ?? 0,
    redacted: redact,
    schemaVersion: ATIF_SCHEMA_VERSION,
    artifactSha256: parsed.artifactSha256,
    stepsDigest: parsed.stepsDigest
  }
}

export function exportSubagentAtif(options: {
  readonly record: SubagentRecord
  readonly cwd: string
  readonly provider?: string | undefined
  readonly format?: "atif" | "jsonl" | undefined
  readonly outputPath?: string | undefined
  readonly homeDir?: string | undefined
  readonly redact?: boolean | undefined
  readonly force?: boolean | undefined
  readonly exportedAt?: Date | undefined
}): ExportedSessionResult {
  const exportedAt = options.exportedAt ?? new Date()
  const homeDir = options.homeDir ?? os.homedir()
  const redact = options.redact !== false
  const force = options.force === true
  const format =
    options.format ??
    (inferExportFormatFromPath(options.outputPath) === "jsonl" ? "jsonl" : "atif")

  const doc = buildSubagentAtifDocument(options.record, {
    cwd: options.cwd,
    provider: options.provider,
    exportedAt,
    gitBranch: detectGitBranch(options.cwd),
    redact
  })
  const { content, parsed } = validateAndSerializeAtif(doc, { format, redact })

  const explicitTarget = options.outputPath?.trim()
  const filePath =
    explicitTarget && explicitTarget.length > 0
      ? path.resolve(options.cwd, expandHomePath(explicitTarget, homeDir))
      : resolveDefaultExportPath({
          sessionId: options.record.id,
          format,
          homeDir,
          exportedAt
        })

  const bytes = writeOwnerOnlyFile(filePath, content, force)
  return {
    filePath,
    format,
    bytes,
    stepCount: parsed.stepCount,
    subagentCount: 0,
    redacted: redact,
    schemaVersion: ATIF_SCHEMA_VERSION,
    artifactSha256: parsed.artifactSha256,
    stepsDigest: parsed.stepsDigest
  }
}

export function resolveAtifFilePath(
  selector: string | undefined,
  cwd: string = process.cwd(),
  homeDir: string = os.homedir()
): string | undefined {
  const trimmed = selector?.trim()
  if (!trimmed) return undefined
  const lower = trimmed.toLowerCase()
  const looksLikeAtif =
    lower.endsWith(".atif.json") ||
    lower.endsWith(".atif.jsonl") ||
    lower.endsWith(".json")
  if (!looksLikeAtif) return undefined
  const candidate = path.resolve(cwd, expandHomePath(trimmed, homeDir))
  try {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate
    }
  } catch {
    // Ignore stat errors
  }
  return undefined
}

/**
 * Import an `.atif.json` or `.atif.jsonl` trajectory file into a `LoadedSession`
 * for inspection or continuation. Never reruns historical tool calls.
 */
export function importAtifFile(filePath: string): LoadedSession {
  const raw = fs.readFileSync(filePath, "utf8")
  const validated = parseAndValidateAtif(raw, { skipSecretScan: true })
  if (!validated.ok) {
    throw new Error(`Invalid ATIF trajectory (${validated.code}): ${validated.message}`)
  }
  const parsed = validated.parsed

  // Reconstruct full ChatMessage history from canonical `.atif.jsonl` step records.
  const history: Array<ChatMessage> = []
  const restoredTurns: Array<RestoredSessionTurn> = []
  let turnIndex = 0
  let currentPrompt = ""
  let currentReasoning = ""
  let currentTools: Array<RestoredToolCall> = []
  let currentReply = ""

  const flushTurn = (): void => {
    if (
      currentPrompt.length === 0 &&
      currentReply.length === 0 &&
      currentTools.length === 0 &&
      currentReasoning.length === 0
    ) {
      return
    }
    restoredTurns.push({
      turn: Math.max(1, turnIndex),
      prompt: currentPrompt,
      reasoning: currentReasoning,
      tools: currentTools,
      reply: currentReply
    })
    currentPrompt = ""
    currentReasoning = ""
    currentTools = []
    currentReply = ""
  }

  for (const line of parsed.canonicalAtifJsonl.split("\n")) {
    if (line.trim().length === 0) continue
    const decoded = decodeJsonUnknown(line)
    if (Option.isNone(decoded)) continue
    const rec = decoded.value
    if (typeof rec !== "object" || rec === null || Array.isArray(rec)) continue
    const recordObj = rec as Record<string, unknown>
    if (recordObj["record"] !== "step") continue
    const stepVal = recordObj["step"]
    if (typeof stepVal !== "object" || stepVal === null || Array.isArray(stepVal)) continue
    const step = stepVal as Record<string, unknown>

    const source = step["source"]
    const message = typeof step["message"] === "string" ? step["message"] : ""
    const reasoning =
      typeof step["reasoning_content"] === "string" ? step["reasoning_content"] : undefined

    if (source === "user") {
      flushTurn()
      turnIndex += 1
      currentPrompt = message
      history.push({ role: "user", content: message })
      continue
    }

    if (source === "agent") {
      if (reasoning && reasoning.length > 0) {
        currentReasoning = currentReasoning.length > 0 ? `${currentReasoning}\n${reasoning}` : reasoning
      }
      if (message.length > 0) {
        currentReply = currentReply.length > 0 ? `${currentReply}\n${message}` : message
      }

      const rawCalls = Array.isArray(step["tool_calls"]) ? step["tool_calls"] : []
      const toolCalls: Array<{ readonly id: string; readonly name: string; readonly arguments: string }> = []
      for (const tcRaw of rawCalls) {
        if (typeof tcRaw !== "object" || tcRaw === null || Array.isArray(tcRaw)) continue
        const tc = tcRaw as Record<string, unknown>
        const id = typeof tc["tool_call_id"] === "string" && tc["tool_call_id"].length > 0
          ? tc["tool_call_id"]
          : `call-${toolCalls.length + 1}`
        const name = typeof tc["function_name"] === "string" && tc["function_name"].length > 0
          ? tc["function_name"]
          : "tool"
        const argsVal = tc["arguments"]
        const argsStr = typeof argsVal === "string" ? argsVal : JSON.stringify(argsVal ?? {})
        toolCalls.push({ id, name, arguments: argsStr })
      }

      history.push({
        role: "assistant",
        content: message,
        ...(reasoning && reasoning.length > 0 ? { reasoningContent: reasoning } : {}),
        ...(toolCalls.length > 0 ? { toolCalls } : {})
      })

      const obsObj =
        typeof step["observation"] === "object" &&
        step["observation"] !== null &&
        !Array.isArray(step["observation"])
          ? (step["observation"] as Record<string, unknown>)
          : undefined
      const obsResults = obsObj && Array.isArray(obsObj["results"]) ? obsObj["results"] : []
      for (const resRaw of obsResults) {
        if (typeof resRaw !== "object" || resRaw === null || Array.isArray(resRaw)) continue
        const res = resRaw as Record<string, unknown>
        const callId = typeof res["source_call_id"] === "string" ? res["source_call_id"] : ""
        const content =
          typeof res["content"] === "string" ? res["content"] : JSON.stringify(res["content"] ?? "")
        const extra =
          typeof res["extra"] === "object" && res["extra"] !== null && !Array.isArray(res["extra"])
            ? (res["extra"] as Record<string, unknown>)
            : undefined
        const isError = extra?.["is_error"] === true
        const durationMs =
          typeof extra?.["duration_ms"] === "number" && Number.isFinite(extra["duration_ms"])
            ? extra["duration_ms"]
            : 0
        const matchingCall = toolCalls.find((tc) => tc.id === callId)
        history.push({
          role: "tool",
          content,
          ...(callId.length > 0 ? { toolCallId: callId } : {}),
          ...(matchingCall ? { toolName: matchingCall.name } : {})
        })
        currentTools.push({
          id: makeToolCallId(callId || `tool-${currentTools.length + 1}`),
          name: matchingCall?.name ?? "tool",
          summary: matchingCall?.arguments.slice(0, 80) ?? "",
          ok: !isError,
          preview: content.slice(0, 120),
          durationMs
        })
      }
    }
  }
  flushTurn()

  const nowIso = new Date().toISOString()
  return {
    summary: {
      sessionId: makeSessionId(
        parsed.externalSessionId.trim().length > 0 ? parsed.externalSessionId : "atif-session"
      ),
      filePath,
      cwd: parsed.cwd ?? process.cwd(),
      provider: parsed.sourceHarness,
      model: parsed.modelNames[0] ?? "unknown",
      startedAt: parsed.startedAt ?? nowIso,
      updatedAt: parsed.endedAt ?? parsed.startedAt ?? nowIso,
      turns: restoredTurns.length,
      firstPrompt: parsed.title,
      totalTokens: parsed.promptTokens + parsed.completionTokens
    },
    history,
    restoredTurns,
    totalInputTokens: parsed.promptTokens,
    totalOutputTokens: parsed.completionTokens
  }
}

export function copyPathToClipboard(text: string): boolean {
  if (process.env["VITEST"] || process.env["CI"] || process.env["PSIONIC_NO_CLIPBOARD"] === "1") {
    return false
  }
  const candidates: ReadonlyArray<readonly [string, ReadonlyArray<string>]> =
    process.platform === "darwin"
      ? [["pbcopy", []]]
      : process.platform === "win32"
        ? [["clip", []]]
        : [
            ["wl-copy", []],
            ["xclip", ["-selection", "clipboard"]],
            ["xsel", ["--clipboard", "--input"]]
          ]

  for (const [cmd, args] of candidates) {
    try {
      const res = spawnSync(cmd, args, {
        input: text,
        encoding: "utf8",
        timeout: 1_500,
        stdio: ["pipe", "ignore", "ignore"]
      })
      if (res.status === 0) return true
    } catch {
      // Try next clipboard utility
    }
  }
  return false
}

export function formatExportNotice(
  exported: ExportedSessionResult,
  options: { readonly copied?: boolean | undefined; readonly subagentLabel?: string | undefined } = {}
): string {
  const label =
    exported.format === "markdown"
      ? "Markdown"
      : exported.format === "jsonl"
        ? `${exported.schemaVersion ?? ATIF_SCHEMA_VERSION} JSONL`
        : `${exported.schemaVersion ?? ATIF_SCHEMA_VERSION}`
  const details: Array<string> = [
    `${exported.stepCount} ${exported.stepCount === 1 ? "step" : "steps"}`,
    `${exported.bytes.toLocaleString("en-US")} bytes`
  ]
  if (exported.subagentCount > 0) {
    details.push(
      `${exported.subagentCount} ${exported.subagentCount === 1 ? "subagent" : "subagents"}`
    )
  }
  if (exported.stepsDigest) {
    details.push(`digest ${exported.stepsDigest.slice(0, 12)}`)
  }
  if (!exported.redacted) {
    details.push("unredacted")
  }
  const targetPrefix = options.subagentLabel ? `subagent ${options.subagentLabel} ` : ""
  const clipSuffix = options.copied ? " (path copied to clipboard)" : ""
  return `Exported ${targetPrefix}${label} (${details.join(" · ")}) to ${exported.filePath}${clipSuffix}`
}
