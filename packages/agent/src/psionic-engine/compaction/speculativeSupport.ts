import { buildCompactBenchSummary } from "../../oaHarnessCore.ts"
import type {
  SpeculativeCompactionConfig,
  SpeculativeSummarizeResult
} from "../../speculativeCompaction.ts"
import {
  EMPTY_COMPACTION_RUNTIME_BINDINGS,
  isSingleSlotLocalEndpointLike,
  type CompactionEndpointLike,
  type CompactionMessageLike,
  type CompactionRuntimeBindings
} from "./types.ts"
export interface PreWakeupWarmCacheCheckEventLike {
  readonly earliestNextFireAtMs: number
  readonly nowMs?: number | undefined
}
export interface WarmCacheIdleCompactorOptions {
  readonly enabled?: boolean | undefined
  readonly minPromptTokens?: number | undefined
  readonly cacheTtlMs?: number | undefined
  readonly delayMsOverride?: number | undefined
  readonly now?: (() => number) | undefined
  readonly onArmed?: (() => void) | undefined
}
export interface ActiveSessionStepContext {
  readonly endpoint?: CompactionEndpointLike | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly signal?: AbortSignal | undefined
  readonly singleSlotLocal?: boolean | undefined
  readonly historyMessages: ReadonlyArray<CompactionMessageLike>
}
export interface ResponsesCompactEndpointResult {
  readonly ok: boolean
  readonly summary: string
  readonly encryptedCompactionItems: ReadonlyArray<Record<string, unknown>>
}
function extractTextFromResponsesOutputItem(item: Record<string, unknown>): string {
  if (typeof item["text"] === "string") return item["text"].trim()
  if (typeof item["summary"] === "string") return item["summary"].trim()
  if (typeof item["content"] === "string") return item["content"].trim()
  if (Array.isArray(item["content"])) {
    const parts: Array<string> = []
    for (const part of item["content"]) {
      if (typeof part === "string" && part.trim().length > 0) parts.push(part.trim())
      else if (typeof part === "object" && part !== null && !Array.isArray(part)) {
        const rec = part as Record<string, unknown>
        if (typeof rec["text"] === "string" && rec["text"].trim().length > 0)
          parts.push(rec["text"].trim())
      }
    }
    return parts.join("\n").trim()
  }
  return ""
}
function fallbackSerializeResponsesCompact(messages: ReadonlyArray<CompactionMessageLike>): {
  readonly input: ReadonlyArray<unknown>
  readonly instructions?: string | undefined
} {
  const sys = messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n")
  const input = messages
    .filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role === "tool" ? "user" : m.role, content: m.content }))
  return { input, ...(sys.length > 0 ? { instructions: sys } : {}) }
}
export async function requestResponsesCompactEndpoint(
  endpoint: CompactionEndpointLike,
  historyMessages: ReadonlyArray<CompactionMessageLike>,
  options: {
    readonly fetchImpl?: typeof fetch | undefined
    readonly signal?: AbortSignal | undefined
    readonly timeoutMs?: number | undefined
    readonly bindings?: CompactionRuntimeBindings | undefined
  } = {}
): Promise<ResponsesCompactEndpointResult> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const normalizedBase = endpoint.baseUrl.trim().replace(/\/+$/, "")
  const compactUrl = normalizedBase.endsWith("/responses")
    ? `${normalizedBase}/compact`
    : `${normalizedBase}/responses/compact`
  const serializeFn =
    (options.bindings ?? EMPTY_COMPACTION_RUNTIME_BINDINGS).serializeResponsesCompactInput ??
    fallbackSerializeResponsesCompact
  const serialized = serializeFn(historyMessages)
  const headers = new Headers({ "content-type": "application/json", accept: "application/json" })
  if (endpoint.headers) for (const [k, v] of Object.entries(endpoint.headers)) headers.set(k, v)
  if (endpoint.apiKey && endpoint.apiKey.trim().length > 0)
    headers.set("authorization", `Bearer ${endpoint.apiKey.trim()}`)
  const controller = new AbortController()
  const onParentAbort = (): void => controller.abort(options.signal?.reason)
  if (options.signal) {
    if (options.signal.aborted) controller.abort(options.signal.reason)
    else options.signal.addEventListener("abort", onParentAbort, { once: true })
  }
  const timeoutMs = Math.max(250, Math.floor(options.timeoutMs ?? 8_000))
  const timer = setTimeout(
    () => controller.abort(new Error("responses/compact timeout")),
    timeoutMs
  )
  timer.unref?.()
  try {
    const response = await fetchFn(compactUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: endpoint.model,
        input: serialized.input,
        ...(serialized.instructions ? { instructions: serialized.instructions } : {})
      }),
      signal: controller.signal
    })
    if (!response.ok) return { ok: false, summary: "", encryptedCompactionItems: [] }
    const parsed: unknown = await response.json()
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, summary: "", encryptedCompactionItems: [] }
    }
    const rec = parsed as Record<string, unknown>
    const outputItems = Array.isArray(rec["output"]) ? rec["output"] : []
    const encryptedItems: Array<Record<string, unknown>> = []
    const textParts: Array<string> = []
    if (typeof rec["summary"] === "string" && rec["summary"].trim().length > 0)
      textParts.push(rec["summary"].trim())
    for (const rawItem of outputItems) {
      if (typeof rawItem !== "object" || rawItem === null || Array.isArray(rawItem)) continue
      const item = rawItem as Record<string, unknown>
      if (
        item["type"] === "compaction" ||
        item["type"] === "compaction_summary" ||
        typeof item["encrypted_content"] === "string"
      ) {
        encryptedItems.push(item)
      }
      const extracted = extractTextFromResponsesOutputItem(item)
      if (extracted.length > 0) textParts.push(extracted)
    }
    const summary =
      textParts.join("\n\n").trim() ||
      (encryptedItems.length > 0
        ? `[Encrypted responses compaction checkpoint (${encryptedItems.length} item${encryptedItems.length === 1 ? "" : "s"})]`
        : "")
    if (summary.length === 0 && encryptedItems.length === 0)
      return { ok: false, summary: "", encryptedCompactionItems: [] }
    return { ok: true, summary, encryptedCompactionItems: encryptedItems }
  } catch {
    return { ok: false, summary: "", encryptedCompactionItems: [] }
  } finally {
    clearTimeout(timer)
    if (options.signal) options.signal.removeEventListener("abort", onParentAbort)
  }
}
export interface CreatePsionicBackgroundSummarizerOptions {
  readonly resolveContext?:
    | ((sessionId: string) => ActiveSessionStepContext | undefined)
    | undefined
  readonly llmEndpoint?: CompactionEndpointLike | undefined
  readonly llmFetchImpl?: typeof fetch | undefined
  readonly llmCaller?:
    | ((input: {
        readonly compactionPrompt: string
        readonly signal: AbortSignal
      }) => Promise<string>)
    | undefined
  readonly timeoutMs?: number | undefined
  readonly bindings?: CompactionRuntimeBindings | undefined
}
export function createPsionicBackgroundSummarizer(
  options: CreatePsionicBackgroundSummarizerOptions = {}
): NonNullable<SpeculativeCompactionConfig["summarizeAsync"]> {
  return async (summaryInput): Promise<SpeculativeSummarizeResult> => {
    await Promise.resolve()
    const bindings = options.bindings ?? EMPTY_COMPACTION_RUNTIME_BINDINGS
    const ctx = options.resolveContext?.(summaryInput.sessionId)
    const activeEndpoint = ctx?.endpoint ?? options.llmEndpoint
    if (activeEndpoint && bindings.supportsResponsesCompact?.(activeEndpoint)) {
      const compactRes = await requestResponsesCompactEndpoint(
        activeEndpoint,
        ctx?.historyMessages ?? [],
        {
          fetchImpl: ctx?.fetchImpl ?? options.llmFetchImpl,
          signal: ctx?.signal,
          timeoutMs: options.timeoutMs,
          bindings
        }
      )
      if (compactRes.ok) {
        return {
          summary: compactRes.summary,
          ...(compactRes.encryptedCompactionItems.length > 0
            ? { encryptedCompactionItems: compactRes.encryptedCompactionItems }
            : {})
        }
      }
    }
    const canCallAsyncLlm =
      ctx?.singleSlotLocal !== true &&
      (options.llmCaller !== undefined || options.llmEndpoint !== undefined)
    if (canCallAsyncLlm) {
      const abortCtrl = new AbortController()
      const timeoutMs = Math.max(250, Math.floor(options.timeoutMs ?? 8_000))
      const timer = setTimeout(
        () => abortCtrl.abort(new Error("background summary timeout")),
        timeoutMs
      )
      timer.unref?.()
      try {
        if (options.llmCaller) {
          const text = (
            await options.llmCaller({
              compactionPrompt: summaryInput.compactionPrompt,
              signal: abortCtrl.signal
            })
          ).trim()
          if (text.length > 0) return text
        } else if (
          options.llmEndpoint &&
          !isSingleSlotLocalEndpointLike(options.llmEndpoint) &&
          bindings.requestNonStreamingSummaryAsync
        ) {
          const completion = await bindings.requestNonStreamingSummaryAsync(
            options.llmEndpoint,
            [
              {
                role: "system",
                content:
                  "Summarize the earlier engineering conversation concisely while preserving user goals, constraints, touched files, and verified outcomes."
              },
              { role: "user", content: summaryInput.compactionPrompt }
            ],
            { fetchImpl: options.llmFetchImpl, signal: abortCtrl.signal }
          )
          if (completion.text.trim().length > 0) return completion.text.trim()
        }
      } catch {
      } finally {
        clearTimeout(timer)
      }
    }
    return buildCompactBenchSummary({
      messages: summaryInput.compactableMessages,
      cwd: summaryInput.cwd,
      trackedFiles: [],
      trackedCmds: [],
      editEpoch: 0,
      includeMemTrace: false,
      includeWorkingSet: false,
      contextWindowTokens: summaryInput.contextWindowTokens,
      pinnedUserGoal: summaryInput.pinnedUserGoal,
      pinnedUserConstraints: summaryInput.pinnedUserConstraints,
      initialDirtyPaths: summaryInput.initialDirtyPaths
    }).summary
  }
}
export const DEFAULT_WARM_CACHE_MIN_PROMPT_TOKENS = 100_000
export const CACHE_TTL_5M_MS = 5 * 60_000
export const CACHE_TTL_1H_MS = 60 * 60_000
export const WARM_CACHE_PRE_TTL_5M_DELAY_MS = 250_000
export const WARM_CACHE_PRE_TTL_1H_DELAY_MS = 50 * 60_000
export function computeWarmCachePreTtlDelayMs(cacheTtlMs: number = CACHE_TTL_5M_MS): number {
  const cleanTtl = Math.max(12, Math.floor(cacheTtlMs))
  if (cleanTtl === CACHE_TTL_1H_MS) return WARM_CACHE_PRE_TTL_1H_DELAY_MS
  if (cleanTtl === CACHE_TTL_5M_MS) return WARM_CACHE_PRE_TTL_5M_DELAY_MS
  return Math.max(10, Math.floor((cleanTtl * 5) / 6))
}
export interface ArmWarmCacheIdleCompactionInput {
  readonly sessionId: string
  readonly estimatedPromptTokens: number
  readonly cacheTtlMs?: number | undefined
  readonly delayMs?: number | undefined
  readonly runWarmCompaction: () => void | Promise<void>
}
export interface ArmWarmCacheIdleOutcome {
  readonly armed: boolean
  readonly delayMs?: number | undefined
  readonly cacheTtlMs?: number | undefined
  readonly reason?: "disabled" | "disposed" | "below_token_threshold" | undefined
}
export class WarmCacheIdleCompactor {
  readonly enabled: boolean
  readonly minPromptTokens: number
  readonly defaultCacheTtlMs: number
  private readonly delayMsOverride: number | undefined
  private readonly now: () => number
  private onArmed: (() => void) | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private generation = 0
  private activeSessionId: string | undefined
  private activeEstimatedTokens = 0
  private activeCacheTtlMs = CACHE_TTL_5M_MS
  private activeDelayMs: number | undefined
  private activeCallback: (() => void | Promise<void>) | undefined
  private triggeredForCurrentEpoch = false
  private triggerCount = 0
  private preCronWakeupTriggerCount = 0
  private disposed = false
  constructor(options: WarmCacheIdleCompactorOptions = {}) {
    this.enabled = options.enabled !== false
    this.minPromptTokens = Math.max(
      1,
      Math.floor(options.minPromptTokens ?? DEFAULT_WARM_CACHE_MIN_PROMPT_TOKENS)
    )
    this.defaultCacheTtlMs = Math.max(12, Math.floor(options.cacheTtlMs ?? CACHE_TTL_5M_MS))
    this.delayMsOverride =
      options.delayMsOverride !== undefined && Number.isFinite(options.delayMsOverride)
        ? Math.max(1, Math.floor(options.delayMsOverride))
        : undefined
    this.now = options.now ?? (() => Date.now())
    this.onArmed = options.onArmed
  }
  setOnArmed(cb: (() => void) | undefined): void {
    this.onArmed = cb
  }
  isArmed(): boolean {
    return this.timer !== undefined
  }
  isDisposed(): boolean {
    return this.disposed
  }
  getPendingDelayMs(): number | undefined {
    return this.timer !== undefined ? this.activeDelayMs : undefined
  }
  getActiveSessionId(): string | undefined {
    return this.activeSessionId
  }
  getTriggerCount(): number {
    return this.triggerCount
  }
  getPreCronWakeupTriggerCount(): number {
    return this.preCronWakeupTriggerCount
  }
  armAfterTurn(input: ArmWarmCacheIdleCompactionInput): ArmWarmCacheIdleOutcome {
    this.cancel()
    if (this.disposed) return { armed: false, reason: "disposed" }
    if (!this.enabled) return { armed: false, reason: "disabled" }
    if (input.estimatedPromptTokens < this.minPromptTokens) {
      this.activeCallback = undefined
      this.activeEstimatedTokens = input.estimatedPromptTokens
      return { armed: false, reason: "below_token_threshold" }
    }
    const cacheTtlMs = Math.max(12, Math.floor(input.cacheTtlMs ?? this.defaultCacheTtlMs))
    const delayMs =
      input.delayMs !== undefined
        ? Math.max(1, Math.floor(input.delayMs))
        : (this.delayMsOverride ?? computeWarmCachePreTtlDelayMs(cacheTtlMs))
    const gen = ++this.generation
    this.activeSessionId = input.sessionId
    this.activeEstimatedTokens = input.estimatedPromptTokens
    this.activeCacheTtlMs = cacheTtlMs
    this.activeDelayMs = delayMs
    this.activeCallback = input.runWarmCompaction
    this.triggeredForCurrentEpoch = false
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.activeDelayMs = undefined
      if (this.disposed || this.generation !== gen || this.triggeredForCurrentEpoch) return
      this.triggeredForCurrentEpoch = true
      this.triggerCount += 1
      const cb = this.activeCallback
      this.activeCallback = undefined
      if (cb) void Promise.resolve(cb()).catch(() => {})
    }, delayMs)
    this.timer.unref?.()
    this.onArmed?.()
    return { armed: true, delayMs, cacheTtlMs }
  }
  async evaluatePreCronWakeup(event: PreWakeupWarmCacheCheckEventLike): Promise<boolean> {
    if (this.disposed || !this.enabled || this.triggeredForCurrentEpoch) return false
    if (!this.activeCallback || this.activeEstimatedTokens < this.minPromptTokens) return false
    const nowMs = event.nowMs ?? this.now()
    if (Math.max(0, event.earliestNextFireAtMs - nowMs) < this.activeCacheTtlMs) return false
    const cb = this.activeCallback
    this.cancel()
    this.triggeredForCurrentEpoch = true
    this.triggerCount += 1
    this.preCronWakeupTriggerCount += 1
    await Promise.resolve(cb())
    return true
  }
  notifyTurnStarted(): void {
    this.cancel()
  }
  cancel(): void {
    this.generation += 1
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    this.activeDelayMs = undefined
    this.activeCallback = undefined
    this.activeSessionId = undefined
  }
  dispose(): void {
    this.disposed = true
    this.cancel()
  }
}
