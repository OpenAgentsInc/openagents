// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception — Agent Q Phase Q1 thinking cap controller)
/**
 * Agent Q Hard Thinking-Token Cap & Carry-Forward Controller (`q.guard.thinking-cap`).
 *
 * Prevents unbounded `<think>` / `reasoning_content` spirals on local `Qwen4-35B-A3B`
 * (the root cause of the 90.2s timeout measured in `q0-baseline-ledger.md`):
 * 1. Assigns stepped reasoning budgets across consecutive capped attempts (`512 -> 256 -> 128`)
 *    paired with Psionic sampler `reasoning_effort` (`high -> low -> off`).
 * 2. Streams SSE / JSON responses through a deterministic token-budget transform that counts
 *    emitted `reasoning_content` tokens in real time and cleanly closes runaway `<think>`
 *    phases when `reasoningTokens >= maxThinkingTokens` with zero emitted `content` or `tool_calls`,
 *    cancelling the upstream decode reader in `< 5 ms` and Synthesizing a clean stop chunk.
 * 3. Preserves the truncated reasoning draft via `buildThinkingCapCarryForwardCue` so the next
 *    step acts immediately on the work already deduced instead of restarting from scratch.
 */

export type QReasoningEffortLevel = "off" | "low" | "medium" | "high" | "xhigh"

export interface QThinkingCapPolicy {
  /** Per-attempt thinking token budgets (`attempt = 0, 1, 2+`). Default: `[512, 256, 128]`. */
  readonly stepBudgets: ReadonlyArray<number>
  /** Corresponding `psionic-qwen4-serve` `reasoning_effort` levels. Default: `["high", "low", "off"]`. */
  readonly effortLevels: ReadonlyArray<QReasoningEffortLevel>
  /** Approximate UTF-8 character-to-token divisor for streaming delta estimation (default: `3.8`). */
  readonly charsPerTokenEstimate: number
  /** Maximum characters of truncated reasoning draft retained for carry-forward cues (default: `1200`). */
  readonly maxCarryForwardChars: number
}

export const DEFAULT_Q_THINKING_CAP_POLICY: QThinkingCapPolicy = {
  stepBudgets: [512, 256, 128],
  effortLevels: ["low", "low", "off"],
  charsPerTokenEstimate: 3.8,
  maxCarryForwardChars: 2_400
}

export interface QThinkingBudgetResolution {
  readonly attemptIndex: number
  readonly maxThinkingTokens: number
  readonly reasoningEffort: QReasoningEffortLevel
}

export interface QThinkingCapHitReceipt {
  readonly sessionId?: string | undefined
  readonly attemptIndex: number
  readonly maxThinkingTokens: number
  readonly estimatedReasoningTokens: number
  readonly truncatedDraft: string
  readonly timestampMs: number
}

export const resolveThinkingBudgetForAttempt = (
  attemptIndex: number,
  policyOverride?: Partial<QThinkingCapPolicy> | undefined
): QThinkingBudgetResolution => {
  const policy: QThinkingCapPolicy = {
    ...DEFAULT_Q_THINKING_CAP_POLICY,
    ...policyOverride
  }
  const safeIdx = Math.max(0, Math.floor(attemptIndex))
  const budgets = policy.stepBudgets.length > 0 ? policy.stepBudgets : [512, 256, 128]
  const efforts =
    policy.effortLevels.length > 0 ? policy.effortLevels : (["high", "low", "off"] as const)
  const budgetIdx = Math.min(safeIdx, budgets.length - 1)
  const effortIdx = Math.min(safeIdx, efforts.length - 1)
  const rawBudget = budgets[budgetIdx] ?? 128
  const effort = efforts[effortIdx] ?? "off"
  return {
    attemptIndex: safeIdx,
    maxThinkingTokens: effort === "off" ? 0 : Math.max(32, Math.floor(rawBudget)),
    reasoningEffort: effort
  }
}

export const estimateReasoningTokens = (
  reasoningText: string,
  charsPerTokenEstimate = DEFAULT_Q_THINKING_CAP_POLICY.charsPerTokenEstimate
): number => {
  if (!reasoningText) return 0
  const divisor = Math.max(1, charsPerTokenEstimate)
  return Math.ceil(reasoningText.length / divisor)
}

