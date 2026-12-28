/**
 * Worker NDJSON wire parsing, streaming delta coalescing, Convex & Control Plane
 * event persistence queues, billing conservation enrichment, and live NDJSON
 * broadcast recording for `src/sandbox/bridge-server.ts`.
 *
 * Pure Node + erasable TypeScript (`node --experimental-strip-types` safe).
 */
import { Duration, Effect, Fiber } from "effect"
import {
  computeCloudTurnCostBreakdown,
  computeInferenceCostMicros,
  isManagedProviderAccountId,
  usdMicrosToCostMsat
} from "@openagentsinc/shared/credits.ts"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import {
  canonicalEventToWorkerCompatLines,
  classifyProviderUsageLimit,
  encodeUsageLimitCloudEvent,
  type CanonicalCloudEventInput
} from "@openagentsinc/shared/provider-adapter-core.ts"
import {
  cancelWorkspaceCheckpointTimer,
  enqueueTurnGitCheckpoint,
  scheduleWorkspaceCheckpoint,
  sendWorkspaceCheckpoint
} from "./bridge-checkpoints.ts"
import { sandboxRuntime } from "./sandbox-runtime.ts"
import {
  asBool,
  asNumber,
  asString,
  BRIDGE_BOOT_ID,
  bridgeLogError,
  bridgeLogWarning,
  broadcastLine,
  canUseCloudSyncForAccount,
  cloudSyncBridge,
  fetchBridgeWithTimeoutEffect,
  isBridgePersisting,
  MAX_HISTORY_ENTRIES,
  PERSIST_DEBOUNCE_MS,
  PERSIST_DELTA_CHECKPOINT_BYTES,
  PERSIST_DELTA_CHECKPOINT_MS,
  PERSIST_MAX_RETRIES,
  sleepBridgeEffect,
  TOKEN
} from "./bridge-state.ts"
import type {
  HistoryEntry,
  LiveSandboxWorker,
  ParsedPersistPayload,
  PersistBatchItem
} from "./bridge-types.ts"
import {
  CLOUD_SYNC_INLINE_EVENT_CAP_BYTES,
  CloudSyncBridgeError,
  splitUtf8ByCap
} from "./cloud-sync-client.ts"

export const parsePermitOptions = (v: unknown): Array<string> => {
  let list: unknown = v
  if (typeof v === "string" && v.trim().startsWith("[")) {
    try {
      list = JSON.parse(v)
    } catch {
      return v
        .split("\n")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    }
  }
  if (Array.isArray(list)) {
    const out: Array<string> = []
    for (const item of list) {
      if (typeof item === "string" && item.length > 0) {
        out.push(item)
      } else if (typeof item === "object" && item !== null) {
        const rec = item as Record<string, unknown>
        const id = asString(rec["optionId"]) || asString(rec["name"])
        if (id.length > 0) out.push(id)
      }
    }
    return out
  }
  if (typeof v === "string" && v.length > 0) {
    return v
      .split("\n")
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
  }
  return []
}

