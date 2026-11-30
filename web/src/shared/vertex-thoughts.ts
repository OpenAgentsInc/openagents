/**
 * Vertex AI OpenAI-compatible Gemini thinking helpers.
 *
 * Vertex AI's OpenAI-compatible `/chat/completions` endpoint differs from standard
 * OpenAI reasoning streams in two ways:
 * 1. Requests must send `google.thinking_config: { include_thoughts: true, thinking_level }`
 *    WITHOUT `reasoning_effort` (sending both fails with HTTP 400; sending `reasoning_effort`
 *    alone computes thoughts internally without streaming thought text).
 * 2. Streamed thought summaries arrive in `choices[*].delta.content` tagged with
 *    `choices[*].delta.extra_content.google.thought === true`, whereas `@opencode/ai`
 *    reads reasoning deltas from `delta.reasoning_content`.
 *
 * This module normalizes requests for Vertex and rewrites thought chunks into standard
 * `reasoning_content` while preserving `extra_content.google.thought_signature` verbatim.
 */

import { sanitizeMultimodalMessages } from "./vertex-media.ts"

const REPLAY_REASONING_KEYS = [
  "reasoning_content",
  "reasoning",
  "reasoning_text",
  "reasoning_details",
  "reasoning_opaque"
] as const

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export const isDirectVertexInferenceUrl = (url: string): boolean => {
  try {
    const parsed = new URL(url)
    return parsed.hostname.endsWith("aiplatform.googleapis.com") ||
      parsed.hostname.endsWith("aiplatform.us.rep.googleapis.com") ||
      (parsed.hostname.includes("aiplatform") && parsed.hostname.endsWith(".googleapis.com"))
  } catch {
    return false
  }
}

export const mapReasoningEffortToVertexLevel = (
  effort: unknown
): "LOW" | "MEDIUM" | "HIGH" | null => {
  if (typeof effort !== "string") return null
  switch (effort.trim().toLowerCase()) {
    case "minimal":
    case "low":
      return "LOW"
    case "medium":
      return "MEDIUM"
    case "high":
    case "xhigh":
    case "max":
      return "HIGH"
    default:
      return null
  }
}

/**
 * Strips replayed `reasoning_content` / `reasoning_*` keys from prior assistant messages
 * because Vertex AI's OpenAI-compatible endpoint rejects unknown message fields and
 * tracks thought continuity via `tool_calls[*].extra_content.google.thought_signature`.
 */
export const stripReplayedReasoningFields = (
  messages: ReadonlyArray<unknown>
): ReadonlyArray<unknown> => {
  let changed = false
  const cleaned = messages.map((msg) => {
    if (!isRecord(msg)) return msg
    let hasReasoningKey = false
    for (const key of REPLAY_REASONING_KEYS) {
      if (key in msg) {
        hasReasoningKey = true
        break
      }
    }
    if (!hasReasoningKey) return msg
    changed = true
    const copy: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(msg)) {
      if ((REPLAY_REASONING_KEYS as ReadonlyArray<string>).includes(key)) continue
      copy[key] = value
    }
    return copy
  })
  return changed ? cleaned : messages
}

/**
 * Normalizes a Vertex AI Gemini Chat Completions request body so Vertex streams real
 * thought summaries without conflicting with `reasoning_effort`.
 */
export const applyVertexThinkingConfig = (
  upstreamBody: Record<string, unknown>,
  rawRec: Readonly<Record<string, unknown>> = upstreamBody
): void => {
  if (Array.isArray(upstreamBody["messages"])) {
    const noReasoning = stripReplayedReasoningFields(upstreamBody["messages"])
    const mediaSanitized = sanitizeMultimodalMessages(noReasoning)
    upstreamBody["messages"] = mediaSanitized.messages
  }

  const rawEffort =
    typeof rawRec["reasoning_effort"] === "string"
      ? rawRec["reasoning_effort"].trim().toLowerCase()
      : undefined
  delete upstreamBody["reasoning_effort"]

  const existingGoogle = isRecord(rawRec["google"]) ? { ...rawRec["google"] } : {}
  const existingThinking = isRecord(existingGoogle["thinking_config"])
    ? { ...existingGoogle["thinking_config"] }
    : {}

  const callerDisabledThoughts =
    rawEffort === "none" || existingThinking["include_thoughts"] === false

  if (callerDisabledThoughts) {
    existingThinking["include_thoughts"] = false
    existingGoogle["thinking_config"] = existingThinking
    upstreamBody["google"] = existingGoogle
    return
  }

  const mappedLevel = mapReasoningEffortToVertexLevel(rawEffort)
  const existingLevel =
    typeof existingThinking["thinking_level"] === "string" &&
    existingThinking["thinking_level"].trim().length > 0
      ? existingThinking["thinking_level"].trim().toUpperCase()
      : undefined

  existingThinking["include_thoughts"] = true
  existingThinking["thinking_level"] = mappedLevel ?? existingLevel ?? "MEDIUM"
  existingGoogle["thinking_config"] = existingThinking
  upstreamBody["google"] = existingGoogle
}

