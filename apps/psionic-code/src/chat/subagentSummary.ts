/**
 * Layer 2/3 — Side-inference live progress summarizer for delegated subagents.
 *
 * Inspired by Claude Code's `services/AgentSummary/agentSummary.ts`, adapted for
 * Psionic Code's hybrid Local Metal (single-slot PQ4A/Qwen4) + OpenAgents Cloud setup:
 * - Maintains a persistent <= 5-word `purposeSummary` explaining why the subagent exists.
 * - Periodically (and on thinking-block / tool-round boundaries) runs a tiny, abortable
 *   non-thinking side inference (`max_tokens: 36`, `temperature: 0`, `cache_prompt: false`,
 *   `reasoning_effort: "off"`) to produce a crisp present-tense one-line `activitySummary`
 *   of what the subagent is doing right now.
 * - Prefers non-contending fast endpoints (separate live local server or OpenAgents Cloud
 *   Carbon when logged in and not in `--local` mode). When only a contended single-slot
 *   local server (`--max-slots 1`) is available, returns `undefined` so `subagent.ts` skips
 *   LLM summary calls and relies on zero-latency deterministic `formatInstantToolActivity()`.
 */
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { cloudCapabilities } from "#capabilities/cloud"
import type { OpenAgentsStoredAuth } from "../auth/openagentsAuth.ts"
import { assertLocalPsionicEndpointUrl } from "../runtime/localInferenceGuard.ts"
import {
  OPENAGENTS_CARBON_MODEL_ID,
  buildOpenAgentsCloudEndpoint,
  isLocalPsionicQwen4Endpoint,
  isSingleSlotLocalEndpoint,
  optionToEndpoint,
  type AvailableModelOption,
  type ChatEndpoint,
  type ExecutionMode
} from "./provider.ts"
import type { SubagentRecord } from "./subagent.ts"

export const MAX_PURPOSE_WORDS = 5
export const MAX_ACTIVITY_CHARS = 72
export const DEFAULT_CLOUD_SUMMARY_INTERVAL_MS = 5_000
export const DEFAULT_LOCAL_SUMMARY_INTERVAL_MS = 7_500
export const DEFAULT_CLOUD_MIN_SUMMARY_GAP_MS = 3_000
export const DEFAULT_LOCAL_MIN_SUMMARY_GAP_MS = 4_500
export const DEFAULT_INITIAL_SUMMARY_DELAY_MS = 1_500

const TRAILING_GLUE_WORDS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "by",
  "for",
  "from",
  "in",
  "into",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with"
])

const OpenAiSummaryResponseJson = Schema.fromJsonString(
  Schema.Struct({
    choices: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          message: Schema.optionalKey(
            Schema.Struct({
              content: Schema.optionalKey(Schema.NullOr(Schema.String))
            })
          ),
          text: Schema.optionalKey(Schema.NullOr(Schema.String))
        })
      )
    )
  })
)

const AnthropicSummaryResponseJson = Schema.fromJsonString(
  Schema.Struct({
    content: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          type: Schema.String,
          text: Schema.optionalKey(Schema.String)
        })
      )
    )
  })
)

function stripThinkBlocks(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, " ")
    .replace(/<think>[\s\S]*$/gi, " ")
    .trim()
}