export const parseWorkerLineForPersistence = (
  rawLine: string,
  nowMs = Date.now()
): ParsedPersistPayload | null => {
  const trimmed = rawLine.trim()
  if (trimmed.length === 0 || trimmed[0] !== "{") return null
  let obj: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null
    obj = parsed as Record<string, unknown>
  } catch {
    return null
  }
  const kind = obj["kind"]
  if (typeof kind !== "string") return null

  switch (kind) {
    case "turn": {
      const source = asString(obj["source"])
      return {
        event:
          source === "resume"
            ? { kind: "started", text: "", stopReason: "resumed", createdAtMs: nowMs }
            : { kind: "started", text: asString(obj["text"]), createdAtMs: nowMs },
        immediate: true
      }
    }
    case "phase": {
      const label = asString(obj["label"]).trim()
      if (label.length === 0) return null
      const phase = asString(obj["phase"]).trim() || "warmup"
      const detail = asString(obj["detail"]).trim()
      return {
        event: {
          kind: "started",
          text: label,
          toolArgs: detail,
          stopReason: `phase:${phase}`,
          createdAtMs: nowMs
        },
        immediate: true
      }
    }
    case "thought":
      return {
        event: { kind: "thinking_delta", text: asString(obj["text"]), createdAtMs: nowMs },
        immediate: false
      }
    case "reply":
      return {
        event: { kind: "text_delta", text: asString(obj["text"]), createdAtMs: nowMs },
        immediate: false
      }
    case "command": {
      const exit = asNumber(obj["exit"])
      const timedOut = asBool(obj["timed_out"] ?? obj["timedOut"])
      return {
        event: {
          kind: "tool_result",
          toolName: "Bash",
          toolArgs: asString(obj["command"]),
          text: asString(obj["output"]),
          failed: exit !== 0 || timedOut,
          stopReason: timedOut ? "timeout" : String(exit),
          createdAtMs: nowMs
        },
        immediate: true
      }
    }
    case "view":
      return {
        event: {
          kind: "tool_result",
          toolName: "Read",
          toolArgs: asString(obj["path"]),
          text: "",
          failed: !asBool(obj["found"]),
          createdAtMs: nowMs
        },
        immediate: true
      }
    case "ask":
      return {
        event: {
          kind: "tool_progress",
          toolName: "Bash",
          toolArgs: asString(obj["command"]),
          ticket: asNumber(obj["ticket"]),
          createdAtMs: nowMs
        },
        immediate: false
      }
    case "subagent": {
      const status = asString(obj["status"], "running")
      const label = `${asString(obj["agent"], "general")}: ${asString(obj["description"])}`.trim()
      if (status === "running") {
        return {
          event: {
            kind: "tool_progress",
            toolName: "Task",
            toolArgs: label,
            createdAtMs: nowMs
          },
          immediate: false
        }
      }
      return {
        event: {
          kind: "tool_result",
          toolName: "Task",
          toolArgs: label,
          text: asString(obj["output"] ?? obj["errorText"]),
          failed: status === "failed",
          stopReason: status,
          createdAtMs: nowMs
        },
        immediate: true
      }
    }
    case "job": {
      const status = asString(obj["status"], "running")
      if (status === "running") {
        return {
          event: {
            kind: "tool_progress",
            toolName: "BackgroundJob",
            toolArgs: asString(obj["command"]),
            createdAtMs: nowMs
          },
          immediate: false
        }
      }
      return {
        event: {
          kind: "tool_result",
          toolName: "BackgroundJob",
          toolArgs: asString(obj["command"]),
          text: asString(obj["outputPreview"]),
          failed: status === "failed",
          stopReason: status,
          createdAtMs: nowMs
        },
        immediate: true
      }
    }
    case "diff": {
      const toolName = asString(obj["toolName"]) === "write" ? "Write" : "Edit"
      const added = Math.max(0, Math.trunc(asNumber(obj["addedLines"])))
      const removed = Math.max(0, Math.trunc(asNumber(obj["removedLines"])))
      return {
        event: {
          kind: "tool_result",
          toolName,
          toolArgs: asString(obj["filePath"]),
          text: asString(obj["patch"] ?? obj["summary"]),
          failed: false,
          stopReason: `+${added}/-${removed}`,
          createdAtMs: nowMs
        },
        immediate: true
      }
    }
    case "permit":
      return {
        event: {
          kind: "approval",
          approvalStatus: "requested",
          text: asString(obj["title"]),
          toolArgs: asString(obj["command"]),
          ticket: asNumber(obj["ticket"]),
          question: asBool(obj["question"]),
          options: parsePermitOptions(obj["options"]),
          createdAtMs: nowMs
        },
        immediate: true
      }
    case "stats": {
      const explicitCostMicros = asNumber(obj["cost_usd_micros"] ?? obj["costUsdMicros"])
      return {
        event: {
          kind: "usage",
          usage: {
            input: asNumber(obj["input_tokens"] ?? obj["inputTokens"]),
            output: asNumber(obj["output_tokens"] ?? obj["outputTokens"]),
            cacheRead: asNumber(
              obj["cache_read_tokens"] ??
                obj["cacheReadTokens"] ??
                obj["cached_tokens"] ??
                obj["cachedTokens"]
            ),
            cacheWrite: asNumber(obj["cache_write_tokens"] ?? obj["cacheWriteTokens"]),
            reasoning: asNumber(obj["reasoning_tokens"] ?? obj["reasoningTokens"]),
            ttftMs: asNumber(obj["ttft_ms"] ?? obj["ttftMs"]),
            decodeMs: asNumber(obj["decode_ms"] ?? obj["decodeMs"]),
            ...(explicitCostMicros > 0 ? { costUsdMicros: Math.trunc(explicitCostMicros) } : {})
          },
          createdAtMs: nowMs
        },
        immediate: false
      }
    }
    case "meta": {
      const title = asString(obj["title"]).trim()
      return title.length > 0 ? { title, immediate: true } : null
    }
    case "todos":
      return { immediate: false, isTodos: true }
    case "ended": {
      const ending = asString(obj["ending"], "finished")
      const text = asString(obj["text"])
      if (ending === "cancelled" || ending === "stopped" || ending === "interrupted") {
        return {
          event: { kind: "cancelled", text, stopReason: ending, createdAtMs: nowMs },
          immediate: true,
          isEnded: true
        }
      }
      const isLimitOrErrorEnding =
        ending === "usage_limit" ||
        ending === "no_capacity" ||
        ending === "failed" ||
        ending === "error" ||
        ending === "auth_required" ||
        ending === "dispatch_failed" ||
        ending === "timeout" ||
        ending === "bad_replies" ||
        obj["usageLimit"] !== undefined
      const explicitReset =
        typeof obj["resetAtMs"] === "number"
          ? obj["resetAtMs"]
          : typeof obj["reset_at_ms"] === "number"
            ? obj["reset_at_ms"]
            : undefined
      const usageLimit = isLimitOrErrorEnding
        ? classifyProviderUsageLimit({
            ending,
            text,
            body: obj["usageLimit"] ?? obj,
            cachedResetAtMs: explicitReset,
            nowMs
          })
        : null
      if (ending === "usage_limit" || usageLimit !== null) {
        const limitPayload = usageLimit ?? {
          code: "usage_limit" as const,
          provider: "unknown" as const,
          scope: ending === "no_capacity" ? ("capacity" as const) : ("rate_limit" as const),
          message: text || "Provider usage limit exceeded.",
          retryable: true,
          ...(explicitReset !== undefined ? { resetAtMs: explicitReset } : {})
        }
        return {
          event: encodeUsageLimitCloudEvent(limitPayload, { createdAtMs: nowMs }) as unknown as Record<
            string,
            unknown
          >,
          immediate: true,
          isEnded: true
        }
      }
      if (
        ending === "error" ||
        ending === "failed" ||
        ending === "bad_replies" ||
        ending === "no_capacity" ||
        ending === "auth_required" ||
        ending === "dispatch_failed" ||
        ending === "timeout"
      ) {
        return {
          event: { kind: "failed", text, stopReason: ending, failed: true, createdAtMs: nowMs },
          immediate: true,
          isEnded: true
        }
      }
      return {
        event: { kind: "completed", text, stopReason: ending, createdAtMs: nowMs },
        immediate: true,
        isEnded: true
      }
    }
    default:
      return null
  }
}

