import { Option, Schema } from "effect"

const VertexJsonUnknownSchema = Schema.fromJsonString(Schema.Unknown)
const decodeVertexJsonUnknownOption = Schema.decodeUnknownOption(VertexJsonUnknownSchema)

/**
 * Vertex AI OpenAI-compatible Gemini thinking & lineage-tagged `thought_signature` helpers (`#14253`).
 *
 * Vertex AI's OpenAI-compatible `/chat/completions` endpoint differs from standard
 * OpenAI reasoning streams in three critical ways:
 * 1. Requests must send `google.thinking_config: { include_thoughts: true, thinking_level }`
 *    WITHOUT `reasoning_effort` (sending both fails with HTTP 400).
 * 2. Streamed thought summaries arrive in `choices[*].delta.content` tagged with
 *    `choices[*].delta.extra_content.google.thought === true`, whereas `@opencode/ai`
 *    reads reasoning deltas from `delta.reasoning_content`.
 * 3. Cryptographic `thought_signature` tokens are emitted on both `tool_calls[*]` AND
 *    text-only assistant responses, and are strictly bound to the originating model lineage.
 *    Replaying Model A's `thought_signature` on Model B (or leaking `extra_content.google`
 *    to non-Google providers such as local Psionic) causes HTTP 400 validation errors.
 */

import { sanitizeMultimodalMessages } from "./vertex-media.ts"

export const VERTEX_THOUGHT_SIG_FORMAT = "vertex-thought-signature-v1"
export const VERTEX_THOUGHT_SIG_PREFIX = "oa_tsig_v1|"

const REPLAY_REASONING_KEYS = [
  "reasoning_content",
  "reasoning",
  "reasoning_text",
  "reasoning_details",
  "reasoning_opaque"
] as const

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export interface VertexThoughtRewriteOptions {
  readonly modelId?: string | undefined
  readonly thinkingLevel?: string | undefined
  /**
   * When `true` (client-side SSE/JSON intake before `@opencode/ai` schema decoding),
   * wraps `tool_calls[*].extra_content.google.thought_signature` in a reversible lineage
   * envelope (`oa_tsig_v1|<modelId>|<level>|<rawSig>`) so `@opencode/ai`'s strict
   * `ExtraContent` schema preserves model lineage in SQLite across multi-model switches.
   */
  readonly encodeClientLineageEnvelope?: boolean | undefined
}

export interface DecodedLineageThoughtSignature {
  readonly rawSignature: string
  readonly modelId?: string | undefined
  readonly thinkingLevel?: string | undefined
  readonly wasEncoded: boolean
}

/**
 * Canonicalizes Gemini / OpenAgents model identifiers so client (`google/gemini-4-neon`)
 * and server (`gemini-4-neon`, `publishers/google/models/gemini-4-neon`) compare equal.
 */
export const normalizeThoughtSignatureModelId = (rawModelId: unknown): string => {
  if (typeof rawModelId !== "string") return ""
  let clean = rawModelId.trim().toLowerCase()
  if (!clean) return ""
  if (clean.startsWith("openagents/")) {
    clean = clean.slice("openagents/".length)
  }
  const pubIdx = clean.indexOf("publishers/google/models/")
  if (pubIdx >= 0) {
    clean = `google/${clean.slice(pubIdx + "publishers/google/models/".length)}`
  } else if (clean.startsWith("models/gemini-")) {
    clean = `google/${clean.slice("models/".length)}`
  } else if (clean.startsWith("gemini-")) {
    clean = `google/${clean}`
  }
  return clean
}

export const encodeLineageThoughtSignature = (
  rawSignature: string,
  modelId?: string,
  thinkingLevel?: string
): string => {
  const decoded = decodeLineageThoughtSignature(rawSignature)
  const normModel = normalizeThoughtSignatureModelId(modelId ?? decoded.modelId)
  const normLevel = (thinkingLevel ?? decoded.thinkingLevel ?? "").trim().toUpperCase()
  if (!normModel) return decoded.rawSignature
  return `${VERTEX_THOUGHT_SIG_PREFIX}${normModel}|${normLevel}|${decoded.rawSignature}`
}

