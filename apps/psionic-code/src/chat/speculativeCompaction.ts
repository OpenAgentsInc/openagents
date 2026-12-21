/**
 * Layer 2 — Background Speculative Compaction controller for Psionic Code (#14753).
 *
 * Adapts `@openagentsinc/agent/speculativeCompaction.ts` (`SpeculativeCompactionOrchestrator`)
 * to Psionic Code's `ChatMessage` history:
 * - Crosses `startRatio` (default `0.78`): snapshots `messages[0..K]` (`prefixDigest`) and kicks
 *   off a non-blocking, cancellation-safe background summary (single in-flight per session).
 * - Crosses `persistRatio` (default `0.91`): verifies `prefixDigest` against current `messages[0..K]`
 *   and atomically swaps in `[checkpointMsg, ...tailMessages]` with `repairToolPairInvariants`,
 *   without stalling on a synchronous summary LLM call and without mutating the static prompt prefix.
 * - If the prefix diverged (rewound/edited), invalidates cleanly and falls back to normal compaction.
 */
import path from "node:path"
import type * as Effect from "effect/Effect"
import {
  buildCompactBenchSummary,
  computeTrackedRepoHash,
  createEmptyHarnessDiagnostics,
  type CompactableMessage,
  type OaHarnessDiagnostics,
  type TrackedWorkspaceCmd,
  type TrackedWorkspaceFile
} from "@openagentsinc/agent/oaHarnessCore.ts"
import {
  computeCompactionPrefixDigest,
  DEFAULT_SPECULATIVE_PERSIST_RATIO,
  DEFAULT_SPECULATIVE_START_RATIO,
  PendingCompactionStore,
  SpeculativeCompactionOrchestrator,
  type SpeculativeCompactionConfig,
  type SpeculativeCompactionSnapshot,
  type SpeculativeStepOutcome,
  type SpeculativeSummarizeResult
} from "@openagentsinc/agent/speculativeCompaction.ts"
import type { PreWakeupWarmCacheCheckEvent } from "../runtime/scheduler.ts"
import type { FileStateCache } from "../tools/workspaceTools.ts"
import { estimateHistoryTokens, repairToolPairInvariants } from "./compaction.ts"
import {
  isSingleSlotLocalEndpoint,
  requestNonStreamingChatTurn,
  serializeResponsesInput,
  supportsResponsesCompactEndpoint,
  type ChatEndpoint,
  type ChatMessage
} from "./provider.ts"

export {
  computeCompactionPrefixDigest,
  DEFAULT_SPECULATIVE_PERSIST_RATIO,
  DEFAULT_SPECULATIVE_START_RATIO,
  PendingCompactionStore,
  SpeculativeCompactionOrchestrator,
  type SpeculativeCompactionConfig,
  type SpeculativeCompactionSnapshot,
  type SpeculativeStepOutcome,
  type SpeculativeSummarizeResult
}

export interface WarmCacheIdleCompactorOptions {
  readonly enabled?: boolean | undefined
  readonly minPromptTokens?: number | undefined
  readonly cacheTtlMs?: number | undefined
  readonly delayMsOverride?: number | undefined
  readonly now?: (() => number) | undefined
  readonly onArmed?: (() => void) | undefined
}

export interface PsionicSpeculativeCompactionOptions {
  readonly enabled?: boolean | undefined
  readonly startRatio?: number | undefined
  readonly persistRatio?: number | undefined
  readonly minGrowthTokensAfterCompaction?: number | undefined
  readonly includeMemTrace?: boolean | undefined
  readonly includeWorkingSet?: boolean | undefined
  readonly summarizeAsync?: SpeculativeCompactionConfig["summarizeAsync"]
  readonly warmCacheIdle?: WarmCacheIdleCompactorOptions | undefined
}

export function chatMessagesToCompactable(
  messages: ReadonlyArray<ChatMessage>
): ReadonlyArray<CompactableMessage> {
  return messages.map((msg) => ({
    role: msg.role,
    text: msg.content,
    ...(msg.toolCalls && msg.toolCalls.length > 0
      ? {
          toolCalls: msg.toolCalls.map((tc) => ({
            name: tc.name,
            args: tc.arguments
          }))
        }
      : {}),
    ...(msg.role === "tool"
      ? {
          toolResults: [
            {
              name: msg.toolName ?? "tool",
              text: msg.content,
              isError: msg.content.startsWith("Error:") || msg.content.startsWith("Blocked ")
            }
          ]
        }
      : {})
  }))
}