export const computeEventBillingCostMicros = (
  live: Pick<LiveSandboxWorker, "providerAccountId" | "model">,
  usageObj: Record<string, unknown>
): number => {
  if (!isManagedProviderAccountId(live.providerAccountId)) return 0
  const explicit = asNumber(usageObj["costUsdMicros"] ?? usageObj["cost_usd_micros"])
  if (explicit > 0) return Math.trunc(explicit)
  const input = asNumber(usageObj["input"])
  const output = asNumber(usageObj["output"])
  const reasoning = asNumber(usageObj["reasoning"])
  const cacheRead = asNumber(usageObj["cacheRead"])
  return computeInferenceCostMicros({
    model: live.model || "google/gemini-4-neon",
    inputTokens: input,
    outputTokens: output + reasoning,
    cachedInputTokens: cacheRead
  })
}

export const buildCancelledPartialUsageEvent = (
  live: Pick<
    LiveSandboxWorker,
    "providerAccountId" | "model" | "turnStreamedCharsSinceLastUsage" | "turnPromptChars"
  >,
  stopReason: string,
  nowMs: number
): { readonly event: Record<string, unknown>; readonly costMicros: number } | null => {
  if (live.turnStreamedCharsSinceLastUsage <= 0) return null
  const breakdown = computeCloudTurnCostBreakdown({
    model: live.model || "google/gemini-4-neon",
    streamedTextChars: live.turnStreamedCharsSinceLastUsage,
    userPromptChars: live.turnPromptChars,
    isCancelled: true
  })
  if (breakdown.inputTokens <= 0 && breakdown.outputTokens <= 0) return null
  const costMicros = isManagedProviderAccountId(live.providerAccountId)
    ? breakdown.costMicros
    : 0
  const costMsat = usdMicrosToCostMsat(costMicros)
  return {
    costMicros,
    event: {
      kind: "usage",
      usage: {
        input: breakdown.inputTokens,
        output: breakdown.outputTokens,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 0,
        costUsdMicros: costMicros
      },
      costMsat,
      stopReason: stopReason || "stopped",
      createdAtMs: nowMs
    }
  }
}

export const enrichEventForBilling = (
  live: LiveSandboxWorker,
  ev: Record<string, unknown>,
  nowMs: number
): Record<string, unknown> | null => {
  const kind = typeof ev["kind"] === "string" ? ev["kind"] : ""
  if (kind === "text_delta" || kind === "thinking_delta") {
    if (typeof ev["text"] === "string") {
      live.turnStreamedCharsSinceLastUsage += ev["text"].length
    }
    return null
  }
  if (kind === "usage") {
    const rawUsage = ev["usage"]
    if (typeof rawUsage === "object" && rawUsage !== null && !Array.isArray(rawUsage)) {
      const usageObj = rawUsage as Record<string, unknown>
      const stepCostMicros = computeEventBillingCostMicros(live, usageObj)
      usageObj["costUsdMicros"] = stepCostMicros
      ev["costMsat"] = usdMicrosToCostMsat(stepCostMicros)
      live.turnUsageCount += 1
      live.turnCostMicros += stepCostMicros
      live.turnStreamedCharsSinceLastUsage = 0
    }
    return null
  }
  if (kind === "cancelled") {
    const stopReason = typeof ev["stopReason"] === "string" ? ev["stopReason"] : "stopped"
    const partial = buildCancelledPartialUsageEvent(live, stopReason, nowMs)
    if (partial !== null) {
      live.turnUsageCount += 1
      live.turnCostMicros += partial.costMicros
      live.turnStreamedCharsSinceLastUsage = 0
    }
    ev["costMsat"] = isManagedProviderAccountId(live.providerAccountId)
      ? usdMicrosToCostMsat(live.turnCostMicros)
      : 0
    return partial?.event ?? null
  }
  if (kind === "completed" && ev["failed"] !== true) {
    ev["costMsat"] = isManagedProviderAccountId(live.providerAccountId)
      ? usdMicrosToCostMsat(live.turnCostMicros)
      : 0
  }
  return null
}

/**
 * Computes the persistence flush delay for queued durable events (#14230 O1):
 * - Immediate (`0ms`) when a boundary/terminal event (`tool_call`, `tool_result`,
 *   `completed`, `cancelled`, `failed`, `approval`, `user_message`, `title`) is queued
 *   or when buffered delta bytes reach `PERSIST_DELTA_CHECKPOINT_BYTES`.
 * - Periodic checkpoint (`PERSIST_DELTA_CHECKPOINT_MS`, default 4s) when only streaming
 *   `text_delta`/`thinking_delta` segments are pending — keeping live SSE per-token while
 *   reducing durable Convex writes from O(tokens) to O(segments).
 * - Standard debounce (`PERSIST_DEBOUNCE_MS`, 250ms) for non-delta deferred events (`usage`, `tool_progress`).
 */