function cleanSingleLine(raw: string): string {
  return stripThinkBlocks(raw)
    .replace(/\r?\n+/g, " ")
    .replace(/^[-*•\d.)\s]+/, "")
    .replace(/^(?:summary|activity|now|status|purpose|task|goal)\s*:\s*/i, "")
    .replace(/^["'`“”]+|["'`“”]+$/g, "")
    .replace(/\s+/g, " ")
    .replace(/[.!?:;,\s]+$/, "")
    .trim()
}

export function countSummaryWords(text: string): number {
  const cleaned = cleanSingleLine(text)
  if (cleaned.length === 0) return 0
  return cleaned.split(/\s+/).length
}

/**
 * Condense a subagent's task description (or fallback prompt) into a persistent
 * `<= 5`-word explanation of why the subagent was created.
 */
export function condensePurposeSummary(
  description: string,
  prompt?: string,
  maxWords: number = MAX_PURPOSE_WORDS
): string {
  const primary = cleanSingleLine(description)
    .replace(/^(?:please\s+|can you\s+)/i, "")
    .trim()
  const source =
    primary.length > 0
      ? primary
      : cleanSingleLine((prompt ?? "").split(/[.!?\n]/)[0] ?? "")
          .replace(/^(?:please\s+|can you\s+)/i, "")
          .trim()
  if (source.length === 0) {
    return "Delegated subtask"
  }

  const words = source.split(/\s+/).filter((w) => w.length > 0)
  if (words.length <= maxWords) {
    return words.join(" ")
  }

  const sliced = words.slice(0, maxWords)
  while (sliced.length > 3) {
    const tail = sliced[sliced.length - 1]?.toLowerCase().replace(/[^a-z]/g, "") ?? ""
    if (!TRAILING_GLUE_WORDS.has(tail)) break
    sliced.pop()
  }
  return sliced.join(" ").replace(/[,;:\-]+$/, "").trim()
}

export function needsPurposeRefinement(description: string): boolean {
  const words = countSummaryWords(description)
  return words === 0 || words > MAX_PURPOSE_WORDS
}

export function sanitizePurposeSummary(
  raw: string,
  maxWords: number = MAX_PURPOSE_WORDS
): string | undefined {
  const cleaned = cleanSingleLine(raw)
  if (cleaned.length < 3) return undefined
  return condensePurposeSummary(cleaned, undefined, maxWords)
}

export function sanitizeActivitySummary(
  raw: string,
  maxChars: number = MAX_ACTIVITY_CHARS
): string | undefined {
  const cleaned = cleanSingleLine(raw)
  if (cleaned.length < 4) return undefined
  if (cleaned.length <= maxChars) return cleaned
  const cut = cleaned.slice(0, Math.max(8, maxChars - 1))
  const lastSpace = cut.lastIndexOf(" ")
  const trimmed = lastSpace > 12 ? cut.slice(0, lastSpace) : cut
  return `${trimmed.replace(/[,;:\-]+$/, "")}…`
}

/**
 * Deterministic instant 0ms activity label while a tool starts, before the next
 * side-inference summary arrives.
 */
export function formatInstantToolActivity(toolName: string, summary: string): string {
  const cleanSummary = summary.replace(/\s+/g, " ").trim()
  const shortArg =
    cleanSummary.length > 42 ? `${cleanSummary.slice(0, 41)}…` : cleanSummary
  const lower = toolName.toLowerCase()
  if (lower === "read" || lower === "read_file") {
    return shortArg ? `Reading ${shortArg}` : "Reading file"
  }
  if (lower === "list" || lower === "list_dir") {
    return shortArg ? `Listing ${shortArg}` : "Listing directory"
  }
  if (lower === "grep" || lower === "search" || lower === "ripgrep") {
    return shortArg ? `Searching ${shortArg}` : "Searching codebase"
  }
  if (lower === "glob" || lower === "find_files") {
    return shortArg ? `Finding ${shortArg}` : "Finding files"
  }
  if (lower === "edit" || lower === "patch" || lower === "write") {
    return shortArg ? `Editing ${shortArg}` : "Editing file"
  }
  if (lower === "bash" || lower === "shell" || lower === "run_command") {
    return shortArg ? `Running ${shortArg}` : "Running shell command"
  }
  if (lower === "env_info") {
    return "Checking environment info"
  }
  return shortArg ? `Running ${toolName}(${shortArg})` : `Running ${toolName}`
}

export interface SelectedSummaryEndpoint {
  readonly endpoint: ChatEndpoint
  readonly singleSlotLocal: boolean
}

function normalizeUrlKey(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "")
  try {
    const parsed = new URL(trimmed)
    const host = parsed.hostname.toLowerCase()
    const normalizedHost =
      host === "localhost" || host === "::1" || host === "[::1]" ? "127.0.0.1" : host
    const port = parsed.port ? `:${parsed.port}` : ""
    const pathname = parsed.pathname.replace(/\/+$/, "").toLowerCase()
    return `${parsed.protocol.toLowerCase()}//${normalizedHost}${port}${pathname}`
  } catch {
    return trimmed.toLowerCase()
  }
}

/**
 * Choose the best endpoint for subagent side-inference summaries:
 * - Cloud/remote or multi-slot subagents: prefer OpenAgents Carbon when on OpenAgents Cloud,
 *   otherwise reuse the subagent's own endpoint in parallel.
 * - Single-slot local Psionic subagents (`--max-slots 1`): prefer a separate already-live
 *   local server (e.g. Inkling on port 18794) or OpenAgents Cloud Carbon when logged in
 *   (and `mode !== "local"`). If neither exists, return `undefined` so `subagent.ts` skips
 *   `SubagentLiveSummarizer` instead of contending on the busy single-slot local server
 *   with `cache_prompt: false` requests (#14784).
 */