export const buildThinkingCapCarryForwardCue = (
  truncatedDraft: string,
  nextBudgetTokens: number,
  maxChars = DEFAULT_Q_THINKING_CAP_POLICY.maxCarryForwardChars
): string => {
  const clean = truncatedDraft.trim()
  let clipped = clean
  if (clean.length > maxChars) {
    const safeMax = Math.max(64, maxChars)
    const headLen = Math.floor(safeMax * 0.35)
    const tailLen = Math.max(16, safeMax - headLen - 5)
    clipped = `${clean.slice(0, headLen)} … ${clean.slice(clean.length - tailLen)}`
  }
  const budgetNote =
    nextBudgetTokens <= 0
      ? "Thinking is disabled for this immediate recovery step (`reasoning_effort=off`): emit your concrete tool call or answer directly."
      : `Next step thinking budget is capped at ${nextBudgetTokens} tokens: do not re-derive known facts; emit your concrete tool call or answer directly.`
  return [
    "<thinking_cap_carry_forward>",
    budgetNote,
    clipped.length > 0 ? `Prior partial analysis:\n${clipped}` : "",
    "</thinking_cap_carry_forward>"
  ]
    .filter((line) => line.length > 0)
    .join("\n")
}

export interface WrapResponseWithThinkingCapOptions {
  readonly maxThinkingTokens: number
  readonly attemptIndex?: number | undefined
  readonly sessionId?: string | undefined
  readonly charsPerTokenEstimate?: number | undefined
  readonly maxCarryForwardChars?: number | undefined
  readonly onBudgetHit?: ((receipt: QThinkingCapHitReceipt) => void) | undefined
  /** Invoked when the stream completes normally without hitting `maxThinkingTokens`. */
  readonly onCleanFinish?: (() => void) | undefined
  /**
   * Optional seamless in-stream continuation callback (#14486).
   * When provided and `reasoningTokens >= maxThinkingTokens` before any `content` or `tool_calls`,
   * cancels the runaway `<think>` reader and pipes the returned `reasoning_effort="off"` SSE
   * `Response` directly into the active stream instead of terminating the turn with a stop notice.
   */
  readonly continueAfterCap?: ((receipt: QThinkingCapHitReceipt) => Promise<Response | null>) | undefined
}

const transformContinuationEvent = (
  rawEvent: string,
  cappedReasoningTokens: number
): string | null => {
  const lines = rawEvent.split("\n")
  const outLines: string[] = []
  let hasAnyData = false

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed.startsWith("data:")) {
      outLines.push(line)
      continue
    }
    const payload = trimmed.slice(5).trim()
    if (!payload || payload === "[DONE]") {
      hasAnyData = true
      outLines.push(line)
      continue
    }
    try {
      const parsed = JSON.parse(payload) as Record<string, unknown>
      const choices = parsed["choices"]
      if (Array.isArray(choices) && choices.length > 0) {
        const c0 = choices[0] as Record<string, unknown> | undefined
        const finishReason = c0?.["finish_reason"]
        const delta =
          c0 && typeof c0["delta"] === "object" && c0["delta"] !== null
            ? (c0["delta"] as Record<string, unknown>)
            : null
        if (delta && (finishReason === null || finishReason === undefined)) {
          const hasContent = typeof delta["content"] === "string" && delta["content"].length > 0
          const hasReasoning =
            typeof delta["reasoning_content"] === "string" && delta["reasoning_content"].length > 0
          const hasTools = Array.isArray(delta["tool_calls"]) && delta["tool_calls"].length > 0
          if (!hasContent && !hasReasoning && !hasTools && "role" in delta && !parsed["usage"]) {
            // Strip redundant initial role-only frame already emitted on chunk 0.
            continue
          }
          if ("role" in delta && (hasContent || hasReasoning || hasTools)) {
            const { role: _omitRole, ...restDelta } = delta
            choices[0] = { ...c0, delta: restDelta }
          }
        }
      }
      if (
        cappedReasoningTokens > 0 &&
        typeof parsed["usage"] === "object" &&
        parsed["usage"] !== null
      ) {
        const usage = { ...(parsed["usage"] as Record<string, unknown>) }
        const prevComp = typeof usage["completion_tokens"] === "number" ? usage["completion_tokens"] : 0
        const prevTotal = typeof usage["total_tokens"] === "number" ? usage["total_tokens"] : 0
        const prevDetails =
          typeof usage["completion_tokens_details"] === "object" &&
          usage["completion_tokens_details"] !== null
            ? { ...(usage["completion_tokens_details"] as Record<string, unknown>) }
            : {}
        const prevReasoning =
          typeof prevDetails["reasoning_tokens"] === "number" ? prevDetails["reasoning_tokens"] : 0
        prevDetails["reasoning_tokens"] = prevReasoning + cappedReasoningTokens
        usage["completion_tokens"] = prevComp + cappedReasoningTokens
        usage["total_tokens"] = prevTotal + cappedReasoningTokens
        usage["completion_tokens_details"] = prevDetails
        parsed["usage"] = usage
      }
      hasAnyData = true
      outLines.push(`data: ${JSON.stringify(parsed)}`)
    } catch {
      hasAnyData = true
      outLines.push(line)
    }
  }

  if (!hasAnyData) return null
  return outLines.join("\n")
}