export const computePersistFlushDelayMs = (
  pending: ReadonlyArray<PersistBatchItem>,
  immediate: boolean
): number | null => {
  if (pending.length === 0) return null
  if (immediate || pending.some((item) => item.immediate === true)) return 0
  let deltaOnly = true
  let totalDeltaBytes = 0
  for (const item of pending) {
    if (item.title !== undefined || item.event === undefined) {
      deltaOnly = false
      break
    }
    const kind = item.event["kind"]
    if (kind !== "text_delta" && kind !== "thinking_delta") {
      deltaOnly = false
      break
    }
    const text = typeof item.event["text"] === "string" ? item.event["text"] : ""
    totalDeltaBytes += Buffer.byteLength(text, "utf8")
  }
  if (deltaOnly) {
    return totalDeltaBytes >= PERSIST_DELTA_CHECKPOINT_BYTES ? 0 : PERSIST_DELTA_CHECKPOINT_MS
  }
  return PERSIST_DEBOUNCE_MS
}

export const flushPersistBatchToCloudSync = async (
  live: LiveSandboxWorker,
  batch: Array<PersistBatchItem>
): Promise<{
  readonly remaining: Array<PersistBatchItem>
  readonly lastEventId: number
  readonly error?: unknown
}> => {
  if (!cloudSyncBridge) {
    return { remaining: batch, lastEventId: live.lastPersistedEventId }
  }
  let lastEventId = live.lastPersistedEventId
  for (let i = 0; i < batch.length; i += 1) {
    const item = batch[i]!
    try {
      if (item.title && item.title.length > 0) {
        await cloudSyncBridge
          .updateConversationMeta({
            accountId: item.accountId,
            externalId: live.sessionId,
            title: item.title
          })
          .catch((err) => {
            recordNonFatalError("bridge-persistence", err, "cloudSync.updateConversationMeta")
          })
      }
      if (item.event) {
        const ev = item.event
        const kind = asString(ev["kind"])
        if (kind === "thinking_delta" || kind === "text_delta") {
          if (live.convexDeltaTurnId !== item.turnId) {
            live.convexDeltaTurnId = item.turnId
            live.convexDeltaSeq = 0
          }
          const deltaText = asString(ev["text"])
          const startSeq = live.convexDeltaSeq + 1
          const chunkCount = splitUtf8ByCap(deltaText, CLOUD_SYNC_INLINE_EVENT_CAP_BYTES).length
          live.convexDeltaSeq += chunkCount
          await cloudSyncBridge.appendStreamDelta({
            accountId: item.accountId,
            conversationId: live.sessionId,
            turnId: item.turnId,
            kind,
            text: deltaText,
            deltaSeq: startSeq
          })
          live.hasUncompactedConvexDeltas = true
        } else {
          const isTerminalKind =
            kind === "completed" || kind === "failed" || kind === "cancelled"
          const isBoundaryKind =
            isTerminalKind ||
            kind === "tool_call" ||
            kind === "tool_result" ||
            kind === "approval"
          if (
            isBoundaryKind &&
            (live.hasUncompactedConvexDeltas ||
              (isTerminalKind && live.convexDeltaTurnId === item.turnId))
          ) {
            const compacted = await cloudSyncBridge.compactStreamDeltas({
              accountId: item.accountId,
              conversationId: live.sessionId,
              turnId: item.turnId,
              compute: "sandbox",
              model: item.model || undefined,
              sourceDevice: "cloud-sandbox",
              workspace: item.workspace || undefined
            })
            if (compacted.lastEventSeq > lastEventId) {
              lastEventId = compacted.lastEventSeq
            }
            live.hasUncompactedConvexDeltas = false
          }

          const rawUsage = ev["usage"]
          const usageObj =
            typeof rawUsage === "object" && rawUsage !== null && !Array.isArray(rawUsage)
              ? (rawUsage as Record<string, unknown>)
              : null
          const explicitCostMsat = asNumber(ev["costMsat"])
          const resolvedCostMsat =
            explicitCostMsat > 0
              ? Math.trunc(explicitCostMsat)
              : kind === "usage" && usageObj !== null
                ? usdMicrosToCostMsat(
                    computeEventBillingCostMicros(
                      { providerAccountId: live.providerAccountId, model: item.model || live.model },
                      usageObj
                    )
                  )
                : 0
          const doc = await cloudSyncBridge.appendTurnEvent({
            accountId: item.accountId,
            conversationId: live.sessionId,
            turnId: item.turnId,
            kind,
            text: typeof ev["text"] === "string" ? ev["text"] : undefined,
            toolId: typeof ev["toolId"] === "string" ? ev["toolId"] : undefined,
            toolName: typeof ev["toolName"] === "string" ? ev["toolName"] : undefined,
            toolArgs: typeof ev["toolArgs"] === "string" ? ev["toolArgs"] : undefined,
            diff: typeof ev["diff"] === "string" ? ev["diff"] : undefined,
            failed: typeof ev["failed"] === "boolean" ? ev["failed"] : undefined,
            approvalStatus: typeof ev["approvalStatus"] === "string" ? ev["approvalStatus"] : undefined,
            ticket: typeof ev["ticket"] === "number" ? ev["ticket"] : undefined,
            question: typeof ev["question"] === "boolean" ? ev["question"] : undefined,
            options: Array.isArray(ev["options"])
              ? ev["options"].filter((o): o is string => typeof o === "string")
              : undefined,
            compute: "sandbox",
            model: item.model || undefined,
            costMsat: resolvedCostMsat,
            sourceDevice: "cloud-sandbox",
            workspace: item.workspace || undefined,
            usage: usageObj
              ? {
                  input: asNumber(usageObj["input"]),
                  output: asNumber(usageObj["output"]),
                  cacheRead: asNumber(usageObj["cacheRead"]),
                  cacheWrite: asNumber(usageObj["cacheWrite"]),
                  reasoning: asNumber(usageObj["reasoning"]),
                  ...(typeof usageObj["ttftMs"] === "number" ? { ttftMs: usageObj["ttftMs"] } : {}),
                  ...(typeof usageObj["decodeMs"] === "number" ? { decodeMs: usageObj["decodeMs"] } : {}),
                  ...(typeof usageObj["costUsdMicros"] === "number" &&
                  Number.isFinite(usageObj["costUsdMicros"])
                    ? { costUsdMicros: Math.max(0, Math.trunc(usageObj["costUsdMicros"])) }
                    : resolvedCostMsat > 0
                      ? { costUsdMicros: resolvedCostMsat }
                      : {})
                }
              : undefined,
            stopReason: typeof ev["stopReason"] === "string" ? ev["stopReason"] : undefined,
            createdMs: typeof ev["createdAtMs"] === "number" ? ev["createdAtMs"] : Date.now()
          })
          if (typeof doc?.sequence === "number" && doc.sequence > lastEventId) {
            lastEventId = doc.sequence
          }
        }
      }
      for (const entry of item.historyEntries) {
        entry.persistedEventId = lastEventId > 0 ? lastEventId : 1
      }
    } catch (err) {
      if (err instanceof CloudSyncBridgeError && !err.retryable) {
        bridgeLogError(
          `[bridge] cloud-sync persist rejected (${err.status}) session=${live.sessionId} path=${err.path}: ${err.message.slice(0, 200)}`
        )
        continue
      }
      return { remaining: batch.slice(i), lastEventId, error: err }
    }
  }
  return { remaining: [], lastEventId }
}

