import crypto from "node:crypto"
import {
  type PromptPrefixInvalidationCause
} from "./types.ts"

// ============================================================================
// 12. Transient Neon / Vertex Error Classifier (Retry Hook)
// ============================================================================

export const isTransientNeonError = (status?: number | undefined, message?: string | undefined): boolean => {
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) return true
  const msg = (message ?? "").toLowerCase()
  if (!msg) return false
  return (
    msg.includes("high demand") ||
    msg.includes("overloaded") ||
    msg.includes("unavailable") ||
    msg.includes("temporarily") ||
    msg.includes("try again") ||
    msg.includes("rate limit") ||
    msg.includes("resource exhausted") ||
    msg.includes("resource_exhausted") ||
    msg.includes("internal error") ||
    msg.includes("deadline exceeded")
  )
}

// ============================================================================
// 13. Prompt Prefix Fingerprinting & Append-Only Tail Context Deltas (#14250)
// ============================================================================

export interface PromptPrefixFingerprint {
  readonly compactionEpoch: number
  readonly providerId: string
  readonly modelId: string
  readonly systemDigest: string
  readonly toolsDigest: string
  readonly toolDigests: Readonly<Record<string, string>>
  readonly prefixMessageDigests: ReadonlyArray<string>
}

export interface PromptPrefixDiff {
  readonly invalidated: boolean
  readonly causes: ReadonlyArray<PromptPrefixInvalidationCause>
  readonly addedTools: ReadonlyArray<string>
  readonly removedTools: ReadonlyArray<string>
  readonly changedSchemaTools: ReadonlyArray<string>
  readonly firstRewrittenMessageIndex: number | null
}

export interface ContextDeltaSnapshot {
  readonly activeMemory: string
  readonly pinnedContext: string
  readonly timezone: string
  readonly dynamicCatalog?: string | undefined
}

const TRANSIENT_MESSAGE_META_KEYS = new Set([
  "id",
  "messageID",
  "requestId",
  "createdAt",
  "updatedAt",
  "startedAtMs",
  "completedAtMs",
  "timing"
])