export function buildSpeculativeCheckpointChatMessage(
  checkpointText: string,
  encryptedCompactionItems?: ReadonlyArray<Record<string, unknown>>
): ChatMessage {
  const firstEncrypted = encryptedCompactionItems?.find(
    (item) => typeof item["encrypted_content"] === "string" && item["encrypted_content"].length > 0
  )
  const encStr =
    firstEncrypted && typeof firstEncrypted["encrypted_content"] === "string"
      ? firstEncrypted["encrypted_content"]
      : undefined
  const itemId =
    firstEncrypted && typeof firstEncrypted["id"] === "string" ? firstEncrypted["id"] : undefined
  return {
    role: "user",
    content: checkpointText,
    ...(encStr !== undefined ? { reasoningEncryptedContent: encStr } : {}),
    ...(itemId !== undefined ? { reasoningItemId: itemId } : {})
  }
}

export function fileStateCacheToTrackedFiles(
  cache: FileStateCache | undefined,
  cwd: string
): ReadonlyArray<TrackedWorkspaceFile> {
  if (!cache) return []
  const resolvedCwd = path.resolve(cwd)
  return cache.values().map((entry, idx): TrackedWorkspaceFile => {
    const absPath = entry.path
    const relRaw = path.relative(resolvedCwd, absPath)
    const relPath =
      relRaw.length > 0 && !relRaw.startsWith("..") && !path.isAbsolute(relRaw)
        ? relRaw
        : absPath
    const edited = entry.lastOp === "write" || entry.lastOp === "edit"
    const diskHash =
      entry.size > 512 * 1024
        ? `size:${entry.size}:mtime:${Math.floor(entry.mtimeMs)}`
        : entry.contentHash.slice(0, 16)
    return {
      relPath,
      absPath,
      edited,
      editCount: edited ? 1 : 0,
      recencySeq: idx + 1,
      existsAtLastTouch: true,
      diskHash
    }
  })
}

export function extractTrackedCommandsFromHistory(
  messages: ReadonlyArray<ChatMessage>,
  trackedFiles: ReadonlyArray<TrackedWorkspaceFile>
): { readonly commands: ReadonlyArray<TrackedWorkspaceCmd>; readonly editEpoch: number } {
  const repoHash = trackedFiles.length > 0 ? computeTrackedRepoHash(trackedFiles) : ""
  const pendingCmdByCallId = new Map<string, { readonly command: string; readonly epoch: number }>()
  const commands: Array<TrackedWorkspaceCmd> = []
  let editEpoch = 0
  for (const msg of messages) {
    if (msg.role === "assistant" && Array.isArray(msg.toolCalls)) {
      for (const tc of msg.toolCalls) {
        if (tc.name === "write" || tc.name === "edit") {
          editEpoch += 1
        } else if (tc.name === "bash" && tc.id) {
          try {
            const parsed = JSON.parse(tc.arguments) as Record<string, unknown>
            const cmd = typeof parsed["command"] === "string" ? parsed["command"].trim() : ""
            if (cmd.length > 0) {
              pendingCmdByCallId.set(tc.id, { command: cmd, epoch: editEpoch })
            }
          } catch {
            // Ignore malformed tool args
          }
        }
      }
    } else if (msg.role === "tool" && msg.toolCallId) {
      const pending = pendingCmdByCallId.get(msg.toolCallId)
      if (pending) {
        pendingCmdByCallId.delete(msg.toolCallId)
        const exitOk =
          !msg.content.startsWith("Error:") &&
          !msg.content.startsWith("Command failed") &&
          !/\bexit[_\s]code[=:\s]+[1-9]\d*/i.test(msg.content)
        commands.push({
          command: pending.command,
          exitOk,
          editEpoch: pending.epoch,
          repoHash
        })
      }
    }
  }
  return { commands, editEpoch }
}