export const decodeLineageThoughtSignature = (
  value: string
): DecodedLineageThoughtSignature => {
  if (!value.startsWith(VERTEX_THOUGHT_SIG_PREFIX)) {
    return { rawSignature: value, wasEncoded: false }
  }
  const rest = value.slice(VERTEX_THOUGHT_SIG_PREFIX.length)
  const firstSep = rest.indexOf("|")
  if (firstSep < 0) {
    return { rawSignature: value, wasEncoded: false }
  }
  const secondSep = rest.indexOf("|", firstSep + 1)
  if (secondSep < 0) {
    return { rawSignature: value, wasEncoded: false }
  }
  const rawModel = rest.slice(0, firstSep)
  const rawLevel = rest.slice(firstSep + 1, secondSep)
  const sig = rest.slice(secondSep + 1)
  const modelId = normalizeThoughtSignatureModelId(rawModel)
  return {
    rawSignature: sig,
    ...(modelId ? { modelId } : {}),
    ...(rawLevel ? { thinkingLevel: rawLevel } : {}),
    wasEncoded: true
  }
}

export const isDirectVertexInferenceUrl = (url: string): boolean => {
  try {
    const parsed = new URL(url)
    return (
      parsed.hostname.endsWith("aiplatform.googleapis.com") ||
      parsed.hostname.endsWith("aiplatform.us.rep.googleapis.com") ||
      (parsed.hostname.includes("aiplatform") && parsed.hostname.endsWith(".googleapis.com"))
    )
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

interface ExtractedSignatureMeta {
  readonly rawSignature: string
  readonly modelId: string
  readonly thinkingLevel: string
}

const extractContainerGoogleSig = (
  extraRaw: unknown
): ExtractedSignatureMeta | null => {
  if (!isRecord(extraRaw) || !isRecord(extraRaw["google"])) return null
  const google = extraRaw["google"]
  if (typeof google["thought_signature"] !== "string" || google["thought_signature"].length === 0) {
    return null
  }
  const dec = decodeLineageThoughtSignature(google["thought_signature"])
  const explicitModel = normalizeThoughtSignatureModelId(google["thoughtSignatureModelId"])
  const explicitLevel =
    typeof google["thoughtSignatureLevel"] === "string"
      ? google["thoughtSignatureLevel"].trim().toUpperCase()
      : ""
  return {
    rawSignature: dec.rawSignature,
    modelId: explicitModel || dec.modelId || "",
    thinkingLevel: explicitLevel || dec.thinkingLevel || ""
  }
}

const extractReasoningDetailsSig = (
  detailsRaw: unknown
): ExtractedSignatureMeta | null => {
  if (!Array.isArray(detailsRaw)) return null
  for (let i = detailsRaw.length - 1; i >= 0; i--) {
    const item = detailsRaw[i]
    if (!isRecord(item)) continue
    if (
      item["type"] === "reasoning.encrypted" &&
      item["format"] === VERTEX_THOUGHT_SIG_FORMAT &&
      typeof item["data"] === "string" &&
      item["data"].length > 0
    ) {
      const dec = decodeLineageThoughtSignature(item["data"])
      const explicitModel = normalizeThoughtSignatureModelId(item["thoughtSignatureModelId"])
      const explicitLevel =
        typeof item["thoughtSignatureLevel"] === "string"
          ? item["thoughtSignatureLevel"].trim().toUpperCase()
          : ""
      return {
        rawSignature: dec.rawSignature,
        modelId: explicitModel || dec.modelId || "",
        thinkingLevel: explicitLevel || dec.thinkingLevel || ""
      }
    }
  }
  return null
}

const stripGoogleFromExtraContent = (
  extraRaw: unknown
): Record<string, unknown> | undefined => {
  if (!isRecord(extraRaw)) return undefined
  const nextExtra: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(extraRaw)) {
    if (k === "google") continue
    nextExtra[k] = v
  }
  return Object.keys(nextExtra).length > 0 ? nextExtra : undefined
}

/**
 * Pre-flight non-mutating filter over outbound `messages` for `targetModelId`:
 * - Strips replayed `reasoning_content` / `reasoning_*` fields rejected by Vertex AI.
 * - Replays matching `thought_signature`s (unwrapped to clean Vertex wire format) on BOTH
 *   `tool_calls[*].extra_content.google.thought_signature` AND text-only assistant messages.
 * - Strips mismatched `thought_signature`s when `thoughtSignatureModelId !== targetModelId`,
 *   and strips all Google `extra_content` when `allowGoogleSignatures === false` (e.g. Psionic).
 */
export const filterReplayedThoughtSignatures = (
  messages: ReadonlyArray<unknown>,
  options?: {
    readonly targetModelId?: string | undefined
    readonly allowGoogleSignatures?: boolean | undefined
  }
): { readonly messages: ReadonlyArray<unknown>; readonly mutated: boolean } => {
  const allowGoogle = options?.allowGoogleSignatures !== false
  const targetModel = normalizeThoughtSignatureModelId(options?.targetModelId)
  let mutated = false

  const nextMessages = messages.map((rawMsg) => {
    if (!isRecord(rawMsg) || rawMsg["role"] !== "assistant") {
      return rawMsg
    }

    const detailsSig = extractReasoningDetailsSig(rawMsg["reasoning_details"])
    const msgExtraSig = extractContainerGoogleSig(rawMsg["extra_content"])
    const fallbackTextSig = msgExtraSig ?? detailsSig

    let msgChanged = false
    const copy: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(rawMsg)) {
      if (allowGoogle && (REPLAY_REASONING_KEYS as ReadonlyArray<string>).includes(k)) {
        msgChanged = true
        continue
      }
      if (!allowGoogle && k === "reasoning_details" && Array.isArray(v)) {
        const filteredDetails = v.filter(
          (item) => !(isRecord(item) && item["format"] === VERTEX_THOUGHT_SIG_FORMAT)
        )
        if (filteredDetails.length !== v.length) {
          msgChanged = true
          if (filteredDetails.length > 0) copy[k] = filteredDetails
          continue
        }
      }
      copy[k] = v
    }

    const rawToolCalls = Array.isArray(rawMsg["tool_calls"]) ? rawMsg["tool_calls"] : null
    const hasToolCalls = rawToolCalls !== null && rawToolCalls.length > 0

    if (hasToolCalls) {
      let toolsChanged = false
      const nextToolCalls = rawToolCalls.map((rawTc) => {
        if (!isRecord(rawTc)) return rawTc
        const tcSig = extractContainerGoogleSig(rawTc["extra_content"])
        if (!tcSig) {
          if (!allowGoogle && isRecord(rawTc["extra_content"]) && "google" in rawTc["extra_content"]) {
            toolsChanged = true
            const cleanedExtra = stripGoogleFromExtraContent(rawTc["extra_content"])
            const tcCopy = { ...rawTc }
            if (cleanedExtra) tcCopy["extra_content"] = cleanedExtra
            else delete tcCopy["extra_content"]
            return tcCopy
          }
          return rawTc
        }
        const effectiveModel = tcSig.modelId || fallbackTextSig?.modelId || ""
        const matchesTarget =
          allowGoogle &&
          (effectiveModel.length === 0 || targetModel.length === 0 || effectiveModel === targetModel)

        if (!matchesTarget) {
          toolsChanged = true
          const cleanedExtra = stripGoogleFromExtraContent(rawTc["extra_content"])
          const tcCopy = { ...rawTc }
          if (cleanedExtra) tcCopy["extra_content"] = cleanedExtra
          else delete tcCopy["extra_content"]
          return tcCopy
        }

        // Ensure clean Vertex wire format `{ google: { thought_signature: rawSignature } }`
        const existingGoogle = (rawTc["extra_content"] as Record<string, unknown>)["google"] as Record<string, unknown>
        const needsCleanUnwrap =
          existingGoogle["thought_signature"] !== tcSig.rawSignature ||
          "thoughtSignatureModelId" in existingGoogle ||
          "thoughtSignatureLevel" in existingGoogle ||
          "thought" in existingGoogle
        if (!needsCleanUnwrap) return rawTc

        toolsChanged = true
        const baseExtra = stripGoogleFromExtraContent(rawTc["extra_content"]) ?? {}
        return {
          ...rawTc,
          extra_content: {
            ...baseExtra,
            google: {
              thought_signature: tcSig.rawSignature
            }
          }
        }
      })

      if (toolsChanged) {
        copy["tool_calls"] = nextToolCalls
        msgChanged = true
      }

      // Remove any stray message-level google signature on tool-calling turns (Vertex expects it on tool_calls[*]).
      if (isRecord(copy["extra_content"]) && "google" in copy["extra_content"]) {
        const cleanedMsgExtra = stripGoogleFromExtraContent(copy["extra_content"])
        if (cleanedMsgExtra) copy["extra_content"] = cleanedMsgExtra
        else delete copy["extra_content"]
        msgChanged = true
      }
    } else if (fallbackTextSig) {
      const effectiveModel = fallbackTextSig.modelId
      const matchesTarget =
        allowGoogle &&
        (effectiveModel.length === 0 || targetModel.length === 0 || effectiveModel === targetModel)

      if (!matchesTarget) {
        if (isRecord(copy["extra_content"]) && "google" in copy["extra_content"]) {
          const cleanedMsgExtra = stripGoogleFromExtraContent(copy["extra_content"])
          if (cleanedMsgExtra) copy["extra_content"] = cleanedMsgExtra
          else delete copy["extra_content"]
          msgChanged = true
        }
      } else {
        const curExtra = isRecord(copy["extra_content"]) ? copy["extra_content"] : null
        const curGoogle = curExtra && isRecord(curExtra["google"]) ? curExtra["google"] : null
        const alreadyClean =
          curGoogle !== null &&
          curGoogle["thought_signature"] === fallbackTextSig.rawSignature &&
          Object.keys(curGoogle).length === 1
        if (!alreadyClean) {
          const baseExtra = stripGoogleFromExtraContent(copy["extra_content"]) ?? {}
          copy["extra_content"] = {
            ...baseExtra,
            google: {
              thought_signature: fallbackTextSig.rawSignature
            }
          }
          msgChanged = true
        }
      }
    } else if (!allowGoogle && isRecord(copy["extra_content"]) && "google" in copy["extra_content"]) {
      const cleanedMsgExtra = stripGoogleFromExtraContent(copy["extra_content"])
      if (cleanedMsgExtra) copy["extra_content"] = cleanedMsgExtra
      else delete copy["extra_content"]
      msgChanged = true
    }

    if (msgChanged) {
      mutated = true
      return copy
    }
    return rawMsg
  })

  return {
    messages: mutated ? nextMessages : messages,
    mutated
  }
}

