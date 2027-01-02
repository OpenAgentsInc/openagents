import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { normalizeThoughtSignatureModelId } from "@openagentsinc/shared/vertex-thoughts.ts"
import { isStrictLoopbackUrl } from "../../protocol/loopback.ts"
import { type PsionicCoaxSymbolsPayload } from "../../providers/qwen4WorkspaceContext.ts"
import type { ToolWireDefinition as BaseToolWireDefinition } from "../../tools/workspaceTools.ts"
import {
  ResponsesToolKind,
  extractUsageWithCacheTelemetry,
  parseResponsesSsePayload,
  shouldEmitToolStrictFlag,
  type ProbedEndpointCapabilities,
  type SerializeWireToolsOptions,
  type StructuralTagSpec
} from "../responses/index.ts"
import {
  isZeratulStrategyModelId,
  type TurnExecutionStrategy
} from "../contracts.ts"
import {
  ChatEndpoint,
  ChatHarnessMetrics,
  ChatMessage,
  ChatUsage,
  ChatWireProtocol,
  DEFAULT_SYSTEM_PROMPT,
  ExecutionMode,
  OpenAiSsePayload,
  PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  decodeUnknownJsonString,
  getCachedEndpointServerInfo,
  isSupportedLocalMuseGlimmerModel,
  nonEmptyString,
  normalizeBaseUrl,
  resolveKnownCloudModel,
  stripLegacyStreamInterruptedUserAdvice,
  type ParsedSseChunk,
  type ParsedToolCallDelta
} from "./chatProviderTypesAndProbes.ts"
import {
  isStrictOrStructuralTagHttp400,
  parseLocalStrictToolsEnvOverride
} from "./localPsionicWireHelpers.ts"
import {
  LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER,
  type ProviderRuntimeAdapter
} from "./providerRuntimeService.ts"

export { isStrictOrStructuralTagHttp400 }

export interface ProviderToolWireDefinition extends BaseToolWireDefinition {
  readonly kind?: "function" | "custom" | undefined
  readonly format?: Readonly<Record<string, unknown>> | undefined
  readonly strict?: boolean | undefined
}

export function parseSseDataPayload(
  protocol: ChatWireProtocol,
  rawData: string,
  sseEventType?: string,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): ParsedSseChunk | undefined {
  const trimmed = rawData.trim()
  if (trimmed.length === 0) return undefined
  if (trimmed === "[DONE]") return { done: true }
  const decodedRawJson = decodeUnknownJsonString(trimmed)
  if (Option.isNone(decodedRawJson)) return undefined
  const rawJson = decodedRawJson.value
  if (protocol === "openai-responses") {
    return parseResponsesSsePayload(rawJson, sseEventType)
  }
  if (typeof rawJson === "object" && rawJson !== null && !Array.isArray(rawJson)) {
    const rec = rawJson as Record<string, unknown>
    const errObj =
      typeof rec.error === "object" && rec.error !== null && !Array.isArray(rec.error)
        ? (rec.error as Record<string, unknown>)
        : undefined
    if (rec.type === "error" || errObj !== undefined) {
      const errType =
        typeof errObj?.type === "string"
          ? errObj.type
          : typeof rec.error_type === "string"
            ? rec.error_type
            : undefined
      const rawCode = errObj?.code ?? errObj?.status ?? rec.status ?? rec.code
      const numericStatus =
        typeof rawCode === "number" && Number.isFinite(rawCode)
          ? Math.floor(rawCode)
          : typeof rawCode === "string" && /^\d{3}$/.test(rawCode)
            ? Number.parseInt(rawCode, 10)
            : errType === "overloaded_error"
              ? 529
              : undefined
      const errCode =
        typeof rawCode === "string" && rawCode.trim().length > 0 && !/^\d{3}$/.test(rawCode.trim())
          ? rawCode.trim()
          : undefined
      const rawErrMessage =
        (typeof errObj?.message === "string" && errObj.message.trim()) ||
        (typeof rec.message === "string" && rec.message.trim()) ||
        errType ||
        "Stream error"
      const errMessage = stripLegacyStreamInterruptedUserAdvice(rawErrMessage) || rawErrMessage
      const overloaded =
        numericStatus === 529 ||
        numericStatus === 503 ||
        numericStatus === 429 ||
        errType === "overloaded_error" ||
        /overload|529|temporarily unavailable|server busy|capacity/i.test(errMessage)
      return {
        streamError: {
          ...(errType !== undefined ? { type: errType } : {}),
          ...(errCode !== undefined ? { code: errCode } : {}),
          message: errMessage,
          ...(numericStatus !== undefined ? { status: numericStatus } : {}),
          overloaded
        }
      }
    }
  }
  if (protocol === "anthropic") {
    return runtimeAdapter.cloud.parseAnthropicSsePayload(rawJson)
  }
  const decoded = Schema.decodeUnknownOption(OpenAiSsePayload)(rawJson)
  if (Option.isNone(decoded)) return undefined
  const payload = decoded.value
  const choice0 = payload.choices?.[0]
  const finishReason = nonEmptyString(choice0?.finish_reason)
  const stopDetail = nonEmptyString(choice0?.stop_detail ?? payload.stop_detail)
  const delta = choice0?.delta
  const deltaGoogle = delta?.extra_content?.google ?? undefined
  const isGoogleThoughtDelta = deltaGoogle?.thought === true
  const rawContentText = typeof delta?.content === "string" ? delta.content : undefined
  const text = isGoogleThoughtDelta ? undefined : rawContentText
  const reasoning =
    typeof delta?.reasoning_content === "string"
      ? delta.reasoning_content
      : typeof delta?.reasoning === "string"
        ? delta.reasoning
        : isGoogleThoughtDelta
          ? rawContentText
          : undefined
  const deltaThoughtSignature = nonEmptyString(
    deltaGoogle?.thought_signature ??
      deltaGoogle?.thoughtSignature ??
      delta?.thought_signature ??
      delta?.thoughtSignature
  )
  const deltaThoughtSignatureModelId = nonEmptyString(
    deltaGoogle?.thoughtSignatureModelId ?? deltaGoogle?.thought_signature_model_id
  )
  const rawToolCalls = delta?.tool_calls
  const toolCallDeltas: ReadonlyArray<ParsedToolCallDelta> | undefined =
    rawToolCalls && rawToolCalls.length > 0
      ? rawToolCalls.map((tc, idx) => {
          const tcGoogle = tc.extra_content?.google ?? undefined
          const tcSignature =
            nonEmptyString(
              tcGoogle?.thought_signature ??
                tcGoogle?.thoughtSignature ??
                tc.thought_signature ??
                tc.thoughtSignature
            ) ?? (idx === 0 ? deltaThoughtSignature : undefined)
          const tcSignatureModelId =
            nonEmptyString(
              tcGoogle?.thoughtSignatureModelId ?? tcGoogle?.thought_signature_model_id
            ) ?? deltaThoughtSignatureModelId
          return {
            index: tc.index ?? idx,
            id: nonEmptyString(tc.id),
            name: nonEmptyString(tc.function?.name),
            argumentsDelta:
              typeof tc.function?.arguments === "string" ? tc.function.arguments : undefined,
            thoughtSignature: tcSignature,
            thoughtSignatureModelId: tcSignatureModelId
          }
        })
      : undefined
  const usage: ChatUsage | undefined = extractUsageWithCacheTelemetry(
    payload.usage,
    payload.meta_info
  )
  const serverTokPerSec =
    payload.psionic_metrics?.decodeTokPerSec ?? payload.timings?.predicted_per_second
  const serverTtftMs = payload.psionic_metrics?.ttftMs
  const serverAvgAccept = payload.psionic_metrics?.avgAccept
  const rawHarness = payload.psionic_harness
  const harness: ChatHarnessMetrics | undefined =
    rawHarness && typeof rawHarness.profile === "string" && rawHarness.profile.length > 0
      ? {
          profile: rawHarness.profile,
          loopsCaught: rawHarness.loops_caught ?? 0,
          rewinds: rawHarness.rewinds ?? 0,
          indentMasks: rawHarness.indent_masks ?? 0,
          closeNudges: rawHarness.close_nudges ?? 0,
          ...(rawHarness.steps !== undefined ? { steps: rawHarness.steps } : {}),
          ...(rawHarness.min_p_active !== undefined ? { minPActive: rawHarness.min_p_active } : {}),
          ...(rawHarness.close_peak_prob !== undefined
            ? { closePeakProb: rawHarness.close_peak_prob }
            : {}),
          ...(rawHarness.margin_ema !== undefined ? { marginEma: rawHarness.margin_ema } : {}),
          ...(rawHarness.gdn_min_rank !== undefined ? { gdnMinRank: rawHarness.gdn_min_rank } : {}),
          ...(rawHarness.gdn_osc_max !== undefined ? { gdnOscMax: rawHarness.gdn_osc_max } : {})
        }
      : undefined
  if (
    text === undefined &&
    reasoning === undefined &&
    deltaThoughtSignature === undefined &&
    toolCallDeltas === undefined &&
    usage === undefined &&
    finishReason === undefined &&
    stopDetail === undefined &&
    serverTokPerSec === undefined &&
    harness === undefined
  ) {
    return undefined
  }
  return {
    delta: text,
    reasoningDelta: reasoning,
    thoughtSignature: deltaThoughtSignature,
    thoughtSignatureModelId: deltaThoughtSignatureModelId,
    toolCallDeltas,
    usage,
    finishReason,
    ...(stopDetail !== undefined ? { stopDetail } : {}),
    serverTokPerSec,
    serverTtftMs,
    serverAvgAccept,
    harness
  } satisfies ParsedSseChunk
}