export interface PsionicSpeculativeEvaluateInput {
  readonly sessionId: string
  readonly historyMessages: ReadonlyArray<ChatMessage>
  readonly estimatedPromptTokens: number
  readonly contextWindowTokens: number
  readonly cwd: string
  readonly pinnedUserGoal?: string | undefined
  readonly singleSlotLocal?: boolean | undefined
  readonly foregroundTurnActive?: boolean | undefined
  readonly includeMemTrace?: boolean | undefined
  readonly includeWorkingSet?: boolean | undefined
  readonly fileStateCache?: FileStateCache | undefined
  readonly trackedFiles?: ReadonlyArray<TrackedWorkspaceFile> | undefined
  readonly trackedCmds?: ReadonlyArray<TrackedWorkspaceCmd> | undefined
  readonly editEpoch?: number | undefined
  readonly endpoint?: ChatEndpoint | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly signal?: AbortSignal | undefined
  readonly runEffectPromise?: (<A, E>(eff: Effect.Effect<A, E>) => Promise<A>) | undefined
}

export type PsionicSpeculativeOutcome =
  | { readonly action: "disabled" }
  | { readonly action: "none" }
  | {
      readonly action: "started_background"
      readonly snapshotCount: number
      readonly snapshotPrefixDigest: string
    }
  | {
      readonly action: "discarded_stale"
      readonly reason: string
    }
  | {
      readonly action: "growth_guarded"
      readonly growthTokens: number
      readonly requiredGrowthTokens: number
    }
  | {
      readonly action: "committed_cutover"
      readonly messages: ReadonlyArray<ChatMessage>
      readonly summary: string
      readonly encryptedCompactionItems?: ReadonlyArray<Record<string, unknown>> | undefined
      readonly driftCount: number
      readonly restoredFiles: number
      readonly beforeMessages: number
      readonly afterMessages: number
      readonly beforeTokens: number
      readonly afterTokens: number
      readonly snapshotCount: number
      readonly snapshotPrefixDigest: string
      readonly preservedTailCount: number
      readonly cutoverDurationMs: number
      readonly timeSavedMs: number
    }

interface ActiveSessionStepContext {
  readonly endpoint?: ChatEndpoint | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly signal?: AbortSignal | undefined
  readonly singleSlotLocal?: boolean | undefined
  readonly historyMessages: ReadonlyArray<ChatMessage>
  readonly runEffectPromise?: (<A, E>(eff: Effect.Effect<A, E>) => Promise<A>) | undefined
}

export class PsionicSpeculativeCompactionController {
  readonly enabled: boolean
  readonly startRatio: number
  readonly persistRatio: number
  readonly includeMemTrace: boolean
  readonly includeWorkingSet: boolean
  readonly orchestrator: SpeculativeCompactionOrchestrator
  readonly diagnostics: OaHarnessDiagnostics
  readonly idleCompactor: WarmCacheIdleCompactor
  private readonly suppressedSessions = new Set<string>()
  private readonly sessionContexts = new Map<string, ActiveSessionStepContext>()
  private suppressedSingleSlotLlmCount = 0

