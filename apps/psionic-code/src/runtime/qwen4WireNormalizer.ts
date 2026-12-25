/**
 * First-Party Qwen4-35B (PQ4A) Wire Guards & Malformed Tool-JSON Replay Legalization (#14902).
 * Pure `src/runtime/` module — `0` `src/chat/` or `src/delegates/` imports, `0` `Effect.run*` calls.
 */
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

export const QWEN4_NATIVE_EFFORT_TIERS = ["low", "high", "xhigh"] as const
export type Qwen4NativeActiveEffort = (typeof QWEN4_NATIVE_EFFORT_TIERS)[number]
export type Qwen4NormalizedEffort = Qwen4NativeActiveEffort | "off"

export const QWEN4_MIN_THINKING_BUDGET_TOKENS = 1_024 as const
export const QWEN4_DEFAULT_ANSWER_ROOM_TOKENS = 1_024 as const
export const QWEN4_NON_THINKING_MAX_TOKENS = 131_072 as const

const LocalWireJsonObjectFromString = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown)
)
const decodeLocalWireJsonObject = Schema.decodeUnknownOption(LocalWireJsonObjectFromString)

const isPlainObjectRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export function clampQwen4NativeReasoningEffort(
  rawEffort: unknown,
  fallback: Qwen4NormalizedEffort = "high"
): Qwen4NormalizedEffort {
  if (rawEffort === false) return "off"
  if (typeof rawEffort !== "string") return fallback
  const normalized = rawEffort.trim().toLowerCase()
  if (normalized.length === 0 || normalized === "auto") return fallback
  if (
    normalized === "off" ||
    normalized === "none" ||
    normalized === "minimal" ||
    normalized === "disabled" ||
    normalized === "false"
  ) {
    return "off"
  }
  if (normalized === "low") return "low"
  if (normalized === "medium" || normalized === "high") return "high"
  if (normalized === "xhigh" || normalized === "max") return "xhigh"
  return fallback
}

export interface ClampQwen4ThinkingBudgetOptions {
  readonly answerRoomTokens?: number | undefined
}

export function clampQwen4ThinkingBudget(
  requestedBudget: number,
  maxTokens: number,
  options?: ClampQwen4ThinkingBudgetOptions | undefined
): number | undefined {
  if (!Number.isFinite(requestedBudget) || requestedBudget <= 0) return undefined
  if (!Number.isFinite(maxTokens) || maxTokens <= 0) return undefined
  const rawRoom = options?.answerRoomTokens ?? QWEN4_DEFAULT_ANSWER_ROOM_TOKENS
  const answerRoom =
    Number.isFinite(rawRoom) && rawRoom >= QWEN4_MIN_THINKING_BUDGET_TOKENS
      ? Math.floor(rawRoom)
      : QWEN4_DEFAULT_ANSWER_ROOM_TOKENS
  const maxAllowed = Math.floor(maxTokens) - answerRoom
  if (maxAllowed < QWEN4_MIN_THINKING_BUDGET_TOKENS) {
    return undefined
  }
  return Math.max(
    QWEN4_MIN_THINKING_BUDGET_TOKENS,
    Math.min(Math.floor(requestedBudget), maxAllowed)
  )
}

export function sanitizeQwen4ToolChoiceForThinking(
  toolChoice: unknown,
  thinkingActive: boolean,
  options?: { readonly mode?: "omit" | "downgrade-auto" | undefined } | undefined
): unknown {
  if (!thinkingActive || toolChoice === undefined) return toolChoice
  const isForcedChoice =
    toolChoice === "required" ||
    (isPlainObjectRecord(toolChoice) &&
      (toolChoice["type"] === "function" ||
        toolChoice["type"] === "tool" ||
        isPlainObjectRecord(toolChoice["function"])))
  if (!isForcedChoice) return toolChoice
  return options?.mode === "downgrade-auto" ? "auto" : undefined
}

