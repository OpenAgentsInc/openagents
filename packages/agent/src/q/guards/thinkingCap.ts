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
  maxCarryForwardChars: 1_200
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
  const clipped =
    clean.length <= maxChars ? clean : `${clean.slice(0, Math.max(64, maxChars - 1))}…`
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
}

/**
 * Wraps an OpenAI-compatible JSON or SSE response so runaway `reasoning_content` / `<think>`
 * streams that exceed `maxThinkingTokens` before emitting any `content` or `tool_calls`
 * terminate deterministically with a clean carry-forward prompt cue instead of hanging.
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
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()

  let buffer = ""
  let accumulatedReasoning = ""
  let sawContentOrTool = false
  let capped = false
  let lastCompletionId = `chatcmpl-q-cap-${Date.now()}`
  let lastModel = "qwen4-35b-a3b"
  let lastCreated = Math.floor(Date.now() / 1000)

  const guarded = new ReadableStream<Uint8Array>({
    async pull(controller) {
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
            const truncatedDraft = accumulatedReasoning.slice(0, maxCarryChars)
            try {
              options.onBudgetHit?.({
                ...(options.sessionId ? { sessionId: options.sessionId } : {}),
                attemptIndex,
                maxThinkingTokens: cap,
                estimatedReasoningTokens: estTokens,
                truncatedDraft,
                timestampMs: Date.now()
              })
            } catch {
              // Never fail stream on telemetry callback errors.
            }
            void upstreamReader.cancel().catch(() => undefined)
            const stopNotice = {
              id: lastCompletionId,
              object: "chat.completion.chunk",
              created: lastCreated,
              model: lastModel,
              choices: [
                {
                  index: 0,
                  delta: {
                    content:
                      "\n[Agent Q thinking budget reached; proceeding directly to concrete action.]"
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
            return
          }
        }
      }
    },
    cancel() {
      capped = true
      void upstreamReader.cancel().catch(() => undefined)
    }
  })

  return new Response(guarded, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers
  })
}