export function selectSubagentSummaryEndpoint(options: {
  readonly subagentEndpoint: ChatEndpoint
  readonly catalog: ReadonlyArray<AvailableModelOption>
  readonly mode: ExecutionMode
  readonly cloudAuth?: OpenAgentsStoredAuth | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
}): SelectedSummaryEndpoint | undefined {
  const { subagentEndpoint, catalog, mode, cloudAuth, env } = options
  const isSingleSlotLocal = isSingleSlotLocalEndpoint(subagentEndpoint)

  if (!isSingleSlotLocal) {
    if (
      cloudCapabilities.cloudEnabled &&
      subagentEndpoint.provider === "openagents" &&
      cloudAuth &&
      mode !== "local"
    ) {
      return {
        endpoint: buildOpenAgentsCloudEndpoint(cloudAuth, OPENAGENTS_CARBON_MODEL_ID, env),
        singleSlotLocal: false
      }
    }
    if (!cloudCapabilities.cloudEnabled) {
      assertLocalPsionicEndpointUrl(subagentEndpoint.baseUrl, { context: "subagentSummary" })
    }
    return { endpoint: subagentEndpoint, singleSlotLocal: false }
  }

  // 1. Check for a separate already-live local server (different baseUrl => zero GPU slot contention on 8093)
  const busyBase = normalizeUrlKey(subagentEndpoint.baseUrl)
  const alternateLocal = catalog.find(
    (opt) => opt.status === "live" && normalizeUrlKey(opt.baseUrl) !== busyBase
  )
  if (alternateLocal) {
    const altEndpoint = optionToEndpoint(alternateLocal)
    if (!cloudCapabilities.cloudEnabled) {
      assertLocalPsionicEndpointUrl(altEndpoint.baseUrl, { context: "subagentSummary" })
    }
    return {
      endpoint: altEndpoint,
      singleSlotLocal: false
    }
  }

  // 2. If signed into OpenAgents Cloud and not forced `--local`, use fast Carbon in parallel
  if (cloudCapabilities.cloudEnabled && cloudAuth && mode !== "local") {
    return {
      endpoint: buildOpenAgentsCloudEndpoint(cloudAuth, OPENAGENTS_CARBON_MODEL_ID, env),
      singleSlotLocal: false
    }
  }

  // 3. Do not fire `cache_prompt: false` summary calls into the contended single-slot local
  // server (#14784); let `subagent.ts` skip `SubagentLiveSummarizer` and use instant tool labels.
  return undefined
}

export interface SummaryMessage {
  readonly role: "system" | "user"
  readonly content: string
}

export function buildSubagentSummaryMessages(
  record: Pick<SubagentRecord, "subagentType" | "description" | "prompt" | "entries">,
  options: {
    readonly previousSummary?: string | undefined
    readonly refinePurpose?: boolean | undefined
  } = {}
): ReadonlyArray<SummaryMessage> {
  const recentEntries = record.entries.slice(-8)
  let latestThinking = ""
  let latestReply = ""
  const recentTools: Array<string> = []

  for (const entry of recentEntries) {
    if (entry.kind === "thinking" && entry.text.trim().length > 0) {
      latestThinking = entry.text.trim()
    } else if (entry.kind === "tool") {
      const arg = entry.summary.length > 0 ? `(${entry.summary.slice(0, 48)})` : "()"
      const preview =
        entry.status === "running"
          ? "running"
          : `${entry.status}: ${entry.preview.replace(/\s+/g, " ").slice(0, 64)}`
      recentTools.push(`${entry.name}${arg} -> ${preview}`)
    } else if (entry.kind === "reply" && entry.text.trim().length > 0) {
      latestReply = entry.text.trim()
    }
  }

  const snapshotLines: Array<string> = [
    `Role: ${record.subagentType}`,
    `Created for: ${record.description.slice(0, 140)}`
  ]
  const promptSnippet = record.prompt.replace(/\s+/g, " ").trim().slice(0, 220)
  if (promptSnippet.length > 0 && promptSnippet !== record.description.trim()) {
    snapshotLines.push(`Brief: ${promptSnippet}`)
  }
  if (recentTools.length > 0) {
    snapshotLines.push(`Recent tools:\n- ${recentTools.slice(-5).join("\n- ")}`)
  }
  if (latestThinking.length > 0) {
    const tail = latestThinking.slice(-550).replace(/\s+/g, " ")
    snapshotLines.push(`Latest thinking: ${tail}`)
  }
  if (latestReply.length > 0) {
    const tail = latestReply.slice(-300).replace(/\s+/g, " ")
    snapshotLines.push(`Drafting reply: ${tail}`)
  }
  if (options.previousSummary) {
    snapshotLines.push(
      `Previous status: "${options.previousSummary}" — describe the newest action if it progressed.`
    )
  }

  const systemPrompt = options.refinePurpose
    ? [
        "Summarize a coding subagent in two short lines, no quotes or markdown.",
        "Line 1: PURPOSE: <3-4 words (strict max 5 words) explaining why it was created>",
        "Line 2: NOW: <3-7 words in present tense (-ing) naming the specific file, symbol, or check it is doing right now>",
        'Example:\nPURPOSE: Audit Convex deploy pipeline\nNOW: Reading schema.ts and deploy scripts'
      ].join("\n")
    : [
        "Describe what this coding subagent is doing RIGHT NOW in 3-7 words using present tense (-ing).",
        "Name the specific file, directory, symbol, or check. Output ONLY the phrase — no quotes, no bullets, no trailing period.",
        'Good: "Reading package.json and apps layout"',
        'Good: "Inspecting git hooks in vendor/coax"',
        'Good: "Checking auth tests for regressions"',
        'Bad: "Investigating the issue"',
        'Bad: "Analyzed the repository"'
      ].join("\n")

  return [
    { role: "system", content: systemPrompt },
    { role: "user", content: snapshotLines.join("\n") }
  ]
}