export function legalizeLocalOpenAiToolArgumentsJson(rawArguments: unknown): string {
  if (typeof rawArguments === "string") {
    const trimmed = rawArguments.trim()
    if (trimmed.length === 0) return "{}"
    const decoded = decodeLocalWireJsonObject(trimmed)
    return Option.isSome(decoded) ? rawArguments : "{}"
  }
  if (isPlainObjectRecord(rawArguments)) {
    return JSON.stringify(rawArguments)
  }
  return "{}"
}

export interface SanitizeLocalOpenAiWireMessagesOptions {
  readonly preserveThinking?: boolean | undefined
}

export function sanitizeLocalOpenAiWireMessages(
  messages: ReadonlyArray<Record<string, unknown>>,
  options?: SanitizeLocalOpenAiWireMessagesOptions | undefined
): ReadonlyArray<Record<string, unknown>> {
  const preserveThinking = options?.preserveThinking !== false
  let anyChanged = false

  const out = messages.map((msg): Record<string, unknown> => {
    if (!isPlainObjectRecord(msg) || msg["role"] !== "assistant") {
      return msg
    }

    let msgChanged = false
    const copy: Record<string, unknown> = { ...msg }

    const rawWireCalls = Array.isArray(msg["tool_calls"]) ? msg["tool_calls"] : undefined
    const rawDomainCalls =
      rawWireCalls === undefined && Array.isArray(msg["toolCalls"]) ? msg["toolCalls"] : undefined

    let hasWireToolCalls = false
    if (rawWireCalls !== undefined) {
      hasWireToolCalls = rawWireCalls.length > 0
      let callsChanged = false
      const sanitizedCalls = rawWireCalls.map((entry, idx) => {
        if (!isPlainObjectRecord(entry)) return entry
        const fnRec = isPlainObjectRecord(entry["function"]) ? entry["function"] : undefined
        const rawName =
          typeof fnRec?.["name"] === "string"
            ? fnRec["name"]
            : typeof entry["name"] === "string"
              ? entry["name"]
              : ""
        const rawArgs = fnRec ? fnRec["arguments"] : entry["arguments"]
        const legalArgs = legalizeLocalOpenAiToolArgumentsJson(rawArgs)
        const nextId =
          typeof entry["id"] === "string" && entry["id"].length > 0 ? entry["id"] : `call_${idx}`
        const needsUpdate =
          !fnRec ||
          fnRec["arguments"] !== legalArgs ||
          fnRec["name"] !== rawName ||
          entry["type"] !== "function" ||
          entry["id"] !== nextId
        if (!needsUpdate) return entry
        callsChanged = true
        return {
          ...entry,
          id: nextId,
          type: "function",
          function: {
            ...(fnRec ?? {}),
            name: rawName,
            arguments: legalArgs
          }
        }
      })
      if (callsChanged) {
        copy["tool_calls"] = sanitizedCalls
        msgChanged = true
      }
    } else if (rawDomainCalls !== undefined && rawDomainCalls.length > 0) {
      hasWireToolCalls = true
      delete copy["toolCalls"]
      copy["tool_calls"] = rawDomainCalls.map((entry, idx) => {
        const rec = isPlainObjectRecord(entry) ? entry : {}
        const id = typeof rec["id"] === "string" && rec["id"].length > 0 ? rec["id"] : `call_${idx}`
        const name = typeof rec["name"] === "string" ? rec["name"] : ""
        return {
          id,
          type: "function",
          function: {
            name,
            arguments: legalizeLocalOpenAiToolArgumentsJson(rec["arguments"])
          }
        }
      })
      msgChanged = true
    }

    const rawReasoning =
      typeof msg["reasoning_content"] === "string"
        ? msg["reasoning_content"]
        : typeof msg["reasoningContent"] === "string"
          ? msg["reasoningContent"]
          : undefined
    if ("reasoningContent" in copy) {
      delete copy["reasoningContent"]
      msgChanged = true
    }

    if (preserveThinking) {
      const normalizedReasoning = rawReasoning ?? ""
      if (copy["reasoning_content"] !== normalizedReasoning) {
        copy["reasoning_content"] = normalizedReasoning
        msgChanged = true
      }
      if (!hasWireToolCalls && (copy["content"] === null || copy["content"] === undefined)) {
        copy["content"] = ""
        msgChanged = true
      }
    } else if ("reasoning_content" in copy) {
      delete copy["reasoning_content"]
      msgChanged = true
    }

    if (msgChanged) {
      anyChanged = true
      return copy
    }
    return msg
  })

  return anyChanged ? out : messages
}