const THINK_OPEN_TAG_RE = /<{1,2}(?:think|thinking|thought|antml:thinking)>/i
const THINK_CLOSE_TAG_RE = /<\/(?:think|thinking|thought|antml:thinking)>/i
export const THINK_ANY_TAG_RE = /<{1,2}\/?(?:think|thinking|thought|antml:thinking)>/i
const THINK_TAG_PREFIX_CANDIDATES: ReadonlyArray<string> = [
  "<think>",
  "<<think>",
  "</think>",
  "<thinking>",
  "<<thinking>",
  "</thinking>",
  "<thought>",
  "</thought>",
  "<antml:thinking>",
  "</antml:thinking>"
]

function trailingThinkTagPrefixLength(text: string): number {
  const lower = text.toLowerCase()
  let best = 0
  for (const tag of THINK_TAG_PREFIX_CANDIDATES) {
    const maxCheck = Math.min(lower.length, tag.length - 1)
    for (let len = maxCheck; len > best; len -= 1) {
      if (lower.endsWith(tag.slice(0, len))) {
        best = len
        break
      }
    }
  }
  return best
}

const STRAY_REASONING_PREFIX_RE =
  /^\s*(?:t?urn:\s*)?<{1,2}(?:think|thinking|thought|antml:thinking)>\s*/i
const STRAY_REASONING_TAG_RE = /<{1,2}\/?(?:think|thinking|thought|antml:thinking)>/gi

export function sanitizeStreamedReasoningChunk(chunk: string, isFirstChunk: boolean): string {
  let out = chunk
  if (isFirstChunk && STRAY_REASONING_PREFIX_RE.test(out)) {
    out = out.replace(STRAY_REASONING_PREFIX_RE, "")
  }
  if (out.includes("<")) {
    out = out.replace(STRAY_REASONING_TAG_RE, "")
  }
  return out
}

const LOOP_BOX_OR_RULE_CHARS = new Set([
  "\u2500",
  "\u2501",
  "\u2550",
  "-",
  "_",
  "=",
  "\u2502",
  "\u2503",
  "\u2551",
  "|",
  "\u250C",
  "\u2510",
  "\u2514",
  "\u2518",
  "\u2554",
  "\u2557",
  "\u255A",
  "\u255D",
  "\u251C",
  "\u2524",
  "\u252C",
  "\u2534",
  "\u253C",
  "+",
  "*"
])

function isBoxOrRuleUnit(unit: string): boolean {
  let nonWs = 0
  let boxChars = 0
  for (let i = 0; i < unit.length; i += 1) {
    const ch = unit[i]!
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") continue
    nonWs += 1
    if (LOOP_BOX_OR_RULE_CHARS.has(ch)) boxChars += 1
  }
  return nonWs === 0 || boxChars / nonWs >= 0.8
}

function isSingleRepeatedSymbolOrHexDigitUnit(unit: string): boolean {
  let seenChar: string | undefined
  for (let i = 0; i < unit.length; i += 1) {
    const ch = unit[i]!
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") continue
    const lower = ch.toLowerCase()
    const isHexOrDot =
      (lower >= "0" && lower <= "9") || (lower >= "a" && lower <= "f") || lower === "."
    if (!isHexOrDot) return false
    if (seenChar === undefined) seenChar = lower
    else if (seenChar !== lower) return false
  }
  return seenChar !== undefined
}

export interface TrailingPeriodicRepeatMatch {
  readonly startIndex: number
  readonly period: number
  readonly reps: number
}