export interface SubagentSummaryResult {
  readonly purpose?: string | undefined
  readonly activity?: string | undefined
}

export function parseSubagentSummaryOutput(
  rawText: string,
  refinePurpose: boolean
): SubagentSummaryResult {
  const cleaned = stripThinkBlocks(rawText)
  if (cleaned.length === 0) return {}

  if (refinePurpose) {
    const purposeMatch = /(?:^|\n)\s*PURPOSE\s*:\s*(.+)/i.exec(cleaned)
    const nowMatch = /(?:^|\n)\s*NOW\s*:\s*(.+)/i.exec(cleaned)
    if (purposeMatch || nowMatch) {
      return {
        purpose: purposeMatch?.[1] ? sanitizePurposeSummary(purposeMatch[1]) : undefined,
        activity: nowMatch?.[1] ? sanitizeActivitySummary(nowMatch[1]) : undefined
      }
    }
  }

  const firstLine = cleaned.split(/\r?\n/).find((line) => line.trim().length > 0) ?? cleaned
  return {
    activity: sanitizeActivitySummary(firstLine)
  }
}

export async function runSubagentSummaryInference(options: {
  readonly endpoint: ChatEndpoint
  readonly messages: ReadonlyArray<SummaryMessage>
  readonly refinePurpose: boolean
  readonly signal?: AbortSignal | undefined
  readonly timeoutMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}): Promise<SubagentSummaryResult | undefined> {
  const { endpoint, messages, refinePurpose } = options
  const fetchImpl = options.fetchImpl ?? fetch
  const isLocalQwen4 = isLocalPsionicQwen4Endpoint(endpoint)
  const timeoutMs = options.timeoutMs ?? (isLocalQwen4 ? 4_500 : 15_000)

  const controller = new AbortController()
  const onParentAbort = (): void => controller.abort()
  if (options.signal) {
    if (options.signal.aborted) return undefined
    options.signal.addEventListener("abort", onParentAbort, { once: true })
  }
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const baseUrl = endpoint.baseUrl.replace(/\/+$/, "")
    const isAnthropic = endpoint.protocol === "anthropic"
    const url = isAnthropic ? `${baseUrl}/messages` : `${baseUrl}/chat/completions`

    const headers = new Headers({
      "content-type": "application/json",
      accept: "application/json"
    })
    if (isAnthropic) {
      if (endpoint.apiKey) headers.set("x-api-key", endpoint.apiKey)
      headers.set("anthropic-version", "2023-06-01")
    } else if (endpoint.apiKey) {
      headers.set("authorization", `Bearer ${endpoint.apiKey}`)
    }

    let body: string
    if (isAnthropic) {
      const system = messages
        .filter((m) => m.role === "system")
        .map((m) => m.content)
        .join("\n\n")
      const userMessages = messages
        .filter((m) => m.role !== "system")
        .map((m) => ({ role: "user" as const, content: m.content }))
      body = JSON.stringify({
        model: endpoint.model,
        max_tokens: refinePurpose ? 96 : 64,
        temperature: 0,
        stream: false,
        ...(system.length > 0 ? { system } : {}),
        messages: userMessages
      })
    } else {
      const payload: Record<string, unknown> = {
        model: endpoint.model,
        stream: false,
        // Cloud reasoning models (e.g. Gemini 4 Carbon) need headroom above ~32 tokens
        // for any minimal internal reasoning before emitting the 5-word summary.
        max_tokens: isLocalQwen4 ? (refinePurpose ? 48 : 32) : 160,
        temperature: 0,
        messages
      }
      if (isLocalQwen4) {
        payload.cache_prompt = false
        payload.reasoning_effort = "off"
      } else if (endpoint.provider === "psionic-nemochonk" || endpoint.provider === "psionic-glimmer") {
        payload.reasoning_effort = "low"
      } else if (endpoint.provider === "openagents") {
        payload.reasoning_effort = "off"
      }
      body = JSON.stringify(payload)
    }

    const response = await fetchImpl(url, {
      method: "POST",
      headers,
      body,
      signal: controller.signal
    })
    if (!response.ok) return undefined

    const text = await response.text()
    let rawOutput = ""
    if (isAnthropic) {
      const parsed = Schema.decodeOption(AnthropicSummaryResponseJson)(text)
      if (Option.isSome(parsed)) {
        rawOutput =
          parsed.value.content
            ?.filter((b) => b.type === "text" && typeof b.text === "string")
            .map((b) => b.text ?? "")
            .join("\n") ?? ""
      }
    } else {
      const parsed = Schema.decodeOption(OpenAiSummaryResponseJson)(text)
      if (Option.isSome(parsed)) {
        const first = parsed.value.choices?.[0]
        rawOutput = first?.message?.content ?? first?.text ?? ""
      }
    }

    if (rawOutput.trim().length === 0) return undefined
    const result = parseSubagentSummaryOutput(rawOutput, refinePurpose)
    return result.activity || result.purpose ? result : undefined
  } catch {
    return undefined
  } finally {
    clearTimeout(timeoutId)
    if (options.signal) {
      options.signal.removeEventListener("abort", onParentAbort)
    }
  }
}