  constructor(options: PsionicSpeculativeCompactionOptions = {}) {
    this.enabled = options.enabled !== false
    this.startRatio = options.startRatio ?? DEFAULT_SPECULATIVE_START_RATIO
    this.persistRatio = Math.max(
      this.startRatio + 1e-6,
      options.persistRatio ?? DEFAULT_SPECULATIVE_PERSIST_RATIO
    )
    this.includeMemTrace = options.includeMemTrace ?? true
    this.includeWorkingSet = options.includeWorkingSet ?? true
    this.idleCompactor = new WarmCacheIdleCompactor(options.warmCacheIdle)
    const rawSummarizeAsync =
      options.summarizeAsync ??
      createPsionicBackgroundSummarizer({
        resolveContext: (sessionId) => this.sessionContexts.get(sessionId)
      })
    const guardedSummarizeAsync: SpeculativeCompactionConfig["summarizeAsync"] = async (
      summaryInput
    ) => {
      if (this.suppressedSessions.delete(summaryInput.sessionId)) {
        this.suppressedSingleSlotLlmCount += 1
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
      return rawSummarizeAsync(summaryInput)
    }
    this.orchestrator = new SpeculativeCompactionOrchestrator({
      startRatio: this.startRatio,
      persistRatio: this.persistRatio,
      minGrowthTokensAfterCompaction: options.minGrowthTokensAfterCompaction,
      summarizeAsync: guardedSummarizeAsync
    })
    this.diagnostics = createEmptyHarnessDiagnostics()
  }

  getSuppressedSingleSlotLlmCount(): number {
    return this.suppressedSingleSlotLlmCount
  }

  notifyTurnStarted(): void {
    this.idleCompactor.notifyTurnStarted()
  }

  dispose(): void {
    this.idleCompactor.dispose()
    this.sessionContexts.clear()
    this.suppressedSessions.clear()
  }

  evaluateStep(input: PsionicSpeculativeEvaluateInput): PsionicSpeculativeOutcome {
    if (!this.enabled) {
      return { action: "disabled" }
    }
    const beforeMessages = input.historyMessages.length
    const beforeTokens = estimateHistoryTokens(input.historyMessages)

    const resolvedSingleSlot =
      input.singleSlotLocal ??
      (input.endpoint ? isSingleSlotLocalEndpoint(input.endpoint) : false)
    const shouldSuppressSingleSlotLlm =
      resolvedSingleSlot === true && input.foregroundTurnActive === true
    if (!this.hasInFlight(input.sessionId)) {
      if (shouldSuppressSingleSlotLlm) {
        this.suppressedSessions.add(input.sessionId)
      } else {
        this.suppressedSessions.delete(input.sessionId)
      }
      this.sessionContexts.set(input.sessionId, {
        endpoint: input.endpoint,
        fetchImpl: input.fetchImpl,
        signal: input.signal,
        singleSlotLocal: resolvedSingleSlot,
        historyMessages: input.historyMessages,
        runEffectPromise: input.runEffectPromise
      })
    }

    const trackedFiles =
      input.trackedFiles ?? fileStateCacheToTrackedFiles(input.fileStateCache, input.cwd)
    const derivedCmds =
      input.trackedCmds === undefined || input.editEpoch === undefined
        ? extractTrackedCommandsFromHistory(input.historyMessages, trackedFiles)
        : undefined
    const trackedCmds = input.trackedCmds ?? derivedCmds?.commands ?? []
    const editEpoch = input.editEpoch ?? derivedCmds?.editEpoch ?? 0
    const useRichCutoverContext = input.contextWindowTokens >= 4_096
    const effectiveIncludeMemTrace =
      input.includeMemTrace ?? (useRichCutoverContext ? this.includeMemTrace : false)
    const effectiveIncludeWorkingSet =
      input.includeWorkingSet ?? (useRichCutoverContext ? this.includeWorkingSet : false)

    const outcome = this.orchestrator.evaluateContextStep<ChatMessage>({
      sessionId: input.sessionId,
      messages: input.historyMessages,
      toCompactable: chatMessagesToCompactable,
      buildCheckpointMessage: (checkpointText, _tpl, encryptedItems) =>
        buildSpeculativeCheckpointChatMessage(checkpointText, encryptedItems),
      estimatedPromptTokens: input.estimatedPromptTokens,
      contextWindowTokens: input.contextWindowTokens,
      cwd: input.cwd,
      trackedFiles,
      trackedCmds,
      editEpoch,
      includeMemTrace: effectiveIncludeMemTrace,
      includeWorkingSet: effectiveIncludeWorkingSet,
      pinnedUserGoal: input.pinnedUserGoal,
      diagnostics: this.diagnostics
    })
    if (outcome.action !== "started_background" && !this.hasInFlight(input.sessionId)) {
      this.suppressedSessions.delete(input.sessionId)
      this.sessionContexts.delete(input.sessionId)
    }

    if (outcome.action === "committed_cutover") {
      const repaired = repairToolPairInvariants(outcome.messages)
      const afterTokens = estimateHistoryTokens(repaired)
      return {
        action: "committed_cutover",
        messages: repaired,
        summary: outcome.summary,
        ...(outcome.encryptedCompactionItems !== undefined
          ? { encryptedCompactionItems: outcome.encryptedCompactionItems }
          : {}),
        driftCount: outcome.driftCount,
        restoredFiles: outcome.restoredFiles,
        beforeMessages,
        afterMessages: repaired.length,
        beforeTokens,
        afterTokens,
        snapshotCount: outcome.snapshotCount,
        snapshotPrefixDigest: outcome.snapshotPrefixDigest,
        preservedTailCount: outcome.preservedTailCount,
        cutoverDurationMs: outcome.cutoverDurationMs,
        timeSavedMs: outcome.timeSavedMs
      }
    }

    return outcome
  }

  validatePrefixOrDiscard(
    sessionId: string,
    historyMessages: ReadonlyArray<ChatMessage>
  ): { readonly discarded: boolean; readonly reason: string } {
    return this.orchestrator.validatePrefixOrDiscard(sessionId, historyMessages, this.diagnostics)
  }

  getCompletedSnapshot(sessionId: string): SpeculativeCompactionSnapshot | undefined {
    return this.orchestrator.store.getCompleted(sessionId)
  }

  hasInFlight(sessionId: string): boolean {
    return this.orchestrator.store.getInFlight(sessionId) !== undefined
  }

  hasActiveSnapshot(sessionId: string): boolean {
    return this.orchestrator.hasActiveSnapshot(sessionId)
  }

  waitForInFlight(sessionId: string): Promise<SpeculativeCompactionSnapshot | null> {
    return this.orchestrator.waitForInFlight(sessionId)
  }

  recordCompactionCommitted(
    sessionId: string,
    postCompactionMessageCount: number,
    postCompactionTokens: number
  ): void {
    this.orchestrator.recordCompactionCommitted(
      sessionId,
      postCompactionMessageCount,
      postCompactionTokens
    )
  }

  clearSession(sessionId: string): void {
    this.suppressedSessions.delete(sessionId)
    this.sessionContexts.delete(sessionId)
    this.idleCompactor.cancel()
    this.orchestrator.clearSession(sessionId)
  }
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
      if (typeof part === "string" && part.trim().length > 0) {
        parts.push(part.trim())
      } else if (typeof part === "object" && part !== null && !Array.isArray(part)) {
        const rec = part as Record<string, unknown>
        if (typeof rec["text"] === "string" && rec["text"].trim().length > 0) {
          parts.push(rec["text"].trim())
        }
      }
    }
    return parts.join("\n").trim()
  }
  return ""
}