/**
 * Strips Foreign Google `extra_content` / `thought_signature` payloads before dispatching
 * to non-Google providers (e.g. local Psionic Inkling / Ergo) without mutating stored history.
 */
export const stripForeignGoogleThoughtSignatures = (
  messages: ReadonlyArray<unknown>
): { readonly messages: ReadonlyArray<unknown>; readonly mutated: boolean } =>
  filterReplayedThoughtSignatures(messages, { allowGoogleSignatures: false })

/**
 * Strips replayed `reasoning_content` / `reasoning_*` keys from prior assistant messages
 * while preserving/filtering lineage-matched `thought_signature`s for `targetModelId`.
 */
export const stripReplayedReasoningFields = (
  messages: ReadonlyArray<unknown>,
  targetModelId?: string
): ReadonlyArray<unknown> =>
  filterReplayedThoughtSignatures(messages, {
    targetModelId,
    allowGoogleSignatures: true
  }).messages

/**
 * Normalizes a Vertex AI Gemini Chat Completions request body so Vertex streams real
 * thought summaries without conflicting with `reasoning_effort` and filters replayed
 * `thought_signature`s by target model lineage.
 */
export const applyVertexThinkingConfig = (
  upstreamBody: Record<string, unknown>,
  rawRec: Readonly<Record<string, unknown>> = upstreamBody
): void => {
  const targetModelId =
    typeof upstreamBody["model"] === "string"
      ? upstreamBody["model"]
      : typeof rawRec["model"] === "string"
        ? rawRec["model"]
        : undefined

  if (Array.isArray(upstreamBody["messages"])) {
    const sigFiltered = filterReplayedThoughtSignatures(upstreamBody["messages"], {
      targetModelId,
      allowGoogleSignatures: true
    })
    const mediaSanitized = sanitizeMultimodalMessages(sigFiltered.messages, {
      normalizePdfFilePartsForVertex: true
    })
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

const stampToolCallsLineage = (
  toolCallsRaw: unknown,
  modelId: string,
  thinkingLevel: string,
  encodeEnvelope: boolean
): boolean => {
  if (!Array.isArray(toolCallsRaw)) return false
  let mutated = false
  for (const tc of toolCallsRaw) {
    if (!isRecord(tc) || !isRecord(tc["extra_content"])) continue
    const extra = tc["extra_content"]
    const google = extra["google"]
    if (!isRecord(google) || typeof google["thought_signature"] !== "string" || !google["thought_signature"]) {
      continue
    }
    const dec = decodeLineageThoughtSignature(google["thought_signature"])
    const effModel =
      modelId ||
      dec.modelId ||
      normalizeThoughtSignatureModelId(google["thoughtSignatureModelId"])
    const effLevel =
      thinkingLevel ||
      dec.thinkingLevel ||
      (typeof google["thoughtSignatureLevel"] === "string"
        ? google["thoughtSignatureLevel"].trim().toUpperCase()
        : "")
    const nextSig =
      encodeEnvelope && effModel
        ? encodeLineageThoughtSignature(dec.rawSignature, effModel, effLevel)
        : dec.rawSignature
    if (
      google["thought_signature"] !== nextSig ||
      (effModel && google["thoughtSignatureModelId"] !== effModel) ||
      (effLevel && google["thoughtSignatureLevel"] !== effLevel)
    ) {
      const nextGoogle: Record<string, unknown> = {
        ...google,
        thought_signature: nextSig,
        ...(effModel ? { thoughtSignatureModelId: effModel } : {}),
        ...(effLevel ? { thoughtSignatureLevel: effLevel } : {})
      }
      tc["extra_content"] = { ...extra, google: nextGoogle }
      mutated = true
    }
  }
  return mutated
}

const THINK_BLOCK_RE = /<(?:think|thought)>([\s\S]*?)<\/(?:think|thought)>/gi
const CLOSE_THINK_RE = /<\/(?:think|thought)>/i

const hasInlineThinkTags = (text: string): boolean =>
  text.includes("<think>") ||
  text.includes("</think>") ||
  text.includes("<thought>") ||
  text.includes("</thought>") ||
  /<\/?(?:think|thought)>/i.test(text)

const splitInlineThinkBlocks = (
  raw: string
): { readonly hasThinkBlock: boolean; readonly reasoning: string; readonly answer: string } => {
  if (!hasInlineThinkTags(raw)) {
    return { hasThinkBlock: false, reasoning: "", answer: raw }
  }
  const thoughtParts: Array<string> = []
  let matchedPaired = false
  let remainder = raw.replace(THINK_BLOCK_RE, (_full, inner: string) => {
    matchedPaired = true
    const clean = inner.trim()
    if (clean.length > 0) thoughtParts.push(clean)
    return ""
  })
  if (!matchedPaired) {
    const closeMatch = CLOSE_THINK_RE.exec(remainder)
    if (closeMatch && closeMatch.index !== undefined) {
      const before = remainder.slice(0, closeMatch.index).replace(/^<(?:think|thought)>/i, "").trim()
      const after = remainder.slice(closeMatch.index + closeMatch[0].length)
      if (before.length > 0) thoughtParts.push(before)
      remainder = after
      matchedPaired = true
    }
  }
  if (!matchedPaired) {
    return { hasThinkBlock: false, reasoning: "", answer: raw }
  }
  return {
    hasThinkBlock: true,
    reasoning: thoughtParts.join("\n"),
    answer: remainder.replace(/^\s+/, "")
  }
}

const appendReasoningContent = (container: Record<string, unknown>, addition: string): void => {
  if (addition.length === 0) return
  const existing =
    typeof container["reasoning_content"] === "string" ? container["reasoning_content"] : ""
  container["reasoning_content"] =
    existing.length > 0 && !existing.endsWith("\n") && !addition.startsWith("\n")
      ? `${existing}\n${addition}`
      : existing + addition
}

const rewriteThoughtContainer = (
  container: Record<string, unknown>,
  modelId: string,
  thinkingLevel: string,
  encodeEnvelope: boolean,
  isMessage: boolean
): boolean => {
  let mutated = stampToolCallsLineage(
    container["tool_calls"],
    modelId,
    thinkingLevel,
    encodeEnvelope
  )

  const extra = container["extra_content"]
  const google = isRecord(extra) && isRecord(extra["google"]) ? extra["google"] : null
  const isThoughtChunk = google !== null && google["thought"] === true
  const rawSig =
    google !== null && typeof google["thought_signature"] === "string"
      ? google["thought_signature"]
      : ""
  const hasToolCalls = Array.isArray(container["tool_calls"]) && container["tool_calls"].length > 0

  if (typeof container["content"] === "string") {
    const split = splitInlineThinkBlocks(container["content"])
    if (split.hasThinkBlock) {
      appendReasoningContent(container, split.reasoning)
      if (isMessage) {
        container["content"] = split.answer.length > 0 ? split.answer : hasToolCalls ? null : ""
      } else if (split.answer.length > 0) {
        container["content"] = split.answer
      } else {
        delete container["content"]
      }
      mutated = true
    } else if (isThoughtChunk) {
      if (container["content"].length > 0) {
        const existingReasoning =
          typeof container["reasoning_content"] === "string" ? container["reasoning_content"] : ""
        container["reasoning_content"] = existingReasoning + container["content"]
      }
      if (isMessage) {
        container["content"] = hasToolCalls ? null : ""
      } else {
        delete container["content"]
      }
      mutated = true
    }
  } else if (
    isMessage &&
    (container["content"] === undefined || container["content"] === null) &&
    typeof container["reasoning_content"] === "string"
  ) {
    const split = splitInlineThinkBlocks(container["reasoning_content"])
    if (split.hasThinkBlock && split.answer.length > 0) {
      container["reasoning_content"] = split.reasoning
      container["content"] = split.answer
      mutated = true
    } else if (container["content"] === undefined) {
      container["content"] = hasToolCalls ? null : ""
      mutated = true
    }
  }

  if (google === null || (!isThoughtChunk && rawSig.length === 0)) {
    return mutated
  }

  const nextGoogle: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(google)) {
    if (key === "thought") {
      mutated = true
      continue
    }
    nextGoogle[key] = value
  }

  if (rawSig.length > 0) {
    const dec = decodeLineageThoughtSignature(rawSig)
    const effModel =
      modelId ||
      dec.modelId ||
      normalizeThoughtSignatureModelId(google["thoughtSignatureModelId"])
    const effLevel =
      thinkingLevel ||
      dec.thinkingLevel ||
      (typeof google["thoughtSignatureLevel"] === "string"
        ? google["thoughtSignatureLevel"].trim().toUpperCase()
        : "")

    if (nextGoogle["thought_signature"] !== dec.rawSignature) {
      nextGoogle["thought_signature"] = dec.rawSignature
      mutated = true
    }
    if (effModel && nextGoogle["thoughtSignatureModelId"] !== effModel) {
      nextGoogle["thoughtSignatureModelId"] = effModel
      mutated = true
    }
    if (effLevel && nextGoogle["thoughtSignatureLevel"] !== effLevel) {
      nextGoogle["thoughtSignatureLevel"] = effLevel
      mutated = true
    }

    if (!hasToolCalls) {
      const existingDetails = Array.isArray(container["reasoning_details"])
        ? [...(container["reasoning_details"] as Array<unknown>)]
        : []
      const alreadyRecorded = existingDetails.some(
        (d) =>
          isRecord(d) &&
          d["format"] === VERTEX_THOUGHT_SIG_FORMAT &&
          d["data"] === dec.rawSignature
      )
      if (!alreadyRecorded) {
        existingDetails.push({
          type: "reasoning.encrypted",
          format: VERTEX_THOUGHT_SIG_FORMAT,
          data: dec.rawSignature,
          ...(effModel ? { thoughtSignatureModelId: effModel } : {}),
          ...(effLevel ? { thoughtSignatureLevel: effLevel } : {})
        })
        container["reasoning_details"] = existingDetails
        mutated = true
      }
    }
  }

  const nextExtra: Record<string, unknown> = {}
  if (isRecord(extra)) {
    for (const [key, value] of Object.entries(extra)) {
      if (key === "google") continue
      nextExtra[key] = value
    }
  }
  if (Object.keys(nextGoogle).length > 0) {
    nextExtra["google"] = nextGoogle
  }
  if (Object.keys(nextExtra).length > 0) {
    container["extra_content"] = nextExtra
  } else {
    delete container["extra_content"]
  }
  return mutated
}

const payloadNeedsThoughtRewrite = (payload: string): boolean =>
  payload.includes('"thought"') ||
  payload.includes('"thought_signature"') ||
  payload.includes("<think>") ||
  payload.includes("</think>") ||
  payload.includes("<thought>") ||
  payload.includes("</thought>") ||
  payload.includes('"reasoning_content"')

/**
 * Rewrites a JSON chat-completion chunk or non-streaming response body from Vertex AI
 * so `extra_content.google.thought === true` content (and inline `<think>...</think>` blocks)
 * become `reasoning_content` while preserving the final assistant reply in `content`, and
 * `extra_content.google.thought_signature` is lineage-tagged on both tool-call and text turns.
 */
export const rewriteVertexThoughtJsonPayload = (
  payload: string,
  options?: VertexThoughtRewriteOptions
): string => {
  if (!payloadNeedsThoughtRewrite(payload)) {
    return payload
  }
  const parsedOpt = decodeVertexJsonUnknownOption(payload)
  if (Option.isNone(parsedOpt)) {
    return payload
  }
  const parsed: unknown = parsedOpt.value
  if (!isRecord(parsed) || !Array.isArray(parsed["choices"])) return payload

  const modelId = normalizeThoughtSignatureModelId(
    options?.modelId ?? (typeof parsed["model"] === "string" ? parsed["model"] : "")
  )
  const thinkingLevel = (options?.thinkingLevel ?? "").trim().toUpperCase()
  const encodeEnvelope = options?.encodeClientLineageEnvelope === true

  let mutated = false
  for (const choice of parsed["choices"]) {
    if (!isRecord(choice)) continue
    if (
      isRecord(choice["delta"]) &&
      rewriteThoughtContainer(choice["delta"], modelId, thinkingLevel, encodeEnvelope, false)
    ) {
      mutated = true
    }
    if (
      isRecord(choice["message"]) &&
      rewriteThoughtContainer(choice["message"], modelId, thinkingLevel, encodeEnvelope, true)
    ) {
      mutated = true
    }
  }
  return mutated ? JSON.stringify(parsed) : payload
}

/**
 * Rewrites a single SSE line (without trailing `\n`, preserving optional trailing `\r`).
 */
export const rewriteVertexThoughtSseLine = (
  rawLine: string,
  options?: VertexThoughtRewriteOptions
): string => {
  if (!payloadNeedsThoughtRewrite(rawLine)) {
    return rawLine
  }
  const hasCr = rawLine.endsWith("\r")
  const line = hasCr ? rawLine.slice(0, -1) : rawLine
  const trimmedStart = line.trimStart()
  if (!trimmedStart.startsWith("data:")) return rawLine
  const payload = trimmedStart.slice(5).trim()
  if (!payload || payload === "[DONE]") return rawLine
  const rewritten = rewriteVertexThoughtJsonPayload(payload, options)
  if (rewritten === payload) return rawLine
  return `data: ${rewritten}${hasCr ? "\r" : ""}`
}

/**
 * Streaming SSE transform that rewrites Vertex AI thought chunks to `delta.reasoning_content`
 * and preserves lineage-tagged `thought_signature`s immediately as each line arrives.
 */
export const createVertexThoughtSseTransformStream = (
  options?: VertexThoughtRewriteOptions
): TransformStream<Uint8Array, Uint8Array> => {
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
        out += `${rewriteVertexThoughtSseLine(line, options)}\n`
      }
      controller.enqueue(encoder.encode(out))
    },
    flush(controller) {
      const tail = carry + decoder.decode()
      carry = ""
      if (tail.length > 0) {
        controller.enqueue(encoder.encode(rewriteVertexThoughtSseLine(tail, options)))
      }
    }
  })
}
