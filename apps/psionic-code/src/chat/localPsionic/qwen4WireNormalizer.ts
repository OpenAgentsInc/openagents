/**
 * First-Party Qwen4-35B (PQ4A) Wire Guards & Malformed Tool-JSON Replay Legalization (#14902).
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

/**
 * Clamps user/config reasoning effort onto Qwen4-35B / Qwen4-Max's native 3-tier active ladder
 * `['low', 'high', 'xhigh']` (mapping `'medium'` and `'auto'` -> `'high'`), or `'off'` when
 * thinking is explicitly disabled (`'off'`, `'none'`, `'minimal'`, `'disabled'`, `'false'`, `false`).
 */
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

/**
 * Clamps Qwen4 `thinking_budget` strictly within `[1024, max_tokens - answerRoom]` where
 * `answerRoom >= 1024`, preventing server HTTP 400 rejections when `thinking_budget > max_tokens`
 * or starves visible answer output (`#14902`, `qwen-code` `#17258`).
 * Returns `undefined` when `max_tokens` cannot accommodate both `answerRoom` and `>= 1024` thinking.
 */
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

/**
 * Resolves `tool_choice` under Qwen thinking rules (`#14902`, `qwen-code/02` §2.2):
 * Qwen backends reject forced tool choice (`"required"` or `{ type: "function", ... }`) when
 * thinking is active (`effort !== "off"`). Omits forced `tool_choice` (or downgrades to `"auto"`
 * when `mode === "downgrade-auto"`) while preserving `"auto"` and `"none"` verbatim.
 */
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

/**
 * Ensures `tool_calls[].function.arguments` on replayed OpenAI-compatible wire messages is
 * guaranteed to be a valid JSON object string (`"{...}"`).
 *
 * - Valid JSON object strings are returned byte-for-byte unchanged (preserving key order for KV cache).
 * - Plain JS object records are serialized via `JSON.stringify`.
 * - Empty, truncated, malformed, or non-object JSON values (`"null"`, `"[]"`, `"42"`, `'"str"'`)
 *   normalize to `"{}"` so strict Jinja `fromjson` chat templates never return HTTP 400 (`kimi-code/02`).
 */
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
  /**
   * When `true` (default), preserves valid string `reasoning_content` on historical assistant
   * messages and emits `reasoning_content: ""` on think-free assistant turns so `<think></think>`
   * Jinja chat templates remain prefix-stable (`kimi-code/02`, `#14902`).
   * When `false`, strips `reasoning_content` (and never emits `null` `reasoning_content`).
   */
  readonly preserveThinking?: boolean | undefined
}

/**
 * Sanitizes historical OpenAI-compatible `/v1/chat/completions` messages before wire dispatch:
 * 1. Normalizes any malformed/truncated/non-object `tool_calls[].function.arguments` to `"{}"`.
 * 2. Never emits `reasoning_content: null`; emits `reasoning_content: ""` on think-free assistant
 *    turns when `preserveThinking` is active, or omits `reasoning_content` when disabled.
 */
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

    // Support both wire `tool_calls` and camelCase `toolCalls` inputs cleanly.
    const rawWireCalls = Array.isArray(msg["tool_calls"]) ? msg["tool_calls"] : undefined
    const rawDomainCalls =
      rawWireCalls === undefined && Array.isArray(msg["toolCalls"])
        ? msg["toolCalls"]
        : undefined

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
        const id =
          typeof rec["id"] === "string" && rec["id"].length > 0 ? rec["id"] : `call_${idx}`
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
      // Local Jinja servers (Ollama / vLLM) reject `content: null` on non-tool-call assistant turns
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

/**
 * Enforces all first-party `Qwen4-35B` (`PQ4A`) & local Qwen3.5/Qwen4 OpenAI-compatible wire
 * invariants on an outbound `/v1/chat/completions` request body (`#14902`):
 * - Clamps active effort onto `['low', 'high', 'xhigh']` (`'medium'` -> `'high'`).
 * - When `effort === 'off'` (`'off' | 'none' | 'minimal'` or `enable_thinking: false`), sends
 *   `chat_template_kwargs: { enable_thinking: false }`, sets `reasoning_effort: "none"`, removes
 *   conflicting top-level `enable_thinking` / `thinking_budget`, and caps `max_tokens <= 131072`.
 * - When thinking is active, clamps `thinking_budget <= max_tokens - answerRoom` (`>= 1024`) and
 *   omits forced `tool_choice` (`'required'` or `{ type: 'function', ... }`).
 * - Sanitizes historical `messages[]` so malformed `tool_calls[].function.arguments` become `"{}"`
 *   and think-free assistant turns carry `reasoning_content: ""` when thinking passback is active.
 */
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

  // Local OpenAI-compatible servers evaluate `chat_template_kwargs`, not top-level `enable_thinking`.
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

    const sanitizedChoice = sanitizeQwen4ToolChoiceForThinking(
      next["tool_choice"],
      true,
      { mode: options?.toolChoiceConflictMode }
    )
    if (sanitizedChoice === undefined) {
      delete next["tool_choice"]
    } else {
      next["tool_choice"] = sanitizedChoice
    }
  }

  const preserveThinking =
    options?.preserveThinking ??
    (thinkingActive && payload["preserve_thinking"] !== false)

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
