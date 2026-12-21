import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { ChatTurnEvent, resolveLocalEndpointSlotLimit } from "../providers/index.ts"
import {
  SubagentLiveSummarizer,
  appendBoundedSubagentEntry,
  condensePurposeSummary,
  formatInstantToolActivity,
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
    const toolPrefix = (): string => (turnTools > 0 ? `${formatToolCount(turnTools)} · ` : "")
    const emitProgress = (detail: string, instantActivity?: string): void => {
      record.lastActivityAt = Date.now()
      record.progressSummary = detail
      if (instantActivity !== undefined && !hasAiSummary) {
        record.activitySummary = instantActivity
      }
      hooks.onProgress?.(detail)
      notify(true)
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
          turnTokens: 0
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
              record.progressSummary = `${toolPrefix()}${update.activity}`
              hooks.onProgress?.(record.progressSummary)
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
                notify(false)
              },
              Delta: ({ text }) => {
                if (!activeReply) {
                  finalizeThinking()
                  activeReply = { kind: "reply", text: "", streaming: true }
                  pushEntry(activeReply)
                  emitProgress(`${toolPrefix()}Streaming…`, "Drafting response")
                }
                activeReply.text += text
                summarizer?.noteActivity()
                notify(false)
              },
              ToolCallDraft: ({ name }) => {
                finalizeThinking()
                if (activeReply) {
                  activeReply.streaming = false
                }
                emitProgress(`${toolPrefix()}preparing ${name}…`)
                notify(false)
              },
              ToolCallReady: () => {},
              ToolCallStart: ({ id, name, summary }) => {
                finalizeThinking()
                finalizeReply()
                activeThinking = undefined
                activeReply = undefined
                const entry: Extract<SubagentTranscriptEntry, { readonly kind: "tool" }> = {
                  kind: "tool",
                  id,
                  name,
                  summary,
                  status: "running",
                  preview: "Running…"
                }
                toolEntries.set(id, entry)
                pushEntry(entry)
                const label = summary.length > 0 ? `${name}(${summary})` : `${name}()`
                const instant = formatInstantToolActivity(name, summary)
                if (!hasAiSummary) {
                  record.activitySummary = instant
                }
                summarizer?.noteActivity()
                emitProgress(`${toolPrefix()}running ${label}…`)
              },
              ToolCallProgress: ({ id, detail }) => {
                const entry = toolEntries.get(id)
                if (entry) {
                  entry.preview = detail
                }
                summarizer?.noteActivity()
                emitProgress(detail)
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
                  notify(true)
                  return
                }
                if (summary.trim().length > 0) emitProgress(summary)
              },
              ToolCallResult: ({ id, name, summary, preview, ok, durationMs, mutated: m }) => {
                turnTools += 1
                record.toolCount += 1
                if (m === true) {
                  mutated = true
                }
                const existing = toolEntries.get(id)
                if (existing) {
                  existing.status = ok ? "ok" : "error"
                  existing.preview = preview
                  existing.durationMs = durationMs
                } else {
                  pushEntry({
                    kind: "tool",
                    id,
                    name,
                    summary,
                    status: ok ? "ok" : "error",
                    preview,
                    durationMs
                  })
                }
                summarizer?.onToolCompleted()
                emitProgress(`${formatToolCount(turnTools)} · Working…`)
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
      return { ok: false, error: outcome.error, finalText, mutated, turnTools, turnTokens }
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
        turnTokens
      }
    }
    record.status = "completed"
    record.progressSummary = record.description
    notify(true)
    return { ok: true, finalText, mutated, turnTools, turnTokens }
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