const rewriteThoughtContainer = (container: Record<string, unknown>): boolean => {
  const extra = container["extra_content"]
  if (!isRecord(extra)) return false
  const google = extra["google"]
  if (!isRecord(google) || google["thought"] !== true) return false

  if (typeof container["content"] === "string") {
    if (container["content"].length > 0) {
      const existingReasoning =
        typeof container["reasoning_content"] === "string" ? container["reasoning_content"] : ""
      container["reasoning_content"] = existingReasoning + container["content"]
    }
    delete container["content"]
  }

  const nextGoogle: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(google)) {
    if (key === "thought") continue
    nextGoogle[key] = value
  }
  const nextExtra: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(extra)) {
    if (key === "google") continue
    nextExtra[key] = value
  }
  if (Object.keys(nextGoogle).length > 0) {
    nextExtra["google"] = nextGoogle
  }
  if (Object.keys(nextExtra).length > 0) {
    container["extra_content"] = nextExtra
  } else {
    delete container["extra_content"]
  }
  return true
}

/**
 * Rewrites a JSON chat-completion chunk or non-streaming response body from Vertex AI
 * so `extra_content.google.thought === true` content becomes `reasoning_content`.
 */
export const rewriteVertexThoughtJsonPayload = (payload: string): string => {
  if (!payload.includes('"thought"')) return payload
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    return payload
  }
  if (!isRecord(parsed) || !Array.isArray(parsed["choices"])) return payload

  let mutated = false
  for (const choice of parsed["choices"]) {
    if (!isRecord(choice)) continue
    if (isRecord(choice["delta"]) && rewriteThoughtContainer(choice["delta"])) {
      mutated = true
    }
    if (isRecord(choice["message"]) && rewriteThoughtContainer(choice["message"])) {
      mutated = true
    }
  }
  return mutated ? JSON.stringify(parsed) : payload
}

/**
 * Rewrites a single SSE line (without trailing `\n`, preserving optional trailing `\r`).
 */
export const rewriteVertexThoughtSseLine = (rawLine: string): string => {
  if (!rawLine.includes('"thought"')) return rawLine
  const hasCr = rawLine.endsWith("\r")
  const line = hasCr ? rawLine.slice(0, -1) : rawLine
  const trimmedStart = line.trimStart()
  if (!trimmedStart.startsWith("data:")) return rawLine
  const payload = trimmedStart.slice(5).trim()
  if (!payload || payload === "[DONE]") return rawLine
  const rewritten = rewriteVertexThoughtJsonPayload(payload)
  if (rewritten === payload) return rawLine
  return `data: ${rewritten}${hasCr ? "\r" : ""}`
}

/**
 * Streaming SSE transform that rewrites Vertex AI thought chunks to `delta.reasoning_content`
 * immediately as each line arrives (zero cross-event buffering).
 */
export const createVertexThoughtSseTransformStream = (): TransformStream<
  Uint8Array,
  Uint8Array
> => {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let carry = ""
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      carry += decoder.decode(chunk, { stream: true })
      const lines = carry.split("\n")
      carry = lines.pop() ?? ""
      if (lines.length === 0) return
      let out = ""
      for (const line of lines) {
        out += `${rewriteVertexThoughtSseLine(line)}\n`
      }
      controller.enqueue(encoder.encode(out))
    },
    flush(controller) {
      const tail = carry + decoder.decode()
      carry = ""
      if (tail.length > 0) {
        controller.enqueue(encoder.encode(rewriteVertexThoughtSseLine(tail)))
      }
    }
  })
}