export interface SubagentLiveSummarizerOptions {
  readonly record: SubagentRecord
  readonly endpoint: ChatEndpoint
  readonly singleSlotLocal: boolean
  readonly signal: AbortSignal
  readonly fetchImpl?: typeof fetch | undefined
  readonly onUpdate: (update: {
    readonly purpose?: string | undefined
    readonly activity?: string | undefined
  }) => void
  readonly intervalMs?: number | undefined
  readonly minIntervalMs?: number | undefined
  readonly initialDelayMs?: number | undefined
  readonly timeoutMs?: number | undefined
}

/**
 * Drives periodic & milestone-triggered side-inference summaries for one live subagent:
 * - Fires on thinking-block finalization, tool completion, and periodic timer ticks
 *   whenever new transcript activity occurred since the last summary.
 * - Never overlaps in-flight calls and immediately aborts when the subagent ends.
 */
export class SubagentLiveSummarizer {
  private readonly record: SubagentRecord
  private readonly endpoint: ChatEndpoint
  private readonly signal: AbortSignal
  private readonly fetchImpl: typeof fetch | undefined
  private readonly onUpdate: SubagentLiveSummarizerOptions["onUpdate"]
  private readonly intervalMs: number
  private readonly minIntervalMs: number
  private readonly initialDelayMs: number
  private readonly timeoutMs: number | undefined

  private readonly startedAt: number = Date.now()
  private stopped = false
  private inFlight = false
  private transcriptVersion = 0
  private lastSummarizedVersion = -1
  private lastInferenceAt = 0
  private previousSummary: string | undefined
  private purposeNeedsRefinement: boolean
  private timerId: ReturnType<typeof setTimeout> | undefined
  private activeController: AbortController | undefined