export const flushPersistBatchToConvex = flushPersistBatchToCloudSync

const activeFlushFibers = new WeakMap<LiveSandboxWorker, Fiber.Fiber<void, never>>()

const cancelScheduledFlush = (live: LiveSandboxWorker): void => {
  const fiber = activeFlushFibers.get(live)
  if (fiber !== undefined) {
    activeFlushFibers.delete(live)
    sandboxRuntime.runFork(Fiber.interrupt(fiber))
  }
  live.flushTimer = null
  live.flushTimerDelayMs = 0
}

const armScheduledFlush = (live: LiveSandboxWorker, delayMs: number): void => {
  cancelScheduledFlush(live)
  live.flushTimerDelayMs = delayMs
  const fiber = sandboxRuntime.runFork(
    sleepBridgeEffect(delayMs).pipe(
      Effect.andThen(
        Effect.sync(() => {
          if (activeFlushFibers.get(live) === fiber) {
            activeFlushFibers.delete(live)
          }
          live.flushTimer = null
          live.flushTimerDelayMs = 0
          void flushPersistQueue(live)
        })
      )
    )
  )
  activeFlushFibers.set(live, fiber)
}

export const schedulePersistFlush = (live: LiveSandboxWorker, immediate: boolean) => {
  if (live.pendingPersist.length === 0) return
  if (!isBridgePersisting(live)) return
  if (live.flushing) return
  const delayMs = computePersistFlushDelayMs(live.pendingPersist, immediate)
  if (delayMs === null) return
  if (delayMs === 0) {
    cancelScheduledFlush(live)
    void flushPersistQueue(live)
    return
  }
  const hasActive = activeFlushFibers.has(live)
  if (hasActive && delayMs < live.flushTimerDelayMs) {
    armScheduledFlush(live, delayMs)
    return
  }
  if (!hasActive) {
    armScheduledFlush(live, delayMs)
  }
}