export async function requestResponsesCompactEndpoint(
  endpoint: ChatEndpoint,
  historyMessages: ReadonlyArray<ChatMessage>,
  options: {
    readonly fetchImpl?: typeof fetch | undefined
    readonly signal?: AbortSignal | undefined
    readonly timeoutMs?: number | undefined
  } = {}
): Promise<ResponsesCompactEndpointResult> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch
  const normalizedBase = endpoint.baseUrl.trim().replace(/\/+$/, "")
  const compactUrl = normalizedBase.endsWith("/responses")
    ? `${normalizedBase}/compact`
    : `${normalizedBase}/responses/compact`
  const serialized = serializeResponsesInput(historyMessages)
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json"
  })
  if (endpoint.headers) {
    for (const [k, v] of Object.entries(endpoint.headers)) {
      headers.set(k, v)
    }
  }
  if (endpoint.apiKey && endpoint.apiKey.trim().length > 0) {
    headers.set("authorization", `Bearer ${endpoint.apiKey.trim()}`)
  }

  const controller = new AbortController()
  const onParentAbort = (): void => controller.abort(options.signal?.reason)
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort(options.signal.reason)
    } else {
      options.signal.addEventListener("abort", onParentAbort, { once: true })
    }
  }
  const timeoutMs = Math.max(250, Math.floor(options.timeoutMs ?? 8_000))
  const timer = setTimeout(() => controller.abort(new Error("responses/compact timeout")), timeoutMs)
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
    if (!response.ok) {
      return { ok: false, summary: "", encryptedCompactionItems: [] }
    }
    const parsed: unknown = await response.json()
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, summary: "", encryptedCompactionItems: [] }
    }
    const rec = parsed as Record<string, unknown>
    const outputItems = Array.isArray(rec["output"]) ? rec["output"] : []
    const encryptedItems: Array<Record<string, unknown>> = []
    const textParts: Array<string> = []
    if (typeof rec["summary"] === "string" && rec["summary"].trim().length > 0) {
      textParts.push(rec["summary"].trim())
    }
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
      if (extracted.length > 0) {
        textParts.push(extracted)
      }
    }
    const summary =
      textParts.join("\n\n").trim() ||
      (encryptedItems.length > 0
        ? `[Encrypted responses compaction checkpoint (${encryptedItems.length} item${encryptedItems.length === 1 ? "" : "s"})]`
        : "")
    if (summary.length === 0 && encryptedItems.length === 0) {
      return { ok: false, summary: "", encryptedCompactionItems: [] }
    }
    return {
      ok: true,
      summary,
      encryptedCompactionItems: encryptedItems
    }
  } catch {
    return { ok: false, summary: "", encryptedCompactionItems: [] }
  } finally {
    clearTimeout(timer)
    if (options.signal) {
      options.signal.removeEventListener("abort", onParentAbort)
    }
  }
}