const canonicalStringifyForPrefix = (value: unknown, stripTransientKeys = false): string => {
  if (value === null || value === undefined) return "null"
  if (typeof value === "string") return JSON.stringify(value)
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  if (typeof value === "function") return '"[fn]"'
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringifyForPrefix(item, stripTransientKeys)).join(",")}]`
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>
    const keys = Object.keys(rec)
      .filter((k) => rec[k] !== undefined && (!stripTransientKeys || !TRANSIENT_MESSAGE_META_KEYS.has(k)))
      .sort()
    return `{${keys
      .map((k) => `${JSON.stringify(k)}:${canonicalStringifyForPrefix(rec[k], stripTransientKeys)}`)
      .join(",")}}`
  }
  return JSON.stringify(String(value))
}

const shortSha256 = (payload: string): string =>
  crypto.createHash("sha256").update(payload, "utf8").digest("hex").slice(0, 16)

const describeToolSchemaForDigest = (toolDef: unknown): string => {
  if (typeof toolDef !== "object" || toolDef === null) {
    return canonicalStringifyForPrefix(toolDef, false)
  }
  const rec = toolDef as Record<string, unknown>
  const snapshot: Record<string, unknown> = {}
  for (const key of ["name", "description", "parameters", "inputSchema", "schema"]) {
    if (rec[key] !== undefined) {
      snapshot[key] = rec[key]
    }
  }
  if (rec["input"] !== undefined && snapshot["parameters"] === undefined && snapshot["inputSchema"] === undefined) {
    try {
      snapshot["inputAst"] = String((rec["input"] as { readonly ast?: unknown })?.ast ?? canonicalStringifyForPrefix(rec["input"], false))
    } catch {
      snapshot["inputAst"] = canonicalStringifyForPrefix(rec["input"], false)
    }
  }
  if (rec["function"] !== undefined) {
    snapshot["function"] = rec["function"]
  }
  return canonicalStringifyForPrefix(
    Object.keys(snapshot).length > 0 ? snapshot : rec,
    false
  )
}

export const computePromptPrefixFingerprint = (input: {
  readonly compactionEpoch?: number | undefined
  readonly providerId: string
  readonly modelId: string
  readonly system: ReadonlyArray<unknown>
  readonly tools: Readonly<Record<string, unknown>> | ReadonlyArray<unknown>
  readonly messages: ReadonlyArray<unknown>
}): PromptPrefixFingerprint => {
  const systemText = input.system
    .map((part) => {
      if (typeof part === "string") return part
      if (typeof part === "object" && part !== null && typeof (part as Record<string, unknown>)["text"] === "string") {
        return (part as Record<string, unknown>)["text"] as string
      }
      return canonicalStringifyForPrefix(part, false)
    })
    .join("\n---\n")

  const toolDigests: Record<string, string> = {}
  if (Array.isArray(input.tools)) {
    for (let i = 0; i < input.tools.length; i++) {
      const item = input.tools[i]
      let name = `tool_${i}`
      if (typeof item === "object" && item !== null) {
        const rec = item as Record<string, unknown>
        if (typeof rec["name"] === "string" && rec["name"]) name = rec["name"]
        else if (typeof rec["function"] === "object" && rec["function"] !== null) {
          const fnName = (rec["function"] as Record<string, unknown>)["name"]
          if (typeof fnName === "string" && fnName) name = fnName
        }
      }
      toolDigests[name] = shortSha256(describeToolSchemaForDigest(item))
    }
  } else {
    const toolMap = input.tools as Readonly<Record<string, unknown>>
    for (const name of Object.keys(toolMap).sort()) {
      toolDigests[name] = shortSha256(describeToolSchemaForDigest(toolMap[name]))
    }
  }

  const orderedToolPairs = Object.keys(toolDigests)
    .sort()
    .map((k) => `${k}:${toolDigests[k]}`)
    .join("|")

  const prefixMessageDigests = input.messages.map((msg) =>
    shortSha256(canonicalStringifyForPrefix(msg, true))
  )

  return {
    compactionEpoch: input.compactionEpoch ?? 0,
    providerId: input.providerId.trim(),
    modelId: input.modelId.trim(),
    systemDigest: shortSha256(systemText),
    toolsDigest: shortSha256(orderedToolPairs),
    toolDigests,
    prefixMessageDigests
  }
}

export const diffPromptPrefixFingerprints = (
  prev: PromptPrefixFingerprint,
  next: PromptPrefixFingerprint
): PromptPrefixDiff => {
  const causes: Array<PromptPrefixInvalidationCause> = []
  const addedTools: Array<string> = []
  const removedTools: Array<string> = []
  const changedSchemaTools: Array<string> = []
  let firstRewrittenMessageIndex: number | null = null

  if (prev.providerId !== next.providerId || prev.modelId !== next.modelId) {
    causes.push("model_switch")
  }
  if (prev.systemDigest !== next.systemDigest) {
    causes.push("system_content")
  }

  const prevToolNames = new Set(Object.keys(prev.toolDigests))
  const nextToolNames = new Set(Object.keys(next.toolDigests))
  for (const name of [...nextToolNames].sort()) {
    if (!prevToolNames.has(name)) {
      addedTools.push(name)
    } else if (prev.toolDigests[name] !== next.toolDigests[name]) {
      changedSchemaTools.push(name)
    }
  }
  for (const name of [...prevToolNames].sort()) {
    if (!nextToolNames.has(name)) {
      removedTools.push(name)
    }
  }

  if (addedTools.length > 0) causes.push("tool_added")
  if (removedTools.length > 0) causes.push("tool_removed")
  if (changedSchemaTools.length > 0) causes.push("tool_schema_changed")

  if (next.prefixMessageDigests.length < prev.prefixMessageDigests.length) {
    firstRewrittenMessageIndex = next.prefixMessageDigests.length
    causes.push("message_rewritten")
  } else {
    for (let i = 0; i < prev.prefixMessageDigests.length; i++) {
      if (prev.prefixMessageDigests[i] !== next.prefixMessageDigests[i]) {
        firstRewrittenMessageIndex = i
        causes.push("message_rewritten")
        break
      }
    }
  }

  return {
    invalidated: causes.length > 0,
    causes,
    addedTools,
    removedTools,
    changedSchemaTools,
    firstRewrittenMessageIndex
  }
}

export const buildContextDeltaReminder = (
  previous: ContextDeltaSnapshot,
  current: ContextDeltaSnapshot
): string => {
  const changedSections: Array<string> = []
  const bodyBlocks: Array<string> = []

  const prevMem = previous.activeMemory.trim()
  const curMem = current.activeMemory.trim()
  if (prevMem !== curMem) {
    changedSections.push("verified_memory")
    bodyBlocks.push(
      curMem.length > 0
        ? curMem
        : "# Active Verified Memory Facts\n(all prior verified memory facts in this scope were cleared)"
    )
  }

  const prevPinned = previous.pinnedContext.trim()
  const curPinned = current.pinnedContext.trim()
  if (prevPinned !== curPinned) {
    changedSections.push("pinned_context")
    bodyBlocks.push(
      curPinned.length > 0
        ? `# Pinned Context & Active Instructions\n${curPinned}`
        : "# Pinned Context & Active Instructions\n(pinned context cleared)"
    )
  }

  const prevTz = previous.timezone.trim()
  const curTz = current.timezone.trim()
  if (prevTz !== curTz && curTz.length > 0) {
    changedSections.push("timezone")
    bodyBlocks.push(`Local timezone updated: ${curTz} (replaces ${prevTz || "previous timezone"}).`)
  }

  const prevCat = (previous.dynamicCatalog ?? "").trim()
  const curCat = (current.dynamicCatalog ?? "").trim()
  if (prevCat !== curCat) {
    changedSections.push("dynamic_tool_catalog")
    bodyBlocks.push(
      [
        "<dynamic_tool_catalog_update>",
        curCat.length > 0 ? curCat : "(all dynamic tool namespaces disconnected)",
        "</dynamic_tool_catalog_update>"
      ].join("\n")
    )
  }

  if (changedSections.length === 0) return ""
  return [
    "<system-reminder>",
    `<context_delta sections="${changedSections.join(",")}">`,
    "The following session context sections changed since session start and supersede earlier values:",
    "",
    bodyBlocks.join("\n\n"),
    "</context_delta>",
    "</system-reminder>"
  ].join("\n")
}