export const flushPersistQueue = async (live: LiveSandboxWorker): Promise<void> => {
  if (live.flushing || live.pendingPersist.length === 0) return
  if (!isBridgePersisting(live)) return
  live.flushing = true

  // Drain a contiguous slice sharing the same (accountId, turnId) so each callback
  // request maps cleanly to one atomic idempotent sync operation.
  const head = live.pendingPersist[0]!
  let takeCount = 1
  while (takeCount < live.pendingPersist.length && takeCount < 32) {
    const next = live.pendingPersist[takeCount]!
    if (next.accountId !== head.accountId || next.turnId !== head.turnId) break
    takeCount += 1
  }
  // If an immediate non-delta event (e.g. `user_message`, `started`, `tool_result`) triggered
  // this flush while a fresh streaming delta just started accumulating behind it, leave the
  // trailing partial delta in `pendingPersist` so subsequent tokens keep coalescing into one
  // segment until the next boundary or checkpoint (#14230 O1).
  if (takeCount > 1 && live.running && !live.shuttingDown) {
    const tailItem = live.pendingPersist[takeCount - 1]!
    const tailKind = tailItem.event?.["kind"]
    if (
      tailItem.title === undefined &&
      tailItem.immediate !== true &&
      (tailKind === "text_delta" || tailKind === "thinking_delta") &&
      Buffer.byteLength(asString(tailItem.event?.["text"]), "utf8") < PERSIST_DELTA_CHECKPOINT_BYTES
    ) {
      takeCount -= 1
    }
  }
  const batch = live.pendingPersist.splice(0, takeCount)
  const firstSeq = batch[0]!.seq
  const lastSeq = batch[batch.length - 1]!.seq
  const operation = `sbx_${BRIDGE_BOOT_ID}_${head.turnId}_${firstSeq}_${lastSeq}`

  if (canUseCloudSyncForAccount(head.accountId)) {
    const result = await flushPersistBatchToCloudSync(live, batch)
    if (result.lastEventId > live.lastPersistedEventId) {
      live.lastPersistedEventId = result.lastEventId
    }
    if (result.remaining.length === 0) {
      live.flushRetries = 0
      live.flushing = false
      if (live.pendingPersist.length > 0) {
        schedulePersistFlush(live, false)
      }
      return
    }
    live.flushRetries += 1
    if (live.flushRetries <= PERSIST_MAX_RETRIES) {
      live.pendingPersist.unshift(...result.remaining)
      const delayMs = Math.min(15_000, 500 * Math.pow(2, live.flushRetries - 1))
      bridgeLogWarning(
        `[bridge] convex persist failed (attempt ${live.flushRetries}/${PERSIST_MAX_RETRIES}) session=${live.sessionId}: ${result.error instanceof Error ? result.error.message : String(result.error)}`
      )
      live.flushing = false
      armScheduledFlush(live, delayMs)
    } else {
      bridgeLogError(
        `[bridge] convex persist exhausted retries session=${live.sessionId} op=${operation}: ${result.error instanceof Error ? result.error.message : String(result.error)}`
      )
      live.flushRetries = 0
      live.flushing = false
      if (live.pendingPersist.length > 0) {
        schedulePersistFlush(live, false)
      }
    }
    return
  }

  if (live.callbackUrl.length === 0) {
    live.flushing = false
    return
  }

  const events: Array<Record<string, unknown>> = []
  let title: string | undefined = undefined
  for (const item of batch) {
    if (item.title && item.title.length > 0) title = item.title
    if (item.event) events.push(item.event)
  }

  const payload = {
    accountId: head.accountId,
    conversation: live.sessionId,
    turn: head.turnId,
    operation,
    model: head.model,
    workspace: head.workspace,
    ...(live.providerAccountId ? { providerAccountId: live.providerAccountId } : {}),
    ...(title !== undefined ? { title } : {}),
    events
  }

  try {
    const res = await sandboxRuntime.runPromise(
      fetchBridgeWithTimeoutEffect(
        live.callbackUrl,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(TOKEN.length > 0 ? { "x-oa-sandbox-token": TOKEN } : {})
          },
          body: JSON.stringify(payload)
        },
        15_000
      )
    )

    if (res.ok) {
      let lastEventId = live.lastPersistedEventId
      try {
        const data = (await res.json()) as { lastEventId?: unknown }
        if (typeof data.lastEventId === "number" && Number.isFinite(data.lastEventId)) {
          lastEventId = data.lastEventId
        }
      } catch (jsonErr) {
        recordNonFatalError("bridge-persistence", jsonErr, "callback.parseJson")
      }
      if (lastEventId > live.lastPersistedEventId) {
        live.lastPersistedEventId = lastEventId
      }
      for (const item of batch) {
        for (const entry of item.historyEntries) {
          entry.persistedEventId = lastEventId > 0 ? lastEventId : 1
        }
      }
      live.flushRetries = 0
      live.flushing = false
      if (live.pendingPersist.length > 0) {
        schedulePersistFlush(live, false)
      }
      return
    }

    if (res.status >= 400 && res.status < 500 && res.status !== 429) {
      const bodyText = await res.text().catch((textErr) => {
        recordNonFatalError("bridge-persistence", textErr, "callback.readErrorBody")
        return ""
      })
      bridgeLogError(
        `[bridge] persist callback rejected (${res.status}) session=${live.sessionId} op=${operation}: ${bodyText.slice(0, 200)}`
      )
      live.flushRetries = 0
      live.flushing = false
      if (live.pendingPersist.length > 0) {
        schedulePersistFlush(live, false)
      }
      return
    }

    throw new Error(`HTTP ${res.status}`)
  } catch (err) {
    live.flushRetries += 1
    if (live.flushRetries <= PERSIST_MAX_RETRIES) {
      live.pendingPersist.unshift(...batch)
      const delayMs = Math.min(15_000, 500 * Math.pow(2, live.flushRetries - 1))
      bridgeLogWarning(
        `[bridge] persist callback failed (attempt ${live.flushRetries}/${PERSIST_MAX_RETRIES}) session=${live.sessionId}: ${err instanceof Error ? err.message : String(err)}`
      )
      live.flushing = false
      armScheduledFlush(live, delayMs)
    } else {
      bridgeLogError(
        `[bridge] persist callback exhausted retries session=${live.sessionId} op=${operation}: ${err instanceof Error ? err.message : String(err)}`
      )
      live.flushRetries = 0
      live.flushing = false
      if (live.pendingPersist.length > 0) {
        schedulePersistFlush(live, false)
      }
    }
  }
}

export const drainPersistQueueEffect = (
  live: LiveSandboxWorker,
  timeoutMs = 4_000
): Effect.Effect<void> =>
  Effect.gen(function*() {
    cancelScheduledFlush(live)
    while (live.pendingPersist.length > 0 || live.flushing) {
      if (!live.flushing && live.pendingPersist.length > 0) {
        yield* Effect.promise(() => flushPersistQueue(live))
      } else {
        yield* sleepBridgeEffect(40)
      }
    }
  }).pipe(
    Effect.timeoutOption(Duration.millis(Math.max(1, timeoutMs))),
    Effect.asVoid
  )