/**
 * Wraps an OpenAI-compatible JSON or SSE response so runaway `reasoning_content` / `<think>`
 * streams that exceed `maxThinkingTokens` before emitting any `content` or `tool_calls`
 * seamlessly transition into concrete `reasoning_effort="off"` output via `continueAfterCap`
 * (or terminate deterministically with a fallback notice when no continuation hook is supplied).
 */
export const wrapResponseWithThinkingCap = (
  response: Response,
  options: WrapResponseWithThinkingCapOptions
): Response => {
  const cap = Math.floor(options.maxThinkingTokens)
  if (cap <= 0 || !response.ok || !response.body) {
    return response
  }

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase()
  const charsPerTok =
    options.charsPerTokenEstimate ?? DEFAULT_Q_THINKING_CAP_POLICY.charsPerTokenEstimate
  const maxCarryChars =
    options.maxCarryForwardChars ?? DEFAULT_Q_THINKING_CAP_POLICY.maxCarryForwardChars
  const attemptIndex = options.attemptIndex ?? 0

  if (!contentType.includes("text/event-stream")) {
    return response
  }

  const upstreamReader = response.body.getReader()
  let continuationReader: ReadableStreamDefaultReader<Uint8Array> | null = null
  const contDecoder = new TextDecoder()
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()

  let buffer = ""
  let contBuffer = ""
  let accumulatedReasoning = ""
  let cappedReasoningTokens = 0
  let sawContentOrTool = false
  let capped = false
  let cancelled = false
  let lastCompletionId = `chatcmpl-q-cap-${Date.now()}`
  let lastModel = "qwen4-35b-a3b"
  let lastCreated = Math.floor(Date.now() / 1000)

  const emitFallbackStopNotice = (
    controller: ReadableStreamDefaultController<Uint8Array>,
    estTokens: number
  ) => {
    const stopNotice = {
      id: lastCompletionId,
      object: "chat.completion.chunk",
      created: lastCreated,
      model: lastModel,
      choices: [
        {
          index: 0,
          delta: {
            content: "\n[Agent Q thinking budget reached; proceeding directly to concrete action.]"
          },
          finish_reason: "stop"
        }
      ],
      usage: {
        prompt_tokens: 0,
        completion_tokens: estTokens,
        total_tokens: estTokens,
        completion_tokens_details: { reasoning_tokens: estTokens }
      }
    }
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(stopNotice)}\n\n`))
    controller.enqueue(encoder.encode("data: [DONE]\n\n"))
    controller.close()
  }

  const guarded = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (cancelled) {
        controller.close()
        return
      }
      if (continuationReader !== null) {
        while (true) {
          const { done, value } = await continuationReader.read()
          if (done) {
            if (contBuffer.trim().length > 0) {
              const transformed = transformContinuationEvent(contBuffer, cappedReasoningTokens)
              contBuffer = ""
              if (transformed !== null) {
                controller.enqueue(encoder.encode(`${transformed}\n\n`))
              }
            }
            continuationReader = null
            controller.close()
            return
          }
          contBuffer += contDecoder.decode(value, { stream: true })
          const contEvents = contBuffer.split("\n\n")
          contBuffer = contEvents.pop() ?? ""
          let emittedChunk = false
          for (const rawEv of contEvents) {
            if (!rawEv.trim()) continue
            const transformed = transformContinuationEvent(rawEv, cappedReasoningTokens)
            if (transformed !== null) {
              controller.enqueue(encoder.encode(`${transformed}\n\n`))
              emittedChunk = true
            }
          }
          if (emittedChunk) return
        }
      }

      if (capped) {
        controller.close()
        return
      }

      const { done, value } = await upstreamReader.read()
      if (done) {
        if (buffer.length > 0) {
          controller.enqueue(encoder.encode(buffer))
          buffer = ""
        }
        try {
          options.onCleanFinish?.()
        } catch {
          // Ignore callback errors.
        }
        controller.close()
        return
      }

      buffer += decoder.decode(value, { stream: true })
      const events = buffer.split("\n\n")
      buffer = events.pop() ?? ""

      for (const rawEvent of events) {
        const lines = rawEvent.split("\n")
        for (const line of lines) {
          const trimmed = line.trim()
          if (!trimmed.startsWith("data:")) continue
          const payload = trimmed.slice(5).trim()
          if (!payload || payload === "[DONE]") continue
          try {
            const parsed = JSON.parse(payload) as Record<string, unknown>
            if (typeof parsed["id"] === "string") lastCompletionId = parsed["id"]
            if (typeof parsed["model"] === "string") lastModel = parsed["model"]
            if (typeof parsed["created"] === "number") lastCreated = parsed["created"]
            const choices = parsed["choices"]
            if (Array.isArray(choices) && choices.length > 0) {
              const c0 = choices[0] as Record<string, unknown> | undefined
              const delta =
                c0 && typeof c0["delta"] === "object" && c0["delta"] !== null
                  ? (c0["delta"] as Record<string, unknown>)
                  : null
              if (delta) {
                if (typeof delta["reasoning_content"] === "string") {
                  accumulatedReasoning += delta["reasoning_content"]
                }
                if (typeof delta["content"] === "string" && delta["content"].length > 0) {
                  if (
                    delta["content"].includes("<think>") &&
                    !delta["content"].includes("</think>") &&
                    !sawContentOrTool
                  ) {
                    accumulatedReasoning += delta["content"]
                  } else {
                    sawContentOrTool = true
                  }
                }
                if (Array.isArray(delta["tool_calls"]) && delta["tool_calls"].length > 0) {
                  sawContentOrTool = true
                }
              }
            }
          } catch {
            // Forward non-JSON or status frames untouched.
          }
        }

        controller.enqueue(encoder.encode(`${rawEvent}\n\n`))

        if (!sawContentOrTool && accumulatedReasoning.length > 0) {
          const estTokens = estimateReasoningTokens(accumulatedReasoning, charsPerTok)
          if (estTokens >= cap) {
            capped = true
            cappedReasoningTokens = estTokens
            const truncatedDraft =
              accumulatedReasoning.length <= maxCarryChars
                ? accumulatedReasoning
                : `${accumulatedReasoning.slice(0, Math.floor(maxCarryChars * 0.35))} … ${accumulatedReasoning.slice(accumulatedReasoning.length - Math.max(64, maxCarryChars - Math.floor(maxCarryChars * 0.35) - 3))}`
            const receipt: QThinkingCapHitReceipt = {
              ...(options.sessionId ? { sessionId: options.sessionId } : {}),
              attemptIndex,
              maxThinkingTokens: cap,
              estimatedReasoningTokens: estTokens,
              truncatedDraft,
              timestampMs: Date.now()
            }
            try {
              options.onBudgetHit?.(receipt)
            } catch {
              // Never fail stream on telemetry callback errors.
            }
            void upstreamReader.cancel().catch(() => undefined)

            if (options.continueAfterCap) {
              try {
                const contRes = await options.continueAfterCap(receipt)
                if (cancelled) {
                  void contRes?.body?.cancel().catch(() => undefined)
                  controller.close()
                  return
                }
                if (contRes && contRes.ok && contRes.body) {
                  continuationReader = contRes.body.getReader()
                  return
                }
              } catch (err) {
                if (cancelled) {
                  controller.error(err)
                  return
                }
              }
            }

            emitFallbackStopNotice(controller, estTokens)
            return
          }
        }
      }
    },
    cancel() {
      cancelled = true
      capped = true
      void upstreamReader.cancel().catch(() => undefined)
      void continuationReader?.cancel().catch(() => undefined)
    }
  })

  return new Response(guarded, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers
  })
}