export function findTrailingPeriodicRepeat(
  rawText: string
): TrailingPeriodicRepeatMatch | undefined {
  const trimmedEnd = rawText.replace(/[\r\n]+$/, "")
  if (trimmedEnd.length < 36) return undefined
  const windowOffset = Math.max(0, trimmedEnd.length - 2_400)
  const tail = trimmedEnd.slice(windowOffset)
  const n = tail.length
  const maxP = Math.min(360, Math.floor(n / 3))
  for (let p = 1; p <= maxP; p += 1) {
    if (tail[n - 1] !== tail[n - 1 - p] || tail[n - 1] !== tail[n - 1 - 2 * p]) {
      continue
    }
    let i = n - 1
    while (i >= p && tail[i] === tail[i - p]) {
      i -= 1
    }
    const start = i + 1 - p
    const spanLen = n - start
    const reps = Math.floor(spanLen / p)
    if (reps < 3) continue
    const unit = tail.slice(n - p)
    if (isBoxOrRuleUnit(unit)) continue
    if (isSingleRepeatedSymbolOrHexDigitUnit(unit)) {
      if (spanLen < 120) continue
      return { startIndex: windowOffset + start, period: p, reps }
    }
    const meetsThreshold =
      p <= 3
        ? reps >= 12 && spanLen >= 36
        : p <= 15
          ? reps >= 7 && spanLen >= 48
          : p < 50
            ? reps >= 4 && spanLen >= 80
            : reps >= 3 && spanLen >= 150
    if (meetsThreshold) {
      return { startIndex: windowOffset + start, period: p, reps }
    }
  }
  return undefined
}

export function stripTrailingRepetitionLoop(text: string): string {
  let cur = text
  for (let pass = 0; pass < 3; pass += 1) {
    const hit = findTrailingPeriodicRepeat(cur)
    if (!hit) break
    cur = cur.slice(0, hit.startIndex).replace(/[ \t\r\n]+$/, "")
  }
  return cur
}

export function detectReasoningRepetitionLoop(reasoning: string): boolean {
  if (findTrailingPeriodicRepeat(reasoning) !== undefined) {
    return true
  }
  if (reasoning.length < 360) return false
  const tailWindow = reasoning.slice(-1_800).replace(/[ \t]+/g, " ")
  if (/([\s\S]{50,360}?)\1\1/.test(tailWindow)) {
    return true
  }
  const counts = new Map<string, number>()
  const parts = reasoning.split(/\n+|(?<=[.!?])\s+/)
  for (const rawPart of parts) {
    const norm = rawPart.replace(/\s+/g, " ").trim().toLowerCase()
    if (norm.length < 45) continue
    const key = norm.slice(0, 140)
    const next = (counts.get(key) ?? 0) + 1
    if (next >= 4) return true
    counts.set(key, next)
  }
  return false
}

export function detectOutputRepetitionLoop(text: string): boolean {
  if (findTrailingPeriodicRepeat(text) !== undefined) {
    return true
  }
  if (text.length < 400) return false
  const lines = text
    .slice(-3_200)
    .split("\n")
    .map((l) => l.trim())
    .filter(
      (l) => l.length > 0 && !l.startsWith("```") && !l.startsWith("~~~") && !isBoxOrRuleUnit(l)
    )
  const n = lines.length
  const maxLinePeriod = Math.min(16, Math.floor(n / 6))
  for (let p = 1; p <= maxLinePeriod; p += 1) {
    let i = n - 1
    while (i >= p && lines[i] === lines[i - p]) {
      i -= 1
    }
    const matchedLines = n - (i + 1 - p)
    const reps = Math.floor(matchedLines / p)
    if (reps >= 6) {
      let blockChars = 0
      for (let k = n - p; k < n; k += 1) blockChars += lines[k]!.length
      if (blockChars * reps >= 240) return true
    }
  }
  return false
}

export interface ThinkSplitPart {
  readonly kind: "delta" | "reasoning"
  readonly text: string
}

export interface ThinkTagSplitter {
  readonly push: (chunk: string) => ReadonlyArray<ThinkSplitPart>
  readonly flush: () => ReadonlyArray<ThinkSplitPart>
}

export function createThinkTagSplitter(): ThinkTagSplitter {
  let inThink = false
  let pending = ""
  return {
    push(chunk: string): ReadonlyArray<ThinkSplitPart> {
      const out: Array<ThinkSplitPart> = []
      pending += chunk
      while (pending.length > 0) {
        if (!inThink) {
          const openMatch = THINK_OPEN_TAG_RE.exec(pending)
          const closeMatch = THINK_CLOSE_TAG_RE.exec(pending)
          const openIdx = openMatch?.index ?? -1
          const closeIdx = closeMatch?.index ?? -1
          if (closeIdx !== -1 && (openIdx === -1 || closeIdx < openIdx)) {
            if (closeIdx > 0) {
              out.push({ kind: "delta", text: pending.slice(0, closeIdx) })
            }
            pending = pending.slice(closeIdx + closeMatch![0].length)
            continue
          }
          if (openIdx !== -1 && openMatch) {
            if (openIdx > 0) {
              out.push({ kind: "delta", text: pending.slice(0, openIdx) })
            }
            pending = pending.slice(openIdx + openMatch[0].length)
            inThink = true
            continue
          }
          const keep = trailingThinkTagPrefixLength(pending)
          const safeLen = pending.length - keep
          if (safeLen > 0) {
            out.push({ kind: "delta", text: pending.slice(0, safeLen) })
            pending = pending.slice(safeLen)
          }
          break
        }
        const closeMatch = THINK_CLOSE_TAG_RE.exec(pending)
        const dupOpenMatch = THINK_OPEN_TAG_RE.exec(pending)
        const closeIdx = closeMatch?.index ?? -1
        const dupOpenIdx = dupOpenMatch?.index ?? -1
        if (dupOpenIdx !== -1 && (closeIdx === -1 || dupOpenIdx < closeIdx)) {
          if (dupOpenIdx > 0) {
            out.push({ kind: "reasoning", text: pending.slice(0, dupOpenIdx) })
          }
          pending = pending.slice(dupOpenIdx + dupOpenMatch![0].length)
          continue
        }
        if (closeIdx !== -1 && closeMatch) {
          if (closeIdx > 0) {
            out.push({ kind: "reasoning", text: pending.slice(0, closeIdx) })
          }
          pending = pending.slice(closeIdx + closeMatch[0].length)
          inThink = false
          continue
        }
        const keep = trailingThinkTagPrefixLength(pending)
        const safeLen = pending.length - keep
        if (safeLen > 0) {
          out.push({ kind: "reasoning", text: pending.slice(0, safeLen) })
          pending = pending.slice(safeLen)
        }
        break
      }
      return out
    },
    flush(): ReadonlyArray<ThinkSplitPart> {
      if (pending.length === 0) return []
      const text = pending
      pending = ""
      return [{ kind: inThink ? "reasoning" : "delta", text }]
    }
  }
}