export const drainPersistQueue = (
  live: LiveSandboxWorker,
  timeoutMs = 4_000
): Promise<void> => sandboxRuntime.runPromise(drainPersistQueueEffect(live, timeoutMs))

export const recordAndBroadcastLine = (live: LiveSandboxWorker, rawLine: string) => {
  const nowMs = Date.now()
  live.lastActiveAt = nowMs
  const framed = rawLine.endsWith("\n") ? rawLine : `${rawLine}\n`
  const parsed = parseWorkerLineForPersistence(framed)
  const syntheticCancelUsage =
    parsed?.event !== undefined ? enrichEventForBilling(live, parsed.event, nowMs) : null

  if (parsed?.isEnded) {
    live.running = false
    live.lastPhaseKey = ""
    cancelWorkspaceCheckpointTimer(live)
    // Persist end-of-turn workspace state (including empty checkpoint after a commit/push)
    // so if the container ever restarts or evicts the workspace before the next follow-up
    // message ("Go" / "yes push"), uncommitted/staged edits are seamlessly restored.
    if (!live.shuttingDown && isBridgePersisting(live) && live.activeRepos.length > 0) {
      void sendWorkspaceCheckpoint(live, "pre_exit").catch((err) => {
        recordNonFatalError("bridge-persistence", err, "preExitCheckpoint")
        return false
      })
    }
    // Capture per-turn hidden Git ref asynchronously off the turn-completion critical path.
    if (!live.shuttingDown && live.currentTurnId.length > 0) {
      const completedTurnId = live.currentTurnId
      void enqueueTurnGitCheckpoint(live, completedTurnId, false)
    }
  } else if (parsed?.event && parsed.event["kind"] !== "started") {
    live.lastPhaseKey = ""
  }
  if (parsed?.isTodos) {
    live.latestTodosLine = framed
  }
  if (
    parsed?.event?.["kind"] === "tool_result" &&
    parsed.event["toolName"] === "Bash" &&
    live.running &&
    !live.shuttingDown
  ) {
    scheduleWorkspaceCheckpoint(live)
  }

  const persistable = Boolean(parsed && (parsed.event !== undefined || parsed.title !== undefined))
  live.streamSeq += 1
  const entry: HistoryEntry = {
    seq: live.streamSeq,
    turnId: live.currentTurnId,
    line: framed,
    persistable,
    persistedEventId: null
  }
  live.history.push(entry)
  if (live.history.length > MAX_HISTORY_ENTRIES) {
    live.history.splice(0, live.history.length - MAX_HISTORY_ENTRIES)
  }

  if (persistable && parsed && isBridgePersisting(live)) {
    if (syntheticCancelUsage !== null) {
      live.pendingPersist.push({
        seq: entry.seq,
        turnId: live.currentTurnId,
        accountId: live.accountId,
        model: live.model,
        workspace: live.cwd,
        event: syntheticCancelUsage,
        immediate: true,
        historyEntries: []
      })
    }
    const kind = typeof parsed.event?.["kind"] === "string" ? parsed.event["kind"] : ""
    const canCoalesce = kind === "thinking_delta" || kind === "text_delta"
    const tail = live.pendingPersist[live.pendingPersist.length - 1]
    if (
      canCoalesce &&
      tail &&
      tail.accountId === live.accountId &&
      tail.turnId === live.currentTurnId &&
      tail.event !== undefined &&
      tail.event["kind"] === kind &&
      typeof tail.event["text"] === "string" &&
      typeof parsed.event?.["text"] === "string" &&
      Buffer.byteLength(tail.event["text"], "utf8") + Buffer.byteLength(parsed.event["text"], "utf8") <=
        CLOUD_SYNC_INLINE_EVENT_CAP_BYTES
    ) {
      tail.event["text"] = `${tail.event["text"]}${parsed.event["text"]}`
      tail.historyEntries.push(entry)
    } else {
      live.pendingPersist.push({
        seq: entry.seq,
        turnId: live.currentTurnId,
        accountId: live.accountId,
        model: live.model,
        workspace: live.cwd,
        title: parsed.title,
        event: parsed.event,
        immediate: parsed.immediate,
        historyEntries: [entry]
      })
    }
    schedulePersistFlush(live, parsed.immediate)
  }

  if (syntheticCancelUsage !== null) {
    const u = syntheticCancelUsage["usage"] as Record<string, unknown> | undefined
    if (u) {
      broadcastLine(
        live,
        `${JSON.stringify({
          kind: "stats",
          input_tokens: u["input"],
          output_tokens: u["output"],
          cache_read_tokens: 0,
          cached_tokens: 0,
          cost_usd_micros: u["costUsdMicros"],
          stop_reason: syntheticCancelUsage["stopReason"]
        })}\n`
      )
    }
  }
  broadcastLine(live, framed)
}

export const emitPhase = (
  live: LiveSandboxWorker,
  phase: string,
  label: string,
  detail?: string
) => {
  const cleanLabel = label.trim()
  if (cleanLabel.length === 0) return
  const cleanDetail = detail?.trim() || undefined
  const key = `${phase}\0${cleanLabel}\0${cleanDetail ?? ""}`
  if (live.lastPhaseKey === key) return
  live.lastPhaseKey = key
  recordAndBroadcastLine(
    live,
    JSON.stringify({
      kind: "phase",
      phase,
      label: cleanLabel,
      ...(cleanDetail !== undefined ? { detail: cleanDetail } : {})
    })
  )
}