export interface NormalizeLocalQwen4WireRequestOptions {
  readonly effort?: string | boolean | null | undefined
  readonly thinkingBudget?: number | undefined
  readonly answerRoomTokens?: number | undefined
  readonly preserveThinking?: boolean | undefined
  readonly toolChoiceConflictMode?: "omit" | "downgrade-auto" | undefined
}

export function normalizeLocalQwen4WireRequest(
  payload: Readonly<Record<string, unknown>>,
  options?: NormalizeLocalQwen4WireRequestOptions | undefined
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...payload }
  const existingKwargs = isPlainObjectRecord(payload["chat_template_kwargs"])
    ? { ...payload["chat_template_kwargs"] }
    : undefined

  const explicitCallerEffort = options?.effort
  const payloadDisablesThinking =
    explicitCallerEffort === undefined &&
    (payload["enable_thinking"] === false || existingKwargs?.["enable_thinking"] === false)

  const resolvedEffort = payloadDisablesThinking
    ? "off"
    : clampQwen4NativeReasoningEffort(
        explicitCallerEffort !== undefined ? explicitCallerEffort : payload["reasoning_effort"],
        "high"
      )
  const thinkingActive = resolvedEffort !== "off"

  delete next["enable_thinking"]

  const rawMaxTokens =
    typeof next["max_tokens"] === "number" && Number.isFinite(next["max_tokens"])
      ? Math.floor(next["max_tokens"])
      : undefined

  if (!thinkingActive) {
    next["reasoning_effort"] = "none"
    next["chat_template_kwargs"] = {
      ...(existingKwargs ?? {}),
      enable_thinking: false
    }
    delete next["thinking_budget"]
    if (rawMaxTokens !== undefined && rawMaxTokens > QWEN4_NON_THINKING_MAX_TOKENS) {
      next["max_tokens"] = QWEN4_NON_THINKING_MAX_TOKENS
    }
  } else {
    next["reasoning_effort"] = resolvedEffort
    if (existingKwargs !== undefined) {
      if (explicitCallerEffort !== undefined && existingKwargs["enable_thinking"] === false) {
        delete existingKwargs["enable_thinking"]
      }
      if (Object.keys(existingKwargs).length > 0) {
        next["chat_template_kwargs"] = existingKwargs
      } else {
        delete next["chat_template_kwargs"]
      }
    }

    const rawBudget =
      options?.thinkingBudget ??
      (typeof next["thinking_budget"] === "number" ? next["thinking_budget"] : undefined)
    if (rawBudget !== undefined) {
      const effectiveMaxTokens = rawMaxTokens ?? 16_384
      const clampedBudget = clampQwen4ThinkingBudget(rawBudget, effectiveMaxTokens, {
        answerRoomTokens: options?.answerRoomTokens
      })
      if (clampedBudget !== undefined) {
        next["thinking_budget"] = clampedBudget
      } else {
        delete next["thinking_budget"]
      }
    }

    const sanitizedChoice = sanitizeQwen4ToolChoiceForThinking(next["tool_choice"], true, {
      mode: options?.toolChoiceConflictMode
    })
    if (sanitizedChoice === undefined) {
      delete next["tool_choice"]
    } else {
      next["tool_choice"] = sanitizedChoice
    }
  }

  const preserveThinking =
    options?.preserveThinking ?? (thinkingActive && payload["preserve_thinking"] !== false)

  if (Array.isArray(next["messages"])) {
    const recordMessages = next["messages"].filter(isPlainObjectRecord)
    if (recordMessages.length === next["messages"].length) {
      next["messages"] = sanitizeLocalOpenAiWireMessages(recordMessages, {
        preserveThinking
      })
    }
  }

  return next
}
