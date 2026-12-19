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
    msg.includes("deadline exceeded") ||
    msg.includes("stream ended without finish_reason") ||
    msg.includes("ended without finish_reason") ||
    msg.includes("incomplete-stream") ||
    msg.includes("stream_interrupted") ||
    msg.includes("stream interrupted before completion")
  )
}

export const STREAM_TRUNCATION_RECOVERY_CUE =
  "[Stream Truncation Recovery] Your previous output stream timed out or truncated before `finish_reason` arrived (your `write`/`edit` tool call did NOT fail on disk — the single response or tool-call payload was too large for one HTTP stream window). Continue immediately without asking the user: keep reasoning concise, do NOT retry a monolithic multi-file `write`, write one file per turn, or create a concise initial file (`<= 150` lines) first and append/expand sections incrementally with `edit`."

export const stripLegacyStreamInterruptedUserAdvice = (message: string): string =>
  message
    .replace(
      /\s*If generating a large file write or edit,\s*split it into smaller incremental steps\.?/gi,
      ""
    )
    .trim()

export const formatStreamTruncationRecoveryReminder = (): string =>
  ["<system-reminder>", STREAM_TRUNCATION_RECOVERY_CUE, "</system-reminder>"].join("\n")

const WRITE_OR_EDIT_TOOL_NAMES = new Set([
  "write",
  "edit",
  "patch",
  "apply_patch",
  "multiedit",
  "multi_edit"
])

const isPlainRecord = (val: unknown): val is Record<string, unknown> =>
  typeof val === "object" && val !== null && !Array.isArray(val)

export const resolveWriteOrEditTargetToolName = (toolName: string, input?: unknown): string | null => {
  const norm = toolName.trim().toLowerCase()
  if (WRITE_OR_EDIT_TOOL_NAMES.has(norm)) return norm
  if (norm === "call_dynamic_tool" && isPlainRecord(input)) {
    const inner = typeof input["toolName"] === "string" ? input["toolName"].trim().toLowerCase() : ""
    if (WRITE_OR_EDIT_TOOL_NAMES.has(inner)) return inner
  }
  return null
}

export const isWriteOrEditToolCall = (toolName: string, input?: unknown): boolean =>
  resolveWriteOrEditTargetToolName(toolName, input) !== null

const extractErrorSearchText = (value: unknown, depth = 0): string => {
  if (depth > 4 || value === null || value === undefined) return ""
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  if (!isPlainRecord(value)) return ""
  const parts: Array<string> = []
  for (const key of ["message", "type", "code", "classification", "value", "body"]) {
    const field = value[key]
    if (typeof field === "string" && field.length > 0) {
      parts.push(field)
    } else if (isPlainRecord(field)) {
      const nested = extractErrorSearchText(field, depth + 1)
      if (nested) parts.push(nested)
    }
  }
  if (isPlainRecord(value["response"])) {
    const respText = extractErrorSearchText(value["response"], depth + 1)
    if (respText) parts.push(respText)
  }
  if (isPlainRecord(value["error"])) {
    const errText = extractErrorSearchText(value["error"], depth + 1)
    if (errText) parts.push(errText)
  }
  return parts.join("\n")
}

export const isTruncatedStreamError = (errorOrText: unknown): boolean => {
  const lower = extractErrorSearchText(errorOrText).toLowerCase()
  if (!lower) return false
  return (
    lower.includes("stream ended without finish_reason") ||
    lower.includes("ended without finish_reason") ||
    lower.includes("incomplete-stream") ||
    lower.includes("incomplete_stream") ||
    lower.includes("stream_interrupted") ||
    lower.includes("stream interrupted before completion") ||
    lower.includes("tool.input-incomplete") ||
    lower.includes("tool call arguments were not completed") ||
    lower.includes("premature close") ||
    lower.includes("econnreset") ||
    lower.includes("socket hang up") ||
    lower.includes("und_err_socket") ||
    lower.includes("typeerror: terminated")
  )
}

export interface TruncatedWriteToolFailure {
  readonly failureKey: string
  readonly toolName: string
  readonly errorText: string
}

/**
 * Scans backward from the tail of either raw OpenCode `SessionMessage[]` (`ctx.session.context`)
 * or `SessionContext["messages"]` (`event.messages`) to detect if the most recent `write`/`edit`/`patch`
 * tool call failed because the model's own SSE output stream truncated before `finish_reason`.
 * Returns `null` once a newer `write`/`edit` call has completed or an assistant turn finished cleanly.
 */