export const recordCanonicalNativeEvent = (
  live: LiveSandboxWorker,
  ev: CanonicalCloudEventInput
) => {
  const nowMs = ev.createdAtMs ?? Date.now()
  live.lastActiveAt = nowMs

  const isTerminal = ev.kind === "completed" || ev.kind === "failed" || ev.kind === "cancelled"
  if (isTerminal) {
    live.running = false
    live.lastPhaseKey = ""
    cancelWorkspaceCheckpointTimer(live)
    if (!live.shuttingDown && isBridgePersisting(live) && live.activeRepos.length > 0) {
      void sendWorkspaceCheckpoint(live, "pre_exit").catch((err) => {
        recordNonFatalError("bridge-persistence", err, "preExitCheckpoint")
        return false
      })
    }
  } else if (ev.kind !== "started") {
    live.lastPhaseKey = ""
  }

  if (
    ev.kind === "tool_result" &&
    (ev.toolName === "Bash" ||
      ev.toolName === "Edit" ||
      ev.toolName === "Write" ||
      Boolean(ev.diff)) &&
    live.running &&
    !live.shuttingDown
  ) {
    scheduleWorkspaceCheckpoint(live)
  }

  const compatLines = canonicalEventToWorkerCompatLines(ev)
  const broadcastFramedLines: Array<string> = compatLines.map((l) =>
    l.endsWith("\n") ? l : `${l}\n`
  )
  if (
    broadcastFramedLines.length === 0 &&
    ev.kind === "approval" &&
    ev.approvalStatus &&
    ev.approvalStatus !== "requested"
  ) {
    broadcastFramedLines.push(
      `${JSON.stringify({
        kind: "approval",
        approvalStatus: ev.approvalStatus,
        ticket: ev.ticket ?? 0,
        text: ev.text ?? ""
      })}\n`
    )
  }

  const historyEntries: Array<HistoryEntry> = []
  const linesForHistory =
    broadcastFramedLines.length > 0 ? broadcastFramedLines : [`${JSON.stringify(ev)}\n`]
  for (const framed of linesForHistory) {
    live.streamSeq += 1
    const entry: HistoryEntry = {
      seq: live.streamSeq,
      turnId: live.currentTurnId,
      line: framed,
      persistable: true,
      persistedEventId: null
    }
    live.history.push(entry)
    historyEntries.push(entry)
  }
  if (live.history.length > MAX_HISTORY_ENTRIES) {
    live.history.splice(0, live.history.length - MAX_HISTORY_ENTRIES)
  }

  const canonicalPayload: Record<string, unknown> = {
    ...(ev as unknown as Record<string, unknown>),
    createdAtMs: nowMs
  }
  const syntheticCancelUsage = enrichEventForBilling(live, canonicalPayload, nowMs)

  if (isBridgePersisting(live)) {
    const kind = ev.kind
    const immediate =
      kind !== "thinking_delta" &&
      kind !== "text_delta" &&
      kind !== "tool_progress" &&
      kind !== "usage"
    if (syntheticCancelUsage !== null) {
      live.pendingPersist.push({
        seq: historyEntries[0]!.seq,
        turnId: live.currentTurnId,
        accountId: live.accountId,
        model: live.model,
        workspace: live.cwd,
        event: syntheticCancelUsage,
        immediate: true,
        historyEntries: []
      })
    }
    const canCoalesce = kind === "thinking_delta" || kind === "text_delta"
    const tail = live.pendingPersist[live.pendingPersist.length - 1]
    if (
      canCoalesce &&
      tail &&
      tail.accountId === live.accountId &&
      tail.turnId === live.currentTurnId &&
      tail.event !== undefined &&
      tail.event["kind"] === kind &&
      typeof tail.event["text"] === "string" &&
      typeof canonicalPayload["text"] === "string" &&
      Buffer.byteLength(tail.event["text"], "utf8") +
        Buffer.byteLength(canonicalPayload["text"], "utf8") <=
        CLOUD_SYNC_INLINE_EVENT_CAP_BYTES
    ) {
      tail.event["text"] = `${tail.event["text"]}${canonicalPayload["text"]}`
      tail.historyEntries.push(...historyEntries)
    } else {
      live.pendingPersist.push({
        seq: historyEntries[0]!.seq,
        turnId: live.currentTurnId,
        accountId: live.accountId,
        model: live.model,
        workspace: live.cwd,
        event: canonicalPayload,
        immediate,
        historyEntries
      })
    }
    schedulePersistFlush(live, immediate)
  }

  if (syntheticCancelUsage !== null) {
    const u = syntheticCancelUsage["usage"] as Record<string, unknown> | undefined
    if (u) {
      broadcastLine(
        live,
        `${JSON.stringify({
          kind: "stats",
          input_tokens: u["input"],
          output_tokens: u["output"],
          cache_read_tokens: 0,
          cached_tokens: 0,
          cost_usd_micros: u["costUsdMicros"],
          stop_reason: syntheticCancelUsage["stopReason"]
        })}\n`
      )
    }
  }
  for (const framed of broadcastFramedLines) {
    broadcastLine(live, framed)
  }
}
