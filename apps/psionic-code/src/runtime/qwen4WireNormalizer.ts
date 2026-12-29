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

function normalizeNamedQwen4ToolChoice(
  toolChoice: unknown
): { readonly type: "function"; readonly function: { readonly name: string } } | undefined {
  if (!isPlainObjectRecord(toolChoice)) return undefined
  if (toolChoice["type"] === "function" && isPlainObjectRecord(toolChoice["function"])) {
    const rawName = toolChoice["function"]["name"]
    if (typeof rawName === "string" && rawName.trim().length > 0) {
      return { type: "function", function: { name: rawName.trim() } }
    }
  }
  if (
    (toolChoice["type"] === "function" || toolChoice["type"] === "tool") &&
    typeof toolChoice["name"] === "string" &&
    toolChoice["name"].trim().length > 0
  ) {
    return { type: "function", function: { name: toolChoice["name"].trim() } }
  }
  return undefined
}

export function sanitizeQwen4ToolChoiceForThinking(
  toolChoice: unknown,
  thinkingActive: boolean,
  options?: {
    readonly mode?: "omit" | "downgrade-auto" | "preserve-named" | undefined
    readonly preserveNamed?: boolean | undefined
  } | undefined
): unknown {
  if (toolChoice === undefined) return toolChoice
  const normalizedNamed = normalizeNamedQwen4ToolChoice(toolChoice)
  if (!thinkingActive) {
    return normalizedNamed ?? toolChoice
  }
  if (
    normalizedNamed !== undefined &&
    (options?.preserveNamed === true || options?.mode === "preserve-named")
  ) {
    // First-party `psionic-qwen4-serve` (`Q4_TC_NAMED_MODE`, `qwen4-serve.c`) supports
    // deterministic named tool locking & envelope jump-forward cleanly alongside thinking.
    return normalizedNamed
  }
  const isForcedChoice =
    toolChoice === "required" ||
    normalizedNamed !== undefined ||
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
  readonly toolChoiceConflictMode?: "omit" | "downgrade-auto" | "preserve-named" | undefined
  readonly preserveNamedToolChoice?: boolean | undefined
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
      mode: options?.toolChoiceConflictMode,
      preserveNamed: options?.preserveNamedToolChoice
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

// ---------------------------------------------------------------------------
// Q4C1 Telemetry & Strict Token-ID-Authenticated `</think>` + `eos` Eval Gate (`#15091`)
// ---------------------------------------------------------------------------

export const QWEN4_THINK_OPEN_TOKEN_ID = 248_068 as const
export const QWEN4_THINK_CLOSE_TOKEN_ID = 248_069 as const

export interface PsionicDroppedRouteMassTelemetry {
  readonly active?: boolean | undefined
  readonly prefillMean: number
  readonly prefillP95: number
  readonly earlyThinkMean: number
  readonly maxLayer: number
  readonly prefillTokens: number
  readonly earlyThinkTokens: number
}

export interface PsionicCompletionTelemetry {
  readonly activeCartridgeId?: string | undefined
  readonly stopReason?: string | undefined
  readonly finishReason?: string | undefined
  readonly tokenIdClosedThink?: boolean | undefined
  readonly thinkCloseTokenId?: number | undefined
  readonly thinkTokens?: number | undefined
  readonly answerTokens?: number | undefined
  readonly droppedRouteMass?: PsionicDroppedRouteMassTelemetry | undefined
}

export type StrictQwen4EvalRejectionReason =
  | "invalid_payload"
  | "repeat_loop_abort"
  | "empty_shelf_abort"
  | "max_tokens_truncated"
  | "non_eos_stop_reason"
  | "missing_token_id_think_close"
  | "unauthenticated_text_think_split_rejected"
  | "empty_post_think_answer"
  | "dropped_route_mass_exceeded"

export interface StrictQwen4EvalGateResult {
  readonly passed: boolean
  readonly stopReason: string
  readonly tokenIdClosedThink: boolean
  readonly thinkCloseTokenId: typeof QWEN4_THINK_CLOSE_TOKEN_ID
  readonly answerText: string
  readonly telemetry?: PsionicCompletionTelemetry | undefined
  readonly rejectionReason?: StrictQwen4EvalRejectionReason | undefined
}

const readFiniteNonNeg = (value: unknown, fallback: number = 0): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback

export function extractPsionicCompletionTelemetry(
  payload: unknown
): PsionicCompletionTelemetry | undefined {
  if (!isPlainObjectRecord(payload)) return undefined
  const rawTel = isPlainObjectRecord(payload["psionic_telemetry"])
    ? payload["psionic_telemetry"]
    : undefined
  const firstChoice =
    Array.isArray(payload["choices"]) && isPlainObjectRecord(payload["choices"][0])
      ? payload["choices"][0]
      : undefined
  const rawStop =
    typeof payload["stop_reason"] === "string"
      ? payload["stop_reason"]
      : typeof firstChoice?.["stop_reason"] === "string"
        ? firstChoice["stop_reason"]
        : typeof rawTel?.["stop_reason"] === "string"
          ? rawTel["stop_reason"]
          : undefined
  const rawFinish =
    typeof firstChoice?.["finish_reason"] === "string" ? firstChoice["finish_reason"] : undefined

  if (!rawTel && rawStop === undefined && rawFinish === undefined) {
    return undefined
  }

  const rawDrop =
    rawTel && isPlainObjectRecord(rawTel["dropped_route_mass"])
      ? rawTel["dropped_route_mass"]
      : undefined
  const droppedRouteMass: PsionicDroppedRouteMassTelemetry | undefined = rawDrop
    ? {
        ...(typeof rawDrop["active"] === "boolean" ? { active: rawDrop["active"] } : {}),
        prefillMean: readFiniteNonNeg(rawDrop["prefill_mean"] ?? rawDrop["prefillMean"]),
        prefillP95: readFiniteNonNeg(rawDrop["prefill_p95"] ?? rawDrop["prefillP95"]),
        earlyThinkMean: readFiniteNonNeg(rawDrop["early_think_mean"] ?? rawDrop["earlyThinkMean"]),
        maxLayer: readFiniteNonNeg(rawDrop["max_layer"] ?? rawDrop["maxLayer"]),
        prefillTokens: Math.trunc(
          readFiniteNonNeg(rawDrop["prefill_tokens"] ?? rawDrop["prefillTokens"])
        ),
        earlyThinkTokens: Math.trunc(
          readFiniteNonNeg(rawDrop["early_think_tokens"] ?? rawDrop["earlyThinkTokens"])
        )
      }
    : undefined

  const activeCartridgeId =
    typeof rawTel?.["active_cartridge_id"] === "string" && rawTel["active_cartridge_id"].length > 0
      ? rawTel["active_cartridge_id"]
      : undefined
  const tokenIdClosedThink =
    typeof rawTel?.["token_id_closed_think"] === "boolean"
      ? rawTel["token_id_closed_think"]
      : undefined
  const thinkCloseTokenId =
    typeof rawTel?.["think_close_token_id"] === "number" &&
    Number.isInteger(rawTel["think_close_token_id"])
      ? rawTel["think_close_token_id"]
      : undefined
  const thinkTokens =
    typeof rawTel?.["think_tokens"] === "number" && Number.isFinite(rawTel["think_tokens"])
      ? Math.trunc(rawTel["think_tokens"])
      : undefined
  const answerTokens =
    typeof rawTel?.["answer_tokens"] === "number" && Number.isFinite(rawTel["answer_tokens"])
      ? Math.trunc(rawTel["answer_tokens"])
      : undefined

  return {
    ...(activeCartridgeId !== undefined ? { activeCartridgeId } : {}),
    ...(rawStop !== undefined ? { stopReason: rawStop } : {}),
    ...(rawFinish !== undefined ? { finishReason: rawFinish } : {}),
    ...(tokenIdClosedThink !== undefined ? { tokenIdClosedThink } : {}),
    ...(thinkCloseTokenId !== undefined ? { thinkCloseTokenId } : {}),
    ...(thinkTokens !== undefined ? { thinkTokens } : {}),
    ...(answerTokens !== undefined ? { answerTokens } : {}),
    ...(droppedRouteMass !== undefined ? { droppedRouteMass } : {})
  }
}

export interface VerifyStrictQwen4EvalOptions {
  readonly requireThinking?: boolean | undefined
  readonly maxDroppedRouteMass?: number | undefined
}

/**
 * Enforces strict Anti-LARP completion grading (`CALE-14`, `openagents#15091`):
 *   1. `stop_reason === "eos"` (rejects `"max_tokens"`, `"length"`, `"repeat_loop"`, `"empty_shelf"`, `"abort"`).
 *   2. Token-ID-authenticated `</think>` (`248069`) via `psionic_telemetry.token_id_closed_think === true`
 *      or explicit `completion_token_ids` containing `248069` followed by >= 1 answer token.
 *   3. Explicitly rejects text-based `reply.split("</think>")` heuristics when unauthenticated by token ID `248069`.
 */
export function verifyStrictQwen4EvalCompletion(
  payload: unknown,
  options?: VerifyStrictQwen4EvalOptions | undefined
): StrictQwen4EvalGateResult {
  const requireThinking = options?.requireThinking !== false
  if (!isPlainObjectRecord(payload)) {
    return {
      passed: false,
      stopReason: "invalid",
      tokenIdClosedThink: false,
      thinkCloseTokenId: QWEN4_THINK_CLOSE_TOKEN_ID,
      answerText: "",
      rejectionReason: "invalid_payload"
    }
  }

  const telemetry = extractPsionicCompletionTelemetry(payload)
  const firstChoice =
    Array.isArray(payload["choices"]) && isPlainObjectRecord(payload["choices"][0])
      ? payload["choices"][0]
      : undefined
  const message =
    firstChoice && isPlainObjectRecord(firstChoice["message"]) ? firstChoice["message"] : undefined
  const contentText =
    typeof message?.["content"] === "string"
      ? message["content"]
      : typeof firstChoice?.["text"] === "string"
        ? firstChoice["text"]
        : ""

  const rawStop = (telemetry?.stopReason ?? "").trim().toLowerCase()
  const rawFinish = (telemetry?.finishReason ?? "").trim().toLowerCase()
  const effectiveStop = rawStop.length > 0 ? rawStop : rawFinish

  const fail = (
    rejectionReason: StrictQwen4EvalRejectionReason,
    tokenIdClosedThink: boolean = false
  ): StrictQwen4EvalGateResult => ({
    passed: false,
    stopReason: effectiveStop || "unknown",
    tokenIdClosedThink,
    thinkCloseTokenId: QWEN4_THINK_CLOSE_TOKEN_ID,
    answerText: contentText,
    ...(telemetry !== undefined ? { telemetry } : {}),
    rejectionReason
  })

  if (effectiveStop === "repeat_loop") return fail("repeat_loop_abort")
  if (effectiveStop === "empty_shelf") return fail("empty_shelf_abort")
  if (
    effectiveStop === "max_tokens" ||
    effectiveStop === "length" ||
    rawFinish === "length"
  ) {
    return fail("max_tokens_truncated")
  }
  const isStrictEos =
    rawStop === "eos" || (rawStop.length === 0 && rawFinish === "stop")
  if (!isStrictEos) {
    return fail("non_eos_stop_reason")
  }

  if (
    options?.maxDroppedRouteMass !== undefined &&
    Number.isFinite(options.maxDroppedRouteMass) &&
    options.maxDroppedRouteMass >= 0 &&
    telemetry?.droppedRouteMass !== undefined
  ) {
    const worstDrop = Math.max(
      telemetry.droppedRouteMass.prefillMean,
      telemetry.droppedRouteMass.earlyThinkMean
    )
    if (worstDrop > options.maxDroppedRouteMass) {
      return fail("dropped_route_mass_exceeded")
    }
  }

  const rawTokenIds = Array.isArray(payload["completion_token_ids"])
    ? payload["completion_token_ids"]
    : Array.isArray(firstChoice?.["token_ids"])
      ? firstChoice["token_ids"]
      : Array.isArray(payload["output_token_ids"])
        ? payload["output_token_ids"]
        : undefined

  let tokenArrayVerified = false
  let hasPostThinkTokens = false
  if (rawTokenIds !== undefined) {
    let lastCloseIdx = -1
    for (let i = 0; i < rawTokenIds.length; i += 1) {
      if (rawTokenIds[i] === QWEN4_THINK_CLOSE_TOKEN_ID) {
        lastCloseIdx = i
      }
    }
    tokenArrayVerified = lastCloseIdx >= 0
    hasPostThinkTokens = lastCloseIdx >= 0 && lastCloseIdx < rawTokenIds.length - 1
  }

  const telemetryVerified =
    telemetry?.tokenIdClosedThink === true &&
    (telemetry.thinkCloseTokenId === undefined ||
      telemetry.thinkCloseTokenId === QWEN4_THINK_CLOSE_TOKEN_ID) &&
    (telemetry.answerTokens === undefined || telemetry.answerTokens > 0)

  const tokenIdClosedThink =
    rawTokenIds !== undefined ? tokenArrayVerified && hasPostThinkTokens : telemetryVerified

  if (requireThinking) {
    if (!tokenIdClosedThink) {
      if (contentText.includes("</think>")) {
        return fail("unauthenticated_text_think_split_rejected", false)
      }
      return fail("missing_token_id_think_close", false)
    }
  }

  const trimmedAnswer = contentText.trim()
  if (trimmedAnswer.length === 0) {
    return fail("empty_post_think_answer", tokenIdClosedThink)
  }

  return {
    passed: true,
    stopReason: rawStop || "eos",
    tokenIdClosedThink,
    thinkCloseTokenId: QWEN4_THINK_CLOSE_TOKEN_ID,
    answerText: contentText,
    ...(telemetry !== undefined ? { telemetry } : {})
  }
}