  constructor(options: SubagentLiveSummarizerOptions) {
    this.record = options.record
    this.endpoint = options.endpoint
    this.signal = options.signal
    this.fetchImpl = options.fetchImpl
    this.onUpdate = options.onUpdate
    this.intervalMs =
      options.intervalMs ??
      (options.singleSlotLocal
        ? DEFAULT_LOCAL_SUMMARY_INTERVAL_MS
        : DEFAULT_CLOUD_SUMMARY_INTERVAL_MS)
    this.minIntervalMs =
      options.minIntervalMs ??
      (options.singleSlotLocal
        ? DEFAULT_LOCAL_MIN_SUMMARY_GAP_MS
        : DEFAULT_CLOUD_MIN_SUMMARY_GAP_MS)
    this.initialDelayMs = options.initialDelayMs ?? DEFAULT_INITIAL_SUMMARY_DELAY_MS
    this.timeoutMs = options.timeoutMs
    this.purposeNeedsRefinement = needsPurposeRefinement(options.record.description)

    if (this.signal.aborted) {
      this.stopped = true
    } else {
      this.signal.addEventListener("abort", this.handleAbort, { once: true })
      this.scheduleNext(Math.max(this.initialDelayMs, this.intervalMs))
    }
  }

  private readonly handleAbort = (): void => {
    this.stop()
  }

  noteActivity(): void {
    if (this.stopped) return
    this.transcriptVersion += 1
  }

  onThinkingFinalized(): void {
    if (this.stopped) return
    this.transcriptVersion += 1
    this.maybeTriggerNow()
  }

  onToolCompleted(): void {
    if (this.stopped) return
    this.transcriptVersion += 1
    this.maybeTriggerNow()
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    this.signal.removeEventListener("abort", this.handleAbort)
    if (this.timerId !== undefined) {
      clearTimeout(this.timerId)
      this.timerId = undefined
    }
    if (this.activeController) {
      this.activeController.abort()
      this.activeController = undefined
    }
  }

  private scheduleNext(delayMs: number = this.intervalMs): void {
    if (this.stopped) return
    if (this.timerId !== undefined) {
      clearTimeout(this.timerId)
    }
    this.timerId = setTimeout(() => {
      this.timerId = undefined
      if (this.stopped) return
      if (this.hasMeaningfulContext() && this.transcriptVersion !== this.lastSummarizedVersion) {
        void this.runOnce()
      } else {
        this.scheduleNext()
      }
    }, delayMs)
    if (typeof this.timerId === "object" && "unref" in this.timerId) {
      this.timerId.unref()
    }
  }

  private hasMeaningfulContext(): boolean {
    return this.record.entries.some(
      (entry) =>
        (entry.kind === "thinking" && entry.text.trim().length >= 24) ||
        entry.kind === "tool" ||
        (entry.kind === "reply" && entry.text.trim().length >= 24)
    )
  }

  private maybeTriggerNow(): void {
    if (this.stopped || this.inFlight) return
    if (!this.hasMeaningfulContext()) return
    const now = Date.now()
    if (now - this.startedAt < this.initialDelayMs) return
    if (this.lastInferenceAt > 0 && now - this.lastInferenceAt < this.minIntervalMs) return
    if (this.transcriptVersion === this.lastSummarizedVersion) return
    void this.runOnce()
  }

  private async runOnce(): Promise<void> {
    if (this.stopped || this.inFlight) return
    if (this.record.status !== "running") return

    this.inFlight = true
    const versionAtStart = this.transcriptVersion
    const refinePurpose = this.purposeNeedsRefinement
    const messages = buildSubagentSummaryMessages(this.record, {
      previousSummary: this.previousSummary,
      refinePurpose
    })

    const callController = new AbortController()
    this.activeController = callController

    try {
      const result = await runSubagentSummaryInference({
        endpoint: this.endpoint,
        messages,
        refinePurpose,
        signal: callController.signal,
        timeoutMs: this.timeoutMs,
        fetchImpl: this.fetchImpl
      })

      this.lastInferenceAt = Date.now()
      this.lastSummarizedVersion = versionAtStart

      if (this.stopped || this.record.status !== "running" || !result) {
        return
      }

      const update: { purpose?: string | undefined; activity?: string | undefined } = {}
      if (result.purpose && this.purposeNeedsRefinement) {
        this.purposeNeedsRefinement = false
        update.purpose = result.purpose
      }
      if (result.activity && result.activity !== this.previousSummary) {
        this.previousSummary = result.activity
        update.activity = result.activity
      }
      if (update.purpose !== undefined || update.activity !== undefined) {
        this.onUpdate(update)
      }
    } finally {
      if (this.activeController === callController) {
        this.activeController = undefined
      }
      this.inFlight = false
      if (!this.stopped) {
        this.scheduleNext()
      }
    }
  }
}
