import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { ChatTurnEvent, resolveLocalEndpointSlotLimit } from "../providers/index.ts"
import {
  MAX_SUBAGENT_PROGRESS_DETAIL_CHARS,
  MAX_SUBAGENT_PROGRESS_FIELD_CHARS,
  SubagentLiveSummarizer,
  appendBoundedSubagentEntry,
  condensePurposeSummary,
  formatInstantToolActivity,
  sanitizeSubagentProgressLine,
  type SubagentProgressPayload,
  type SubagentProgressPhase,
  type SubagentRecord,
  type SubagentRuntimeHooks,
  type SubagentStatus,
  type SubagentTranscriptEntry
} from "./subagentLiveSummary.ts"
import {
  SubagentRegistry,
  acquireLocalEndpointSlotEffect,
  createChildAbortController,
  formatToolCount,
  localEndpointSlotGate
} from "./subagentPromptAndRegistry.ts"

export function streamIntoSubagentRecord(
  record: SubagentRecord,
  prompt: string,
  registry: SubagentRegistry | undefined,
  hooks: SubagentRuntimeHooks,
  beforeStreamTurn?: (() => Effect.Effect<void>) | undefined
): Effect.Effect<{
  readonly ok: boolean
  readonly error?: string | undefined
  readonly finalText: string
  readonly mutated: boolean
  readonly turnTools: number
  readonly turnTokens: number
  readonly inputTokens: number
  readonly cachedInputTokens: number
  readonly outputTokens: number
  readonly midTurnCompacts: number
}> {
  const childAbort = registry ? registry.resetAbort(record) : createChildAbortController()
  const onParentAbort = (): void => {
    childAbort.abort()
  }
  let releaseSlot: (() => void) | undefined
  let summarizer: SubagentLiveSummarizer | undefined
  return Effect.gen(function* () {
    record.abortController = childAbort
    record.status = "running"
    record.endTime = undefined
    const pushEntry = (entry: SubagentTranscriptEntry): void => {
      const dropped = appendBoundedSubagentEntry(record.entries, entry)
      if (dropped > 0) {
        record.droppedEntriesCount = (record.droppedEntriesCount ?? 0) + dropped
      }
    }
    pushEntry({ kind: "prompt", text: prompt })
    if (hooks.signal) {
      if (hooks.signal.aborted) {
        childAbort.abort()
      } else {
        hooks.signal.addEventListener("abort", onParentAbort, { once: true })
      }
    }
    let turnTools = 0
    let turnTokens = 0
    let turnInputTokens = 0
    let turnCachedInputTokens = 0
    let turnOutputTokens = 0
    let midTurnCompacts = 0
    let mutated = false
    let finalText = ""
    let activeThinking: Extract<SubagentTranscriptEntry, { readonly kind: "thinking" }> | undefined
    let activeReply: Extract<SubagentTranscriptEntry, { readonly kind: "reply" }> | undefined
    const toolEntries = new Map<
      string,
      Extract<SubagentTranscriptEntry, { readonly kind: "tool" }>
    >()
    let lastNotifyAt = 0
    const notify = (force = false): void => {
      const now = Date.now()
      if (!force && now - lastNotifyAt < 60) return
      lastNotifyAt = now
      registry?.notify()
    }
    const finalizeThinking = (): void => {
      if (!activeThinking || activeThinking.finalized) return
      activeThinking.finalized = true
      activeThinking.elapsedMs = Date.now() - activeThinking.startedAt
      activeThinking.text = activeThinking.text.trim()
      summarizer?.onThinkingFinalized()
    }
    const finalizeReply = (): void => {
      if (!activeReply) return
      activeReply.streaming = false
    }
    let hasAiSummary = false
    let currentRound = 1
    let completedToolsInRound = false
    const activeToolIds = new Set<string>()
    const draftedToolIndices = new Set<number>()
    const lastProgressHeartbeatAt = new Map<string, number>()
    const advanceRoundIfNeeded = (): void => {
      if (completedToolsInRound && activeToolIds.size === 0) {
        currentRound += 1
        completedToolsInRound = false
        draftedToolIndices.clear()
      }
    }
    const toolPrefix = (): string => (turnTools > 0 ? `${formatToolCount(turnTools)} · ` : "")
    const emitStructuredProgress = (
      phase: SubagentProgressPhase,
      rawDetail: string,
      opts: {
        readonly instantActivity?: string | undefined
        readonly toolName?: string | undefined
        readonly toolCallId?: string | undefined
        readonly toolSummary?: string | undefined
        readonly ok?: boolean | undefined
        readonly durationMs?: number | undefined
        readonly preview?: string | undefined
      } = {}
    ): void => {
      const now = Date.now()
      const detail = sanitizeSubagentProgressLine(rawDetail, MAX_SUBAGENT_PROGRESS_DETAIL_CHARS)
      const toolSummary =
        opts.toolSummary !== undefined
          ? sanitizeSubagentProgressLine(opts.toolSummary, MAX_SUBAGENT_PROGRESS_FIELD_CHARS)
          : undefined
      const preview =
        opts.preview !== undefined
          ? sanitizeSubagentProgressLine(opts.preview, MAX_SUBAGENT_PROGRESS_FIELD_CHARS)
          : undefined
      record.lastActivityAt = now
      record.progressSummary = detail
      if (opts.instantActivity !== undefined && !hasAiSummary) {
        record.activitySummary = opts.instantActivity
      }
      const payload: SubagentProgressPayload = {
        subagentId: String(record.id),
        subagentType: record.subagentType,
        model: record.model,
        round: currentRound,
        phase,
        detail,
        toolCount: turnTools,
        ...(opts.toolName !== undefined && opts.toolName.length > 0 ? { toolName: opts.toolName } : {}),
        ...(opts.toolCallId !== undefined && opts.toolCallId.length > 0
          ? { toolCallId: opts.toolCallId }
          : {}),
        ...(toolSummary !== undefined && toolSummary.length > 0 ? { toolSummary } : {}),
        ...(opts.ok !== undefined ? { ok: opts.ok } : {}),
        ...(opts.durationMs !== undefined ? { durationMs: Math.max(0, Math.round(opts.durationMs)) } : {}),
        ...(preview !== undefined && preview.length > 0 ? { preview } : {}),
        elapsedMs: Math.max(0, now - record.startTime)
      }
      hooks.onSubagentProgress?.(payload)
      hooks.onProgress?.(detail)
      notify(true)
    }
    const emitProgress = (detail: string, instantActivity?: string): void => {
      emitStructuredProgress("status", detail, { instantActivity })
    }
    record.purposeSummary =
      record.purposeSummary ?? condensePurposeSummary(record.description, record.prompt)
    if (beforeStreamTurn && !childAbort.signal.aborted) {
      yield* beforeStreamTurn()
    }
    const slotLimit = record.endpoint ? resolveLocalEndpointSlotLimit(record.endpoint) : undefined
    if (slotLimit !== undefined && record.endpoint) {
      if (localEndpointSlotGate.wouldQueue(record.endpoint.baseUrl, slotLimit)) {
        emitProgress(`${record.subagentType} · Queued for local slot…`, "Queued for local slot")
      }
      const acquired = yield* acquireLocalEndpointSlotEffect(
        record.endpoint.baseUrl,
        slotLimit,
        childAbort.signal
      )
      if (!acquired) {
        record.endTime = Date.now()
        record.activitySummary = undefined
        record.status = "stopped"
        record.progressSummary = "Stopped"
        notify(true)
        return {
          ok: false,
          error: "Subagent aborted while waiting for local endpoint slot.",
          finalText: "",
          mutated: false,
          turnTools: 0,
          turnTokens: 0,
          inputTokens: 0,
          cachedInputTokens: 0,
          outputTokens: 0,
          midTurnCompacts: 0
        }
      }
      releaseSlot = acquired
    }
    summarizer = record.summaryEndpoint
      ? new SubagentLiveSummarizer({
          record,
          endpoint: record.summaryEndpoint,
          singleSlotLocal: record.summarySingleSlot ?? false,
          signal: childAbort.signal,
          fetchImpl: hooks.fetchImpl,
          onUpdate: (update) => {
            record.lastActivityAt = Date.now()
            if (update.purpose) {
              record.purposeSummary = update.purpose
            }
            if (update.activity) {
              hasAiSummary = true
              record.activitySummary = update.activity
              emitStructuredProgress("status", `${toolPrefix()}${update.activity}`)
              return
            }
            notify(true)
          }
        })
      : undefined
    emitProgress(`${record.subagentType} · Working…`, "Starting up")
    const outcome = yield* record.session
      .streamTurn(prompt, {
        signal: childAbort.signal,
        fetchImpl: hooks.fetchImpl,
        onApprovalRequest: hooks.onApprovalRequest
      })
      .pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            record.lastActivityAt = Date.now()
            ChatTurnEvent.match(event, {
              ReasoningDelta: ({ text }) => {
                advanceRoundIfNeeded()
                if (!activeThinking) {
                  activeThinking = {
                    kind: "thinking",
                    text: "",
                    startedAt: Date.now(),
                    finalized: false
                  }
                  pushEntry(activeThinking)
                  emitProgress(`${toolPrefix()}Thinking…`, "Thinking…")
                }
                activeThinking.text += text
                summarizer?.noteActivity()
                hooks.onStreamEvent?.(event)
                notify(false)
              },
              Delta: ({ text }) => {
                advanceRoundIfNeeded()
                if (!activeReply) {
                  finalizeThinking()
                  activeReply = { kind: "reply", text: "", streaming: true }
                  pushEntry(activeReply)
                  emitProgress(`${toolPrefix()}Streaming…`, "Drafting response")
                }
                activeReply.text += text
                summarizer?.noteActivity()
                hooks.onStreamEvent?.(event)
                notify(false)
              },
              ToolCallDraft: ({ index, name }) => {
                advanceRoundIfNeeded()
                finalizeThinking()
                if (activeReply) {
                  activeReply.streaming = false
                }
                if (!draftedToolIndices.has(index)) {
                  draftedToolIndices.add(index)
                  emitStructuredProgress("status", `${toolPrefix()}preparing ${name}…`, {
                    toolName: name
                  })
                } else {
                  notify(false)
                }
              },
              ToolCallReady: () => {
                advanceRoundIfNeeded()
              },
              ToolCallStart: ({ id, name, summary }) => {
                finalizeThinking()
                finalizeReply()
                activeThinking = undefined
                activeReply = undefined
                const callIdStr = String(id)
                activeToolIds.add(callIdStr)
                const boundedSummary = sanitizeSubagentProgressLine(
                  summary,
                  MAX_SUBAGENT_PROGRESS_FIELD_CHARS
                )
                const entry: Extract<SubagentTranscriptEntry, { readonly kind: "tool" }> = {
                  kind: "tool",
                  id,
                  name,
                  summary: boundedSummary,
                  status: "running",
                  preview: "Running…"
                }
                toolEntries.set(callIdStr, entry)
                pushEntry(entry)
                const label = boundedSummary.length > 0 ? `${name}(${boundedSummary})` : `${name}()`
                const instant = formatInstantToolActivity(name, boundedSummary)
                if (!hasAiSummary) {
                  record.activitySummary = instant
                }
                summarizer?.noteActivity()
                emitStructuredProgress("tool_start", `${toolPrefix()}running ${label}…`, {
                  toolName: name,
                  toolCallId: callIdStr,
                  toolSummary: boundedSummary
                })
                hooks.onStreamEvent?.(event)
              },
              ToolCallProgress: ({ id, name, detail, chunk, elapsedMs }) => {
                const callIdStr = String(id)
                const entry = toolEntries.get(callIdStr)
                const boundedSnippet = sanitizeSubagentProgressLine(
                  detail,
                  MAX_SUBAGENT_PROGRESS_FIELD_CHARS
                )
                if (entry && boundedSnippet.length > 0) {
                  entry.preview = boundedSnippet
                }
                summarizer?.noteActivity()
                // Never dump raw multi-KB stdout/stderr chunks to the parent stream.
                if (chunk !== undefined) {
                  notify(false)
                  return
                }
                const now = Date.now()
                if (elapsedMs !== undefined) {
                  const prevAt = lastProgressHeartbeatAt.get(callIdStr) ?? 0
                  if (now - prevAt < 1_000) {
                    notify(false)
                    return
                  }
                  lastProgressHeartbeatAt.set(callIdStr, now)
                }
                const effectiveToolName = name || entry?.name || "tool"
                const progressDetail =
                  boundedSnippet.length > 0
                    ? `${toolPrefix()}${effectiveToolName}: ${boundedSnippet}`
                    : `${toolPrefix()}${effectiveToolName} running…`
                emitStructuredProgress("tool_progress", progressDetail, {
                  toolName: effectiveToolName,
                  toolCallId: callIdStr,
                  toolSummary: entry?.summary
                })
                hooks.onStreamEvent?.(event)
              },
              SystemOneNotice: ({ component, summary }) => {
                if (component === "round_discard") {
                  if (activeThinking) {
                    const idx = record.entries.lastIndexOf(activeThinking)
                    if (idx !== -1) record.entries.splice(idx, 1)
                    activeThinking = undefined
                  }
                  if (activeReply) {
                    const idx = record.entries.lastIndexOf(activeReply)
                    if (idx !== -1) record.entries.splice(idx, 1)
                    activeReply = undefined
                  }
                  notify(true)
                  return
                }
                if (component === "round_advance") {
                  finalizeThinking()
                  finalizeReply()
                  activeThinking = undefined
                  activeReply = undefined
                  currentRound += 1
                  completedToolsInRound = false
                  draftedToolIndices.clear()
                  notify(true)
                  return
                }
                if (component === "mid_turn_compact" || /mid[-_ ]?turn/i.test(component)) {
                  midTurnCompacts += 1
                }
                if (summary.trim().length > 0) emitProgress(summary)
              },
              ToolCallResult: ({ id, name, summary, preview, ok, durationMs, mutated: m }) => {
                turnTools += 1
                record.toolCount += 1
                const callIdStr = String(id)
                activeToolIds.delete(callIdStr)
                lastProgressHeartbeatAt.delete(callIdStr)
                completedToolsInRound = true
                if (m === true) {
                  mutated = true
                }
                const boundedSummary = sanitizeSubagentProgressLine(
                  summary,
                  MAX_SUBAGENT_PROGRESS_FIELD_CHARS
                )
                const boundedPreview = sanitizeSubagentProgressLine(
                  preview,
                  MAX_SUBAGENT_PROGRESS_FIELD_CHARS
                )
                const existing = toolEntries.get(callIdStr)
                if (existing) {
                  existing.status = ok ? "ok" : "error"
                  existing.preview = boundedPreview
                  existing.durationMs = durationMs
                } else {
                  pushEntry({
                    kind: "tool",
                    id,
                    name,
                    summary: boundedSummary,
                    status: ok ? "ok" : "error",
                    preview: boundedPreview,
                    durationMs
                  })
                }
                summarizer?.onToolCompleted()
                const label = boundedSummary.length > 0 ? `${name}(${boundedSummary})` : `${name}()`
                const statusWord = ok ? "ok" : "error"
                const durText = `${Math.max(0, Math.round(durationMs))}ms`
                const previewSuffix = boundedPreview.length > 0 ? ` · ${boundedPreview}` : ""
                emitStructuredProgress(
                  "tool_result",
                  `${formatToolCount(turnTools)} · ${label} ${statusWord} (${durText})${previewSuffix}`,
                  {
                    toolName: name,
                    toolCallId: callIdStr,
                    toolSummary: boundedSummary,
                    ok,
                    durationMs,
                    preview: boundedPreview
                  }
                )
                hooks.onStreamEvent?.(event)
              },
              Done: ({ text, reasoning, usage }) => {
                if (reasoning.length > 0 && !activeThinking && turnTools === 0) {
                  pushEntry({
                    kind: "thinking",
                    text: reasoning.trim(),
                    startedAt: Date.now(),
                    elapsedMs: 100,
                    finalized: true
                  })
                } else {
                  finalizeThinking()
                }
                finalText = text.trim()
                if (activeReply) {
                  activeReply.text = finalText
                  activeReply.streaming = false
                } else {
                  pushEntry({
                    kind: "reply",
                    text: finalText.length > 0 ? finalText : "(empty response)",
                    streaming: false
                  })
                }
                if (usage) {
                  turnInputTokens = Math.max(0, Math.round(usage.inputTokens))
                  turnCachedInputTokens = Math.min(
                    turnInputTokens,
                    Math.max(0, Math.round(usage.cachedInputTokens ?? 0))
                  )
                  turnOutputTokens = Math.max(0, Math.round(usage.outputTokens))
                  turnTokens = usage.inputTokens + usage.outputTokens
                  record.tokenCount += turnTokens
                }
              }
            })
          })
        ),
        Effect.match({
          onSuccess: () => ({ ok: true as const }),
          onFailure: (error) => ({ ok: false as const, error: error.message })
        })
      )
    summarizer?.stop()
    releaseSlot?.()
    releaseSlot = undefined
    if (hooks.signal) {
      hooks.signal.removeEventListener("abort", onParentAbort)
    }
    finalizeThinking()
    finalizeReply()
    record.endTime = Date.now()
    record.activitySummary = undefined
    if (!outcome.ok) {
      if (childAbort.signal.aborted) {
        record.status = "stopped"
        record.progressSummary = "Stopped"
      } else {
        record.status = "failed"
        record.progressSummary = outcome.error
        pushEntry({ kind: "error", text: outcome.error })
      }
      notify(true)
      return {
        ok: false,
        error: outcome.error,
        finalText,
        mutated,
        turnTools,
        turnTokens,
        inputTokens: turnInputTokens,
        cachedInputTokens: turnCachedInputTokens,
        outputTokens: turnOutputTokens,
        midTurnCompacts
      }
    }
    if (childAbort.signal.aborted || (record.status as SubagentStatus) === "stopped") {
      record.status = "stopped"
      record.progressSummary = "Stopped"
      notify(true)
      return {
        ok: false,
        error: "Subagent stopped by user.",
        finalText,
        mutated,
        turnTools,
        turnTokens,
        inputTokens: turnInputTokens,
        cachedInputTokens: turnCachedInputTokens,
        outputTokens: turnOutputTokens,
        midTurnCompacts
      }
    }
    record.status = "completed"
    record.progressSummary = record.description
    notify(true)
    return {
      ok: true,
      finalText,
      mutated,
      turnTools,
      turnTokens,
      inputTokens: turnInputTokens,
      cachedInputTokens: turnCachedInputTokens,
      outputTokens: turnOutputTokens,
      midTurnCompacts
    }
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        summarizer?.stop()
        releaseSlot?.()
        releaseSlot = undefined
        if (hooks.signal) {
          hooks.signal.removeEventListener("abort", onParentAbort)
        }
        if (record.status === "running") {
          for (const entry of record.entries) {
            if (entry.kind === "thinking" && !entry.finalized) {
              entry.elapsedMs = Math.max(0, Date.now() - entry.startedAt)
              entry.finalized = true
            } else if (entry.kind === "reply" && entry.streaming) {
              entry.streaming = false
            }
          }
          record.endTime = record.endTime ?? Date.now()
          record.activitySummary = undefined
          record.status = childAbort.signal.aborted ? "stopped" : "failed"
          record.progressSummary = childAbort.signal.aborted ? "Stopped" : "Interrupted"
          registry?.notify()
        }
      })
    )
  )
}

export function runSubagentFollowUp(
  record: SubagentRecord,
  prompt: string,
  registry: SubagentRegistry | undefined,
  hooks: SubagentRuntimeHooks = {}
): Effect.Effect<{ readonly ok: boolean; readonly error?: string | undefined }> {
  return streamIntoSubagentRecord(record, prompt, registry, hooks).pipe(
    Effect.map((result) => ({ ok: result.ok, error: result.error }))
  )
}