export interface CreatePsionicBackgroundSummarizerOptions {
  readonly resolveContext?: ((sessionId: string) => ActiveSessionStepContext | undefined) | undefined
  readonly llmEndpoint?: ChatEndpoint | undefined
  readonly llmFetchImpl?: typeof fetch | undefined
  readonly llmCaller?:
    | ((input: { readonly compactionPrompt: string; readonly signal: AbortSignal }) => Promise<string>)
    | undefined
  readonly runEffectPromise?: (<A, E>(eff: Effect.Effect<A, E>) => Promise<A>) | undefined
  readonly timeoutMs?: number | undefined
}

export function createPsionicBackgroundSummarizer(
  options: CreatePsionicBackgroundSummarizerOptions = {}
): NonNullable<SpeculativeCompactionConfig["summarizeAsync"]> {
  return async (summaryInput): Promise<SpeculativeSummarizeResult> => {
    await Promise.resolve()
    const ctx = options.resolveContext?.(summaryInput.sessionId)
    const activeEndpoint = ctx?.endpoint ?? options.llmEndpoint

    if (activeEndpoint && supportsResponsesCompactEndpoint(activeEndpoint)) {
      const compactRes = await requestResponsesCompactEndpoint(
        activeEndpoint,
        ctx?.historyMessages ?? [],
        {
          fetchImpl: ctx?.fetchImpl ?? options.llmFetchImpl,
          signal: ctx?.signal,
          timeoutMs: options.timeoutMs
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
      const timer = setTimeout(() => abortCtrl.abort(new Error("background summary timeout")), timeoutMs)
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
        } else if (options.llmEndpoint && !isSingleSlotLocalEndpoint(options.llmEndpoint)) {
          const runEff = ctx?.runEffectPromise ?? options.runEffectPromise
          if (runEff) {
            const completion = await runEff(
              requestNonStreamingChatTurn(
                options.llmEndpoint,
                [
                  {
                    role: "system",
                    content:
                      "Summarize the earlier engineering conversation concisely while preserving user goals, constraints, touched files, and verified outcomes."
                  },
                  { role: "user", content: summaryInput.compactionPrompt }
                ],
                {
                  toolChoice: "none",
                  fetchImpl: options.llmFetchImpl,
                  signal: abortCtrl.signal
                }
              )
            )
            if (completion.text.trim().length > 0) {
              return completion.text.trim()
            }
          }
        }
      } catch {
        // Fall through to deterministic structured synthesis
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
    if (this.disposed) {
      return { armed: false, reason: "disposed" }
    }
    if (!this.enabled) {
      return { armed: false, reason: "disabled" }
    }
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
      if (cb) {
        void Promise.resolve(cb()).catch(() => {})
      }
    }, delayMs)
    this.timer.unref?.()
    this.onArmed?.()

    return { armed: true, delayMs, cacheTtlMs }
  }

  async evaluatePreCronWakeup(event: PreWakeupWarmCacheCheckEvent): Promise<boolean> {
    if (this.disposed || !this.enabled || this.triggeredForCurrentEpoch) return false
    if (!this.activeCallback || this.activeEstimatedTokens < this.minPromptTokens) return false
    const nowMs = event.nowMs ?? this.now()
    const gapMs = Math.max(0, event.earliestNextFireAtMs - nowMs)
    if (gapMs < this.activeCacheTtlMs) return false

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