// ============================================================================
// 10. Autonomous Background Wakeup Acknowledgment (`#14251`)
// ============================================================================

export const ACK_NOTIFICATION_TOOL_NAME = "ack_notification"
export const ACK_NOTIFICATION_ACCEPTED_TEXT = "Acknowledged."
export const ACK_NOTIFICATION_REFUSAL_TEXT =
  "Not acknowledged: this turn was initiated by a user message or requires action; respond normally."

export interface AckNotificationEvaluation {
  readonly acknowledged: boolean
  readonly text: string
}

/**
 * Evaluates whether `ack_notification` may quietly finalize the current turn.
 * Accepts ONLY on genuine autonomous `<background-result>` / async wakeup turns
 * without unhandled failure markers; deterministically refuses on human-initiated
 * turns or failed background notifications requiring attention.
 */
export const evaluateAckNotificationCall = (input: {
  readonly isAutonomousTurn: boolean
  readonly latestWakeupText?: string | undefined
}): AckNotificationEvaluation => {
  if (!input.isAutonomousTurn) {
    return {
      acknowledged: false,
      text: ACK_NOTIFICATION_REFUSAL_TEXT
    }
  }
  const wakeupText = (input.latestWakeupText ?? "").trim()
  if (wakeupText.length > 0) {
    const hasFailedTag = /\b(?:state|status)\s*=\s*["'](?:failed|error)["']/i.test(wakeupText)
    const hasNonZeroExit = /\bexit(?:_code|Code)?\s*[:=]\s*["']?[1-9]\d*["']?/i.test(wakeupText)
    if (hasFailedTag || hasNonZeroExit) {
      return {
        acknowledged: false,
        text: ACK_NOTIFICATION_REFUSAL_TEXT
      }
    }
  }
  return {
    acknowledged: true,
    text: ACK_NOTIFICATION_ACCEPTED_TEXT
  }
}