export interface OpenAiAssistantToolCallMessage {
  readonly role: "assistant"
  readonly content: string | null
  reasoning_content?: string
  extra_content?: {
    readonly google: {
      readonly thought_signature: string
    }
  }
  readonly tool_calls: ReadonlyArray<object>
}

export interface OpenAiWireToolCall {
  readonly id: string
  readonly type: "function"
  readonly function: {
    readonly name: string
    readonly arguments: string
  }
  extra_content?: {
    readonly google: {
      readonly thought_signature: string
    }
  }
}

export function shouldReplayThoughtSignature(
  signature: string | undefined,
  signatureModelId: string | undefined,
  isGeminiTarget: boolean,
  targetModelId: string
): signature is string {
  if (!isGeminiTarget || !signature) return false
  if (!signatureModelId) return true
  const normalizedSigModel = normalizeThoughtSignatureModelId(signatureModelId)
  return !normalizedSigModel || !targetModelId || normalizedSigModel === targetModelId
}

export function splitSystemPromptAtDynamicBoundary(systemPrompt: string): {
  readonly staticPart: string
  readonly dynamicPart: string
} {
  const idx = systemPrompt.indexOf(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
  if (idx === -1) return { staticPart: systemPrompt.trim(), dynamicPart: "" }
  const staticPart = systemPrompt.slice(0, idx).trim()
  const dynamicPart = systemPrompt
    .slice(idx + PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY.length)
    .split(PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .join("\n\n")
  return { staticPart, dynamicPart }
}

export function stripSystemPromptDynamicBoundary(systemPrompt: string): string {
  const { staticPart, dynamicPart } = splitSystemPromptAtDynamicBoundary(systemPrompt)
  return !staticPart ? dynamicPart : !dynamicPart ? staticPart : `${staticPart}\n\n${dynamicPart}`
}

export const DEFAULT_ACTIVE_IMAGE_WINDOW_MESSAGES = 8
export const DEFAULT_MAX_ACTIVE_IMAGES = 4

export function isLocalVisionCapableEndpoint(
  endpoint: Pick<ChatEndpoint, "model"> & {
    readonly provider?: string | undefined
    readonly baseUrl?: string | undefined
    readonly supportsVision?: boolean | undefined
  }
): boolean {
  if (endpoint.supportsVision === true) return true
  if (endpoint.supportsVision === false) return false
  const providerLow = (endpoint.provider ?? "").trim().toLowerCase()
  if (providerLow === "psionic-glimmer") return true
  if (isSupportedLocalMuseGlimmerModel(endpoint.model)) return true
  if (endpoint.baseUrl) {
    const probed = getCachedEndpointServerInfo(endpoint.baseUrl)
    if (probed?.capabilities?.vision === true) return true
  }
  return false
}

export function isVisionCapableEndpoint(
  ep: {
    readonly model: string
    readonly baseUrl?: string | undefined
    readonly provider?: string | undefined
    readonly protocol?: string | undefined
    readonly supportsVision?: boolean | undefined
  },
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): boolean {
  return isLocalVisionCapableEndpoint(ep) || runtimeAdapter.cloud.isVisionCapableEndpoint(ep)
}

export type AnthropicSystemBlockLike = {
  readonly type: "text"
  readonly text: string
  readonly cache_control?: { readonly type: "ephemeral" } | undefined
}

export const ReasoningEffortProfile = Schema.Literals([
  "off",
  "low",
  "medium",
  "high",
  "xhigh",
  "auto"
])
export type ReasoningEffortProfile = typeof ReasoningEffortProfile.Type

export interface RuntimeIdentityContext {
  readonly model: string
  readonly provider: string
  readonly label?: string | undefined
  readonly mode?: ExecutionMode | undefined
  readonly baseUrl?: string | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly subagentModel?: string | undefined
  readonly subagentEffort?: ReasoningEffortProfile | undefined
  readonly availableCloudSubagentModels?: ReadonlyArray<string> | undefined
}

export function buildDefaultSystemPrompt(
  cwd: string = process.cwd(),
  identity?: RuntimeIdentityContext,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): string {
  const lines = [
    DEFAULT_SYSTEM_PROMPT,
    `Application: ${runtimeAdapter.appName} ${runtimeAdapter.appVersion}`,
    `Workspace root: ${cwd}`
  ]
  if (identity) {
    const labelSuffix =
      identity.label && identity.label !== identity.model ? ` — ${identity.label}` : ""
    lines.push(`Active model: ${identity.model}${labelSuffix}`)
    lines.push(
      `Provider: ${identity.provider}${identity.mode ? ` (mode: ${identity.mode})` : ""}${identity.baseUrl ? ` · ${identity.baseUrl}` : ""}`
    )
    if (identity.reasoningEffort !== undefined) {
      lines.push(`Reasoning effort: ${identity.reasoningEffort}`)
    }
    if (identity.subagentModel) {
      lines.push(`Default subagent model: ${identity.subagentModel}`)
    }
    if (identity.subagentEffort) {
      lines.push(`Default subagent reasoning effort: ${identity.subagentEffort}`)
    }
    if (identity.availableCloudSubagentModels && identity.availableCloudSubagentModels.length > 0) {
      lines.push(
        `Available OpenAgents Cloud models for main & subagents: ${identity.availableCloudSubagentModels.join(", ")}`
      )
    }
  }
  return lines.join("\n")
}

export function resolveLocalQwen4MaxReasoningChars(
  effort: ReasoningEffortProfile | undefined
): number {
  if (effort === "high" || effort === "xhigh") return 24_000
  if (effort === "medium" || effort === "auto" || effort === undefined) return 14_000
  return 8_000
}

export const DEFAULT_REASONING_EFFORT: ReasoningEffortProfile = "auto"

type OpenAgentsStoredAuthLike =
  | {
      readonly accessToken?: string | undefined
      readonly origin?: string | undefined
      readonly email?: string | undefined
      readonly isAdmin?: boolean | undefined
    }
  | undefined

export function buildOpenAgentsCloudEndpoint(
  cloudAuth: OpenAgentsStoredAuthLike,
  modelId: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): ChatEndpoint {
  return runtimeAdapter.cloud.buildOpenAgentsCloudEndpoint(cloudAuth, modelId, env)
}

export interface ProviderInstalledLocalPsionicModel {
  readonly id: string
  readonly label: string
  readonly binaryPath: string
  readonly kernelsPath: string | undefined
  readonly modelPath: string
  readonly mtpPath: string | undefined
  readonly dflashDir?: string | undefined
  readonly mmprojPath: string | undefined
  readonly loraPath: string | undefined
  readonly loraInstalled: boolean
  readonly loraDownloadUrl?: string | undefined
  readonly loraSha256?: string | undefined
  readonly port: number
  readonly kind: "pq4a" | "nemochonk" | "glimmer"
}

export interface AvailableModelOption {
  readonly id: string
  readonly label: string
  readonly provider: string
  readonly protocol: ChatWireProtocol
  readonly baseUrl: string
  readonly executionStrategy?: TurnExecutionStrategy | undefined
  readonly apiKey?: string | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
  readonly sessionHeader?: string | undefined
  readonly contextLimit?: number | undefined
  readonly maxSlots?: number | undefined
  readonly capabilities?: ProbedEndpointCapabilities | undefined
  readonly status: "live" | "cloud" | "local-installed" | "not-installed" | "login-required"
  readonly aliases?: ReadonlyArray<string> | undefined
  readonly localPsionic?: ProviderInstalledLocalPsionicModel | undefined
  readonly userConfigured?: boolean | undefined
}

export function matchCatalogModel(
  catalog: ReadonlyArray<AvailableModelOption>,
  query: string
): AvailableModelOption | undefined {
  const trimmed = query.trim()
  if (trimmed.length === 0) return undefined
  if (/^\d+$/.test(trimmed)) {
    const idx = Number.parseInt(trimmed, 10) - 1
    return idx >= 0 && idx < catalog.length ? catalog[idx] : undefined
  }
  const lower = trimmed.toLowerCase()
  const exact = catalog.find(
    (m) =>
      m.id.toLowerCase() === lower || (m.aliases?.some((a) => a.toLowerCase() === lower) ?? false)
  )
  if (exact) return exact
  if (resolveKnownCloudModel(lower) !== undefined) {
    return undefined
  }
  return catalog.find(
    (m) =>
      m.id.toLowerCase().includes(lower) ||
      m.label.toLowerCase().includes(lower) ||
      (m.aliases?.some((a) => a.toLowerCase().includes(lower)) ?? false)
  )
}

export function optionToEndpoint(
  option: AvailableModelOption,
  overrideBaseUrl?: string
): ChatEndpoint {
  const baseUrl = overrideBaseUrl ?? option.baseUrl
  const resolvedStrategy =
    option.executionStrategy ??
    (isZeratulStrategyModelId(option.id) ? "zeratul-crafted" : undefined)
  const supportsVision =
    option.capabilities?.vision === true || Boolean(option.localPsionic?.mmprojPath)
  return {
    provider: option.provider,
    protocol: option.protocol,
    baseUrl,
    model: option.id,
    ...(resolvedStrategy !== undefined ? { executionStrategy: resolvedStrategy } : {}),
    ...(option.apiKey ? { apiKey: option.apiKey } : {}),
    ...(option.headers ? { headers: option.headers } : {}),
    ...(option.sessionHeader ? { sessionHeader: option.sessionHeader } : {}),
    ...(option.contextLimit !== undefined ? { contextLimit: option.contextLimit } : {}),
    ...(option.maxSlots !== undefined ? { maxSlots: option.maxSlots } : {}),
    ...(supportsVision ? { supportsVision: true } : {})
  }
}

export interface SerializeMultimodalOptions {
  readonly maxActiveImageMessages?: number | undefined
  readonly maxActiveImages?: number | undefined
}

export interface OpenAiWireTool {
  readonly type: "function"
  readonly function: {
    readonly name: string
    readonly description: string
    readonly parameters: ProviderToolWireDefinition["parameters"]
    readonly strict?: boolean | undefined
  }
}

function isPlainWireObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Ensures replayed OpenAI `tool_calls[].function.arguments` is always a valid JSON object string.
 * Preserves already-valid JSON object strings verbatim for 100% KV prefix-cache stability,
 * unwraps single-level double-encoded JSON object strings, and normalizes malformed/truncated/
 * non-object JSON payloads to `"{}"` so strict encoders (`chat-encode.coax`) never reject with
 * HTTP 400 `chat encode failed: unsupported tool specification` (#14995).
 */
export function legalizeOpenAiToolCallArgumentsJson(rawArguments: unknown): string {
  if (typeof rawArguments === "string") {
    const trimmed = rawArguments.trim()
    if (trimmed.length === 0) return "{}"
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (isPlainWireObject(parsed)) return rawArguments
      if (typeof parsed === "string") {
        const innerTrimmed = parsed.trim()
        if (innerTrimmed.length > 0) {
          const innerParsed: unknown = JSON.parse(innerTrimmed)
          if (isPlainWireObject(innerParsed)) return innerTrimmed
        }
      }
    } catch {
      return "{}"
    }
    return "{}"
  }
  if (isPlainWireObject(rawArguments)) {
    try {
      return JSON.stringify(rawArguments)
    } catch {
      return "{}"
    }
  }
  return "{}"
}

/**
 * Normalizes a tool's `parameters` JSON Schema so every serialized tool declares a valid
 * `{ type: "object", properties: { ... }, required: [...] }` schema. Returns already-valid
 * schemas verbatim (zero allocation, byte-identical KV prefix identity).
 */
export function normalizeWireToolParameters(
  raw: unknown
): ProviderToolWireDefinition["parameters"] {
  if (isPlainWireObject(raw)) {
    const rawType = raw["type"]
    const rawProps = raw["properties"]
    const rawReq = raw["required"]
    const propsValid =
      isPlainWireObject(rawProps) &&
      Object.values(rawProps).every((v) => isPlainWireObject(v))
    const reqValid =
      Array.isArray(rawReq) && rawReq.every((item) => typeof item === "string")
    if (rawType === "object" && propsValid && reqValid) {
      return raw as unknown as ProviderToolWireDefinition["parameters"]
    }
    const cleanProps: Record<string, unknown> = {}
    if (isPlainWireObject(rawProps)) {
      for (const [k, v] of Object.entries(rawProps)) {
        if (isPlainWireObject(v)) {
          cleanProps[k] = v
        }
      }
    }
    const cleanReq: Array<string> = Array.isArray(rawReq)
      ? rawReq.filter((item): item is string => typeof item === "string")
      : []
    const addl = raw["additionalProperties"]
    return {
      type: "object",
      properties: cleanProps as ProviderToolWireDefinition["parameters"]["properties"],
      required: cleanReq,
      ...(typeof addl === "boolean" || isPlainWireObject(addl)
        ? {
            additionalProperties: addl as ProviderToolWireDefinition["parameters"]["additionalProperties"]
          }
        : {})
    }
  }
  return {
    type: "object",
    properties: {},
    required: []
  }
}

export function serializeOpenAiWireTools(
  tools: ReadonlyArray<ProviderToolWireDefinition>,
  options?: SerializeWireToolsOptions
): ReadonlyArray<OpenAiWireTool> {
  const out: Array<OpenAiWireTool> = []
  for (const t of tools) {
    if (!isPlainWireObject(t)) continue
    const name = typeof t.name === "string" ? t.name.trim() : ""
    if (name.length === 0) continue
    const description = typeof t.description === "string" ? t.description : ""
    const parameters = normalizeWireToolParameters(t.parameters)
    const normalizedTool: ProviderToolWireDefinition =
      name === t.name && description === t.description && parameters === t.parameters
        ? t
        : { ...t, name, description, parameters }
    const emitStrict = shouldEmitToolStrictFlag(normalizedTool, options)
    out.push({
      type: "function" as const,
      function: {
        name,
        description,
        parameters,
        ...(emitStrict ? { strict: true } : {})
      }
    })
  }
  return out
}

const CORE_BUILTIN_TOOL_NAMES = new Set([
  "bash",
  "read",
  "write",
  "edit",
  "list",
  "glob",
  "grep",
  "env_info",
  "get_dynamic_tools",
  "call_dynamic_tool"
])

export interface ToolWireSpecIssue {
  readonly toolName: string
  readonly reason: string
}

/**
 * Inspects sent tool definitions and message `toolCalls` to pinpoint offending or suspect
 * tool specifications when a gateway returns HTTP 400 `chat encode failed` (#14995).
 */
export function inspectToolWireSpecsForIssues(
  tools?: ReadonlyArray<ProviderToolWireDefinition> | undefined,
  messages?: ReadonlyArray<ChatMessage> | undefined
): ReadonlyArray<ToolWireSpecIssue> {
  const issues: Array<ToolWireSpecIssue> = []
  const list = Array.isArray(tools) ? tools : []
  for (let i = 0; i < list.length; i += 1) {
    const raw = list[i] as unknown
    if (!isPlainWireObject(raw)) {
      issues.push({ toolName: `tools[${i}]`, reason: "non-object tool entry" })
      continue
    }
    const name = typeof raw["name"] === "string" ? raw["name"].trim() : ""
    const label = name.length > 0 ? name : `tools[${i}]`
    if (name.length === 0) {
      issues.push({ toolName: label, reason: "missing or empty tool name" })
    }
    if (raw["kind"] === "custom") {
      issues.push({ toolName: label, reason: "custom tool kind" })
    }
    const params = raw["parameters"]
    if (!isPlainWireObject(params)) {
      issues.push({ toolName: label, reason: "missing or non-object parameters schema" })
      continue
    }
    if (params["type"] !== "object") {
      issues.push({
        toolName: label,
        reason: `parameters.type is '${String(params["type"])}' (expected 'object')`
      })
    }
    if (!isPlainWireObject(params["properties"])) {
      issues.push({ toolName: label, reason: "missing or non-object parameters.properties" })
    }
    if (params["required"] !== undefined && !Array.isArray(params["required"])) {
      issues.push({ toolName: label, reason: "non-array parameters.required" })
    }
    if (raw["strict"] === true) {
      issues.push({ toolName: label, reason: "strict: true schema" })
    }
  }
  for (const msg of messages ?? []) {
    if (msg.role !== "assistant" || !Array.isArray(msg.toolCalls)) continue
    for (const tc of msg.toolCalls) {
      if (!isPlainWireObject(tc)) {
        issues.push({ toolName: "<message.tool_calls>", reason: "non-object tool_call entry" })
        continue
      }
      const tcName = typeof tc.name === "string" && tc.name.trim().length > 0 ? tc.name : "<unnamed>"
      const trimmedArgs = typeof tc.arguments === "string" ? tc.arguments.trim() : ""
      if (trimmedArgs.length > 0) {
        try {
          const parsed: unknown = JSON.parse(trimmedArgs)
          if (!isPlainWireObject(parsed)) {
            issues.push({ toolName: tcName, reason: "non-object replayed tool_call arguments" })
          }
        } catch {
          issues.push({ toolName: tcName, reason: "malformed JSON in replayed tool_call arguments" })
        }
      }
    }
  }
  return issues
}

/**
 * Formats provider HTTP error messages with actionable diagnostics when a gateway rejects
 * tool encoding (`chat encode failed` / `unsupported tool specification`, #14995).
 */
export function formatProviderHttpErrorMessage(input: {
  readonly provider: string
  readonly status: number
  readonly errorText: string
  readonly tools?: ReadonlyArray<ProviderToolWireDefinition> | undefined
  readonly messages?: ReadonlyArray<ChatMessage> | undefined
}): string {
  const snippet = input.errorText ? `: ${input.errorText.slice(0, 240)}` : ""
  const base = `${input.provider} returned HTTP ${input.status}${snippet}`
  if (
    input.status !== 400 ||
    !/chat encode failed|unsupported tool specification/i.test(input.errorText)
  ) {
    return base
  }
  const issues = inspectToolWireSpecsForIssues(input.tools, input.messages)
  const suspectDescriptions: Array<string> = []
  if (issues.length > 0) {
    for (const issue of issues.slice(0, 5)) {
      suspectDescriptions.push(`${issue.toolName} (${issue.reason})`)
    }
  } else if (Array.isArray(input.tools) && input.tools.length > 0) {
    const mcpOrNonCore = input.tools
      .filter((t) => isPlainWireObject(t) && typeof t.name === "string" && !CORE_BUILTIN_TOOL_NAMES.has(t.name))
      .map((t) => t.name)
    const named = mcpOrNonCore.length > 0 ? mcpOrNonCore : input.tools.map((t) => t.name)
    for (const toolName of named.slice(0, 6)) {
      suspectDescriptions.push(toolName)
    }
  }
  const toolHint =
    suspectDescriptions.length > 0
      ? ` Suspect tool(s): ${suspectDescriptions.join(", ")}.`
      : ""
  return `${base}.${toolHint} Workaround: retry with --bare (skips project settings, instructions, hooks & MCP) or --strict-mcp-config to isolate project MCP/plugin tools.`
}

const MAX_REJECTED_STRICT_ENDPOINTS = 64
export const strictToolsRejectedEndpoints = new Set<string>()

export function parseStrictToolsEnvOverride(
  env: NodeJS.ProcessEnv = process.env
): boolean | undefined {
  return parseLocalStrictToolsEnvOverride(env)
}

export interface ResolveStrictToolsOptions {
  readonly strictTools?: boolean | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | undefined
  readonly systemOnly?: boolean | undefined
  readonly userPrefixMessage?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly homeDir?: string | undefined
}

export function markStrictToolsUnsupportedForEndpoint(
  baseUrl: string,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): void {
  const key = runtimeAdapter.normalizePsionicProbeCacheKey(baseUrl)
  if (strictToolsRejectedEndpoints.has(key)) strictToolsRejectedEndpoints.delete(key)
  strictToolsRejectedEndpoints.add(key)
  while (strictToolsRejectedEndpoints.size > MAX_REJECTED_STRICT_ENDPOINTS) {
    const oldest = strictToolsRejectedEndpoints.keys().next().value
    if (oldest === undefined) break
    strictToolsRejectedEndpoints.delete(oldest)
  }
}

const MAX_RESPONSES_CHAIN_SESSIONS = 256
export const responsesStoreRejectedEndpoints = new Set<string>()

interface ResponsesChainWatermark {
  readonly responseId: string
  readonly sentMessageCount: number
  readonly sentDigest: string
  readonly assistantToolCallIds: ReadonlyArray<string>
}

export interface ResponsesChainAttemptMeta {
  readonly chainKey: string
  readonly usedPreviousResponseId?: string | undefined
  readonly preparedCount: number
  readonly preparedDigest: string
}

export const responsesChainStateCache = new Map<string, ResponsesChainWatermark>()

function fnv1aHex(parts: ReadonlyArray<string>): string {
  let h = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  const mask = 0xffffffffffffffffn
  for (const part of parts) {
    for (let i = 0; i < part.length; i += 1) {
      h ^= BigInt(part.charCodeAt(i))
      h = (h * prime) & mask
    }
    h ^= 0x1fn
    h = (h * prime) & mask
  }
  return h.toString(16).padStart(16, "0")
}

export function computeMessagesChainDigest(messages: ReadonlyArray<ChatMessage>): string {
  const chunks: Array<string> = [String(messages.length)]
  for (const m of messages) {
    chunks.push(m.role, m.content, m.toolCallId ?? "", m.toolName ?? "")
    if (m.reasoningContent) chunks.push(m.reasoningContent)
    if (m.reasoningEncryptedContent) chunks.push(m.reasoningEncryptedContent)
    if (m.toolCalls && m.toolCalls.length > 0) {
      for (const tc of m.toolCalls) {
        chunks.push(tc.id, tc.name, tc.arguments, tc.kind ?? "")
      }
    }
    if (m.images && m.images.length > 0) {
      for (const img of m.images) {
        chunks.push(img.mediaType, String(img.dataBase64.length), img.dataBase64.slice(0, 64))
      }
    }
  }
  return fnv1aHex(chunks)
}

export function buildResponsesChainCacheKey(
  endpoint: Pick<ChatEndpoint, "baseUrl" | "model" | "apiKey" | "headers">,
  sessionId?: string | undefined,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): string {
  const baseKey = runtimeAdapter.normalizePsionicProbeCacheKey(endpoint.baseUrl)
  const saltHeader =
    endpoint.headers?.["x-psionic-cache-salt"] ?? endpoint.headers?.["X-Psionic-Cache-Salt"] ?? ""
  const tenantFp = fnv1aHex([endpoint.apiKey ?? "", saltHeader])
  const ses = sessionId?.trim() || "__default__"
  return `${baseKey}|${endpoint.model}|${tenantFp}|${ses}`
}

export function recordResponsesChainWatermark(
  attempt: ResponsesChainAttemptMeta,
  responseId: string,
  assistantToolCallIds: ReadonlyArray<string>
): void {
  const trimmed = responseId.trim()
  if (trimmed.length === 0) return
  if (responsesChainStateCache.has(attempt.chainKey)) {
    responsesChainStateCache.delete(attempt.chainKey)
  }
  responsesChainStateCache.set(attempt.chainKey, {
    responseId: trimmed,
    sentMessageCount: attempt.preparedCount,
    sentDigest: attempt.preparedDigest,
    assistantToolCallIds
  })
  while (responsesChainStateCache.size > MAX_RESPONSES_CHAIN_SESSIONS) {
    const oldest = responsesChainStateCache.keys().next().value
    if (oldest === undefined) break
    responsesChainStateCache.delete(oldest)
  }
}

export function clearResponsesChainStateForSession(
  endpoint: Pick<ChatEndpoint, "baseUrl" | "model" | "apiKey" | "headers">,
  sessionId?: string | undefined,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): void {
  responsesChainStateCache.delete(buildResponsesChainCacheKey(endpoint, sessionId, runtimeAdapter))
}

export function supportsResponsesStoreEndpoint(
  endpoint: Pick<ChatEndpoint, "protocol" | "baseUrl">,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): boolean {
  if (endpoint.protocol !== "openai-responses") return false
  const key = runtimeAdapter.normalizePsionicProbeCacheKey(endpoint.baseUrl)
  if (responsesStoreRejectedEndpoints.has(key)) return false
  const localProbed = runtimeAdapter.getCachedPsionicServerInfo(endpoint.baseUrl)?.info
  if (localProbed?.zdr === true) return false
  const summary = getCachedEndpointServerInfo(endpoint.baseUrl, runtimeAdapter)
  if (summary?.zdr === true) return false
  return summary?.capabilities?.responsesStore === true
}

export function supportsResponsesCompactEndpoint(
  endpoint: Pick<ChatEndpoint, "protocol" | "baseUrl">,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): boolean {
  if (endpoint.protocol !== "openai-responses") return false
  const localProbed = runtimeAdapter.getCachedPsionicServerInfo(endpoint.baseUrl)?.info
  if (localProbed?.zdr === true) return false
  const summary = getCachedEndpointServerInfo(endpoint.baseUrl, runtimeAdapter)
  if (summary?.zdr === true) return false
  return summary?.capabilities?.responsesCompact === true
}

export interface WireNamedFunctionToolChoice {
  readonly type: "function"
  readonly function: { readonly name: string }
}

export type WireToolChoice =
  | "auto"
  | "none"
  | "required"
  | WireNamedFunctionToolChoice

export function isWireNamedToolChoice(
  toolChoice: WireToolChoice | undefined
): toolChoice is WireNamedFunctionToolChoice {
  return (
    typeof toolChoice === "object" &&
    toolChoice !== null &&
    toolChoice.type === "function" &&
    typeof toolChoice.function?.name === "string" &&
    toolChoice.function.name.trim().length > 0
  )
}

export interface OpenAiRequestBody {
  readonly model: string
  readonly max_tokens: number
  readonly max_new_tokens?: number | undefined
  readonly stream: boolean
  readonly stream_options?: { readonly include_usage: boolean } | undefined
  readonly messages: ReadonlyArray<object>
  tools?: ReadonlyArray<OpenAiWireTool>
  tool_choice?: WireToolChoice
  parallel_tool_calls?: boolean
  stop?: ReadonlyArray<string>
  temperature?: number
  top_k?: number
  top_p?: number
  repeat_penalty?: number
  presence_penalty?: number
  frequency_penalty?: number
  cache_prompt?: boolean
  preserve_thinking?: boolean
  decoder_harness?: "off" | "fast" | "balanced" | "peak" | "auto"
  reasoning_effort?: ReasoningEffortProfile | "max"
  thinking_budget?: number
  in_place_effort?: boolean
  anchor_effort?: ReasoningEffortProfile
  coax_symbols?: PsionicCoaxSymbolsPayload
  structural_tag?: StructuralTagSpec
}

export function serializeAnthropicSystemBlocks(
  systemPrompt: string,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): ReadonlyArray<AnthropicSystemBlockLike> {
  return runtimeAdapter.cloud.serializeAnthropicSystemBlocks(systemPrompt)
}

export function serializeAnthropicMessages(
  messages: ReadonlyArray<ChatMessage>,
  targetModel?: string | undefined,
  multimodalOptions?: SerializeMultimodalOptions,
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): ReadonlyArray<object> {
  return runtimeAdapter.cloud.serializeAnthropicMessages(messages, targetModel, multimodalOptions)
}

export interface MutableToolCallAccumulator {
  id: string
  name: string
  arguments: string
  kind?: ResponsesToolKind | undefined
  thoughtSignature?: string | undefined
  thoughtSignatureModelId?: string | undefined
  authenticated?: boolean | undefined
}

export const DEFAULT_PROVIDER_MAX_RETRIES = 5
export const HARD_PROVIDER_MAX_RETRIES = 10
export const DEFAULT_PROVIDER_BASE_DELAY_MS = 500
export const DEFAULT_PROVIDER_MAX_DELAY_MS = 32_000

export interface ProviderRetryNotice {
  readonly attempt: number
  readonly maxRetries: number
  readonly delayMs: number
  readonly status?: number | undefined
  readonly reason: string
  readonly model: string
  readonly switchedEndpoint?: boolean | undefined
}

export interface ProviderRetryOptions {
  readonly maxRetries?: number | undefined
  readonly baseDelayMs?: number | undefined
  readonly maxDelayMs?: number | undefined
  readonly ttftWatchdogMs?: number | undefined
  readonly headerTimeoutMs?: number | undefined
  readonly idleTimeoutMs?: number | undefined
  readonly forceHeaderGuard?: boolean | undefined
  readonly fallbackEndpoints?: ReadonlyArray<ChatEndpoint> | undefined
  readonly nonStreamingFallbackOnOverload?: boolean | undefined
  readonly refreshAuth?: (() => Promise<string | undefined>) | undefined
  readonly onRetry?: ((info: ProviderRetryNotice) => void) | undefined
}

export const BACKGROUND_SIDE_INFERENCE_RETRY_OPTIONS: ProviderRetryOptions = Object.freeze({
  maxRetries: 0,
  baseDelayMs: 0,
  maxDelayMs: 0,
  fallbackEndpoints: [],
  nonStreamingFallbackOnOverload: false
})

export function createBackgroundRetryOptions(
  options: {
    readonly allowSingleRetry?: boolean | undefined
    readonly baseDelayMs?: number | undefined
    readonly maxDelayMs?: number | undefined
    readonly onRetry?: ((info: ProviderRetryNotice) => void) | undefined
  } = {}
): ProviderRetryOptions {
  return {
    maxRetries: options.allowSingleRetry ? 1 : 0,
    baseDelayMs: options.baseDelayMs ?? 250,
    maxDelayMs: options.maxDelayMs ?? 1_000,
    fallbackEndpoints: [],
    nonStreamingFallbackOnOverload: false,
    ...(options.onRetry ? { onRetry: options.onRetry } : {})
  }
}

export function isLocalPsionicProviderName(provider: string): boolean {
  const low = provider.trim().toLowerCase()
  return low === "local" || low.startsWith("psionic-")
}

export const endpointDedupeKey = (baseUrl: string, model: string): string =>
  `${normalizeBaseUrl(baseUrl).toLowerCase()}|${model.toLowerCase()}`

export function resolveLocalPsionicFallbackEndpoints(
  primary: ChatEndpoint,
  catalog: ReadonlyArray<AvailableModelOption>,
  options: {
    readonly explicitFallbackModel?: string | undefined
    readonly maxFallbacks?: number | undefined
    readonly includeInstalled?: boolean | undefined
  } = {},
  runtimeAdapter: ProviderRuntimeAdapter = LOCAL_ONLY_PROVIDER_RUNTIME_ADAPTER
): ReadonlyArray<ChatEndpoint> {
  const maxFallbacks = Math.max(0, Math.floor(options.maxFallbacks ?? 3))
  if (maxFallbacks === 0) return []
  const seen = new Set<string>([endpointDedupeKey(primary.baseUrl, primary.model)])
  const result: Array<ChatEndpoint> = []
  const tryAddOption = (opt: AvailableModelOption | undefined, requireLive: boolean): void => {
    if (!opt || opt.status === "not-installed" || result.length >= maxFallbacks) return
    if (requireLive && opt.status !== "live") return
    if (!isLocalPsionicProviderName(opt.provider) || !isStrictLoopbackUrl(opt.baseUrl)) return
    const key = endpointDedupeKey(opt.baseUrl, opt.id)
    if (seen.has(key)) return
    seen.add(key)
    result.push(optionToEndpoint(opt))
  }
  if (options.explicitFallbackModel?.trim()) {
    const matched = matchCatalogModel(catalog, options.explicitFallbackModel)
    if (matched) {
      runtimeAdapter.assertLocalPsionicEndpointUrl(matched.baseUrl, {
        context: "fallback model endpoint"
      })
      tryAddOption(matched, false)
    }
  }
  for (const opt of catalog) {
    if (result.length >= maxFallbacks) break
    tryAddOption(opt, !options.includeInstalled)
  }
  return result
}