export const detectLatestTruncatedWriteToolFailure = (
  items: ReadonlyArray<unknown>
): TruncatedWriteToolFailure | null => {
  for (let i = items.length - 1; i >= 0; i--) {
    const raw = items[i]
    if (!isPlainRecord(raw)) continue
    const kind =
      typeof raw["type"] === "string"
        ? raw["type"]
        : typeof raw["role"] === "string"
          ? raw["role"]
          : ""
    if (
      kind === "user" ||
      kind === "system" ||
      kind === "synthetic" ||
      kind === "skill" ||
      kind === "agent-switched" ||
      kind === "model-switched" ||
      kind === "location-switched" ||
      kind === "idle"
    ) {
      continue
    }
    if (kind === "compaction") {
      return null
    }
    if (kind === "tool") {
      const msgId = typeof raw["id"] === "string" && raw["id"].length > 0 ? raw["id"] : `idx_${i}`
      const parts = Array.isArray(raw["content"]) ? raw["content"] : []
      for (let j = parts.length - 1; j >= 0; j--) {
        const part = parts[j]
        if (!isPlainRecord(part)) continue
        const pName = typeof part["name"] === "string" ? part["name"] : ""
        const targetTool = resolveWriteOrEditTargetToolName(pName)
        if (!targetTool) continue
        const resObj = part["result"]
        const isErrPart =
          part["resultType"] === "error" ||
          (isPlainRecord(resObj) && (resObj["type"] === "error" || resObj["error"] !== undefined))
        if (!isErrPart) {
          return null
        }
        if (isTruncatedStreamError(resObj)) {
          const callId = typeof part["id"] === "string" && part["id"].length > 0 ? part["id"] : targetTool
          return {
            failureKey: `${msgId}:${callId}`,
            toolName: targetTool,
            errorText: extractErrorSearchText(resObj)
          }
        }
      }
      continue
    }
    if (kind === "assistant") {
      const msgId = typeof raw["id"] === "string" && raw["id"].length > 0 ? raw["id"] : `idx_${i}`
      const msgErr = raw["error"]
      const parts = Array.isArray(raw["content"])
        ? raw["content"]
        : Array.isArray(raw["parts"])
          ? raw["parts"]
          : []
      for (let j = parts.length - 1; j >= 0; j--) {
        const part = parts[j]
        if (!isPlainRecord(part)) continue
        const pType = typeof part["type"] === "string" ? part["type"] : ""
        if (pType !== "tool" && pType !== "tool-call" && pType !== "tool-result") continue
        const pName = typeof part["name"] === "string" ? part["name"] : ""
        const state = isPlainRecord(part["state"]) ? part["state"] : null
        const pInput = state ? state["input"] : (part["input"] ?? part["args"])
        const targetTool = resolveWriteOrEditTargetToolName(pName, pInput)
        if (!targetTool) continue
        const callId = typeof part["id"] === "string" && part["id"].length > 0 ? part["id"] : targetTool

        if (state) {
          const status = typeof state["status"] === "string" ? state["status"] : ""
          if (status === "completed") {
            return null
          }
          if (status === "error") {
            const combinedErr = state["error"] ?? msgErr
            if (isTruncatedStreamError(state["error"]) || isTruncatedStreamError(msgErr)) {
              return {
                failureKey: `${msgId}:${callId}`,
                toolName: targetTool,
                errorText: extractErrorSearchText(combinedErr)
              }
            }
          } else if (status === "streaming" && isTruncatedStreamError(msgErr)) {
            return {
              failureKey: `${msgId}:${callId}`,
              toolName: targetTool,
              errorText: extractErrorSearchText(msgErr)
            }
          }
        } else if (pType === "tool-result") {
          const resObj = part["result"]
          const isErrPart =
            part["resultType"] === "error" ||
            (isPlainRecord(resObj) && (resObj["type"] === "error" || resObj["error"] !== undefined))
          if (!isErrPart) {
            return null
          }
          if (isTruncatedStreamError(resObj)) {
            return {
              failureKey: `${msgId}:${callId}`,
              toolName: targetTool,
              errorText: extractErrorSearchText(resObj)
            }
          }
        } else if (pType === "tool-call" && isTruncatedStreamError(msgErr)) {
          return {
            failureKey: `${msgId}:${callId}`,
            toolName: targetTool,
            errorText: extractErrorSearchText(msgErr)
          }
        }
      }
      if (raw["finish"] === "stop" && !msgErr) {
        return null
      }
    }
  }
  return null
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

