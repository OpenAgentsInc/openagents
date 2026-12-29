/**
 * Pure `/v1/responses` wire serializer, stateful SSE parser, non-streaming
 * response decoder, tiered cache telemetry extractor, and `/server_info`
 * discovery helpers.
 *
 * Purity contract: zero imports from `customProviders.ts` or `#capabilities/cloud`,
 * and zero cloud host literals so `local-psionic` v0.2 bundle gates stay 100% pure.
 */
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import {
  isPsionicWireV2Header,
  parsePsionicWireDecoderLine,
  PSIONIC_WIRE_HEADER,
  PSIONIC_WIRE_V2,
  PsionicWireDecoderFrame
} from "../contracts.ts"
import type { WorkspaceToolParameters } from "../../tools/workspaceTools.ts"
export type ReasoningEffortProfileLike = "off" | "low" | "medium" | "high" | "xhigh" | "auto"

export {
  isPsionicWireV2Header,
  parsePsionicWireDecoderLine,
  PSIONIC_WIRE_HEADER,
  PSIONIC_WIRE_V2,
  PsionicWireDecoderFrame
}

export const ResponsesToolKind = Schema.Literals(["function", "custom"])
export type ResponsesToolKind = typeof ResponsesToolKind.Type

export const CachedTokensDetails = Schema.Struct({
  device: Schema.Number,
  host: Schema.Number,
  l3: Schema.Number
})
export interface CachedTokensDetails extends Schema.Schema.Type<typeof CachedTokensDetails> {}

export interface ProbedEndpointCapabilities {
  readonly strictTools?: boolean | undefined
  readonly structuralTag?: boolean | undefined
  readonly externalCorpus?: boolean | undefined
  readonly maxNewTokensZero?: boolean | undefined
  readonly responsesApi?: boolean | undefined
  readonly responsesStore?: boolean | undefined
  readonly responsesCompact?: boolean | undefined
  readonly healthGenerate?: boolean | undefined
  readonly tieredCacheTelemetry?: boolean | undefined
  readonly vision?: boolean | undefined
  readonly speculativeDecoding?: boolean | undefined
  readonly psionicWireV2?: boolean | undefined
}

export interface ProbedServerInfoSummary {
  readonly modelId?: string | undefined
  readonly contextLimit?: number | undefined
  readonly maxSlots?: number | undefined
  readonly activeBackend?: string | undefined
  readonly zdr?: boolean | undefined
  readonly psionicWireVersions?: ReadonlyArray<number> | undefined
  readonly capabilities?: ProbedEndpointCapabilities | undefined
}

export interface ResponsesWireImageLike {
  readonly mediaType: string
  readonly dataBase64: string
  readonly label?: string | undefined
  readonly sourcePath?: string | undefined
  readonly width?: number | undefined
  readonly height?: number | undefined
}

export interface ResponsesWireToolCallLike {
  readonly id: string
  readonly name: string
  readonly arguments: string
  readonly kind?: ResponsesToolKind | undefined
}

export interface ResponsesWireMessageLike {
  readonly role: "system" | "user" | "assistant" | "tool"
  readonly content: string
  readonly images?: ReadonlyArray<ResponsesWireImageLike> | undefined
  readonly reasoningContent?: string | undefined
  readonly reasoningEncryptedContent?: string | undefined
  readonly reasoningItemId?: string | undefined
  readonly toolCalls?: ReadonlyArray<ResponsesWireToolCallLike> | undefined
  readonly toolCallId?: string | undefined
  readonly toolName?: string | undefined
}

export interface ResponsesSerializableTool {
  readonly name: string
  readonly description?: string | undefined
  readonly parameters?: WorkspaceToolParameters | Readonly<Record<string, unknown>> | undefined
  readonly kind?: ResponsesToolKind | undefined
  readonly format?: Readonly<Record<string, unknown>> | undefined
  readonly strict?: boolean | undefined
}

export interface StructuralTagStructure {
  readonly begin: string
  readonly schema: Readonly<Record<string, unknown>>
  readonly end: string
}

export const StructuralTagStructureSchema = Schema.Struct({
  begin: Schema.NonEmptyString,
  schema: Schema.Record(Schema.String, Schema.Unknown),
  end: Schema.NonEmptyString
})

export interface StructuralTagSpec {
  readonly type: "structural_tag"
  readonly structures: ReadonlyArray<StructuralTagStructure>
  readonly triggers: ReadonlyArray<string>
}

export const StructuralTagSpecSchema = Schema.Struct({
  type: Schema.Literal("structural_tag"),
  structures: Schema.Array(StructuralTagStructureSchema),
  triggers: Schema.Array(Schema.NonEmptyString)
})

export interface SerializeWireToolsOptions {
  readonly strictTools?: boolean | undefined
}

export type ResponsesWireTool =
  | {
      readonly type: "function"
      readonly name: string
      readonly description: string
      readonly parameters: WorkspaceToolParameters | Readonly<Record<string, unknown>>
      readonly strict?: boolean | undefined
    }
  | {
      readonly type: "custom"
      readonly name: string
      readonly description?: string | undefined
      readonly format?: Readonly<Record<string, unknown>> | undefined
    }

export type ResponsesReasoningEffort =
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "ultra"
  | "max"

export interface ResponsesNamedFunctionToolChoice {
  readonly type: "function"
  readonly name: string
}

export type ResponsesWireToolChoice =
  | "auto"
  | "none"
  | "required"
  | ResponsesNamedFunctionToolChoice

export type ResponsesToolChoiceInput =
  | ResponsesWireToolChoice
  | {
      readonly type: "function"
      readonly function: { readonly name: string }
    }

export interface ResponsesRequestPayload {
  readonly model: string
  readonly store: boolean
  readonly previous_response_id?: string | undefined
  readonly stream: boolean
  readonly include: readonly ["reasoning.encrypted_content"]
  readonly instructions?: string | undefined
  readonly input: ReadonlyArray<Record<string, unknown>>
  readonly tools?: ReadonlyArray<ResponsesWireTool> | undefined
  readonly tool_choice?: ResponsesWireToolChoice | undefined
  readonly parallel_tool_calls?: boolean | undefined
  readonly reasoning?:
    | {
        readonly effort: ResponsesReasoningEffort
        readonly summary: "auto"
      }
    | undefined
  readonly max_output_tokens?: number | undefined
  readonly temperature?: number | undefined
  readonly top_p?: number | undefined
  readonly structural_tag?: StructuralTagSpec | undefined
}

export interface ResponsesParsedToolCallDelta {
  readonly index: number
  readonly id?: string | undefined
  readonly name?: string | undefined
  readonly kind?: ResponsesToolKind | undefined
  readonly argumentsDelta?: string | undefined
  readonly argumentsReplace?: string | undefined
  readonly thoughtSignature?: string | undefined
  readonly thoughtSignatureModelId?: string | undefined
}

export interface ResponsesParsedUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens?: number
  readonly cachedTokensDetails?: CachedTokensDetails
  readonly numRetractions?: number
}

export interface ResponsesParsedHarnessMetrics {
  readonly profile: string
  readonly steps?: number
  readonly loopsCaught: number
  readonly rewinds: number
  readonly indentMasks: number
  readonly closeNudges: number
  readonly minPActive?: boolean
  readonly closePeakProb?: number
  readonly marginEma?: number
  readonly gdnMinRank?: number
  readonly gdnOscMax?: number
}

export interface ResponsesParsedSseError {
  readonly type?: string | undefined
  readonly code?: string | undefined
  readonly message: string
  readonly status?: number | undefined
  readonly overloaded: boolean
}

export interface ResponsesParsedSseChunk {
  readonly responseId?: string | undefined
  readonly delta?: string | undefined
  readonly reasoningDelta?: string | undefined
  readonly reasoningEncryptedContent?: string | undefined
  readonly reasoningItemId?: string | undefined
  readonly thoughtSignature?: string | undefined
  readonly thoughtSignatureModelId?: string | undefined
  readonly toolCallDeltas?: ReadonlyArray<ResponsesParsedToolCallDelta> | undefined
  readonly toolCallBlockStoppedIndex?: number | undefined
  readonly additionalStoppedToolIndices?: ReadonlyArray<number> | undefined
  readonly usage?: ResponsesParsedUsage | undefined
  readonly serverTokPerSec?: number | undefined
  readonly serverTtftMs?: number | undefined
  readonly serverAvgAccept?: number | undefined
  readonly harness?: ResponsesParsedHarnessMetrics | undefined
  readonly finishReason?: string | undefined
  readonly stopDetail?: string | undefined
  readonly done?: boolean | undefined
  readonly streamError?: ResponsesParsedSseError | undefined
}

export interface ResponsesNonStreamingParsedResult {
  readonly responseId?: string | undefined
  readonly text: string
  readonly reasoning: string
  readonly reasoningEncryptedContent?: string | undefined
  readonly reasoningItemId?: string | undefined
  readonly toolCalls: ReadonlyArray<{
    readonly id: string
    readonly name: string
    readonly arguments: string
    readonly kind?: ResponsesToolKind | undefined
  }>
  readonly usage?: ResponsesParsedUsage | undefined
  readonly serverTokPerSec?: number | undefined
  readonly serverTtftMs?: number | undefined
  readonly serverAvgAccept?: number | undefined
  readonly harness?: ResponsesParsedHarnessMetrics | undefined
  readonly finishReason?: string | undefined
  readonly stopDetail?: string | undefined
}

const UnknownJsonFromString = Schema.fromJsonString(Schema.Unknown)
export const decodeUnknownJsonString = Schema.decodeUnknownOption(UnknownJsonFromString)
const JsonRecordFromString = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const decodeJsonRecordString = Schema.decodeUnknownOption(JsonRecordFromString)

const DYNAMIC_BOUNDARY_MARKER = "__PSIONIC_SYSTEM_PROMPT_DYNAMIC_BOUNDARY__"

function stripDynamicBoundary(text: string): string {
  if (!text.includes(DYNAMIC_BOUNDARY_MARKER)) return text.trim()
  return text
    .split(DYNAMIC_BOUNDARY_MARKER)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .join("\n\n")
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

export function nonNegInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : undefined
}

export function wrapCustomToolInputAsArgumentsJson(rawInput: string): string {
  return JSON.stringify({ input: rawInput })
}

export function extractCustomToolInput(rawArguments: string): string {
  const decoded = decodeJsonRecordString(rawArguments.trim())
  if (Option.isSome(decoded) && typeof decoded.value["input"] === "string") {
    return decoded.value["input"]
  }
  return rawArguments
}

export function normalizeResponsesReasoningEffort(
  effort: ReasoningEffortProfileLike | ResponsesReasoningEffort | "auto" | undefined
): ResponsesReasoningEffort | undefined {
  if (!effort || effort === "auto") return undefined
  if (effort === "off") return "none"
  if (
    effort === "none" ||
    effort === "minimal" ||
    effort === "low" ||
    effort === "medium" ||
    effort === "high" ||
    effort === "xhigh" ||
    effort === "ultra" ||
    effort === "max"
  ) {
    return effort
  }
  return undefined
}

const VALID_STRICT_JSON_SCHEMA_TYPES: ReadonlySet<string> = new Set([
  "string",
  "number",
  "integer",
  "boolean",
  "array",
  "object",
  "null"
])

const UNSUPPORTED_STRICT_SCHEMA_KEYWORDS = [
  "$ref",
  "not",
  "patternProperties",
  "allOf",
  "if",
  "then",
  "else"
] as const

const MAX_STRICT_SCHEMA_DEPTH = 8
const INVALID_XML_TAG_IDENT_RE = /[\x00-\x1f<>=]/

export function isStrictCompatibleJsonSchema(rawSchema: unknown, depth = 0): boolean {
  if (depth > MAX_STRICT_SCHEMA_DEPTH) return false
  const rec = asRecord(rawSchema)
  if (!rec) return false

  for (const kw of UNSUPPORTED_STRICT_SCHEMA_KEYWORDS) {
    if (kw in rec && rec[kw] !== undefined) return false
  }

  if ("type" in rec && rec["type"] !== undefined) {
    const t = rec["type"]
    if (typeof t === "string") {
      if (!VALID_STRICT_JSON_SCHEMA_TYPES.has(t)) return false
    } else if (Array.isArray(t)) {
      if (t.length === 0) return false
      for (const item of t) {
        if (typeof item !== "string" || !VALID_STRICT_JSON_SCHEMA_TYPES.has(item)) {
          return false
        }
      }
    } else {
      return false
    }
  }

  if ("enum" in rec && rec["enum"] !== undefined) {
    const en = rec["enum"]
    if (!Array.isArray(en) || en.length === 0) return false
    for (const val of en) {
      const okVal =
        val === null ||
        typeof val === "string" ||
        typeof val === "boolean" ||
        (typeof val === "number" && Number.isFinite(val))
      if (!okVal) return false
    }
  }

  for (const unionKw of ["anyOf", "oneOf"] as const) {
    if (unionKw in rec && rec[unionKw] !== undefined) {
      const branches = rec[unionKw]
      if (!Array.isArray(branches) || branches.length === 0) return false
      for (const branch of branches) {
        if (!isStrictCompatibleJsonSchema(branch, depth + 1)) return false
      }
    }
  }

  if ("items" in rec && rec["items"] !== undefined) {
    if (!isStrictCompatibleJsonSchema(rec["items"], depth + 1)) return false
  }

  let propsRec: Record<string, unknown> | undefined
  if ("properties" in rec && rec["properties"] !== undefined) {
    propsRec = asRecord(rec["properties"])
    if (!propsRec) return false
    for (const [propKey, propVal] of Object.entries(propsRec)) {
      if (
        propKey.length === 0 ||
        propKey.length > 128 ||
        INVALID_XML_TAG_IDENT_RE.test(propKey) ||
        !isStrictCompatibleJsonSchema(propVal, depth + 1)
      ) {
        return false
      }
    }
  }

  if ("required" in rec && rec["required"] !== undefined) {
    const req = rec["required"]
    if (!Array.isArray(req)) return false
    for (const reqKey of req) {
      if (typeof reqKey !== "string" || reqKey.length === 0) return false
      if (!propsRec || !Object.prototype.hasOwnProperty.call(propsRec, reqKey)) {
        return false
      }
    }
  }

  if ("additionalProperties" in rec && rec["additionalProperties"] !== undefined) {
    const addProps = rec["additionalProperties"]
    if (typeof addProps !== "boolean" && !isStrictCompatibleJsonSchema(addProps, depth + 1)) {
      return false
    }
  }

  return true
}

export function isStrictEligibleToolDefinition(tool: {
  readonly name: string
  readonly kind?: "function" | "custom" | undefined
  readonly strict?: boolean | undefined
  readonly parameters?: WorkspaceToolParameters | Readonly<Record<string, unknown>> | undefined
}): boolean {
  if ((tool as { readonly kind?: string | undefined }).kind === "custom") return false
  if (tool.strict === false) return false
  const trimmedName = tool.name.trim()
  if (
    trimmedName.length === 0 ||
    trimmedName !== tool.name ||
    trimmedName.length > 128 ||
    INVALID_XML_TAG_IDENT_RE.test(trimmedName)
  ) {
    return false
  }
  const paramsRec = asRecord(tool.parameters)
  if (!paramsRec || paramsRec["type"] !== "object") return false
  if (
    ("anyOf" in paramsRec && paramsRec["anyOf"] !== undefined) ||
    ("oneOf" in paramsRec && paramsRec["oneOf"] !== undefined)
  ) {
    return false
  }
  const propsRec = paramsRec["properties"] === undefined ? {} : asRecord(paramsRec["properties"])
  if (!propsRec) return false
  const propKeys = Object.keys(propsRec)
  const addProps = paramsRec["additionalProperties"]
  // Open dictionary tool with zero declared properties expects arbitrary dynamic keys;
  // leave unconstrained so `<parameter=...>` does not block undeclared keys.
  if (propKeys.length === 0 && (addProps === true || asRecord(addProps) !== undefined)) {
    return false
  }
  return isStrictCompatibleJsonSchema(paramsRec, 0)
}

export function shouldEmitToolStrictFlag(
  tool: {
    readonly name: string
    readonly kind?: "function" | "custom" | undefined
    readonly strict?: boolean | undefined
    readonly parameters?: WorkspaceToolParameters | Readonly<Record<string, unknown>> | undefined
  },
  options?: SerializeWireToolsOptions
): boolean {
  if ((tool as { readonly kind?: string | undefined }).kind === "custom" || tool.strict === false)
    return false
  if (options?.strictTools === false) return false
  if (options?.strictTools === true || tool.strict === true) {
    return isStrictEligibleToolDefinition(tool)
  }
  return false
}

export function isValidStructuralTagSpec(
  spec: StructuralTagSpec | undefined
): spec is StructuralTagSpec {
  if (!spec || spec.type !== "structural_tag") return false
  if (!Array.isArray(spec.triggers) || spec.triggers.length === 0) return false
  for (const trigger of spec.triggers) {
    if (typeof trigger !== "string" || trigger.length === 0) return false
  }
  if (!Array.isArray(spec.structures) || spec.structures.length === 0) return false
  for (const st of spec.structures) {
    if (!st || typeof st.begin !== "string" || st.begin.length === 0) return false
    if (typeof st.end !== "string" || st.end.length === 0) return false
    if (!spec.triggers.some((trig) => st.begin.startsWith(trig))) return false
    if (!isStrictCompatibleJsonSchema(st.schema, 0)) return false
  }
  return true
}

export function serializeResponsesTools(
  tools: ReadonlyArray<ResponsesSerializableTool>,
  options?: SerializeWireToolsOptions
): ReadonlyArray<ResponsesWireTool> {
  const out: Array<ResponsesWireTool> = []
  for (const tool of tools) {
    if (!tool || typeof tool !== "object") continue
    const name = typeof tool.name === "string" ? tool.name.trim() : ""
    if (name.length === 0) continue
    if ((tool as { readonly kind?: string | undefined }).kind === "custom") {
      out.push({
        type: "custom",
        name,
        ...(tool.description && tool.description.length > 0
          ? { description: tool.description }
          : {}),
        ...(tool.format ? { format: tool.format } : {})
      })
      continue
    }
    const rawParams = tool.parameters as Record<string, unknown> | undefined
    const paramsValid =
      rawParams !== undefined &&
      typeof rawParams === "object" &&
      rawParams !== null &&
      !Array.isArray(rawParams) &&
      rawParams["type"] === "object" &&
      typeof rawParams["properties"] === "object" &&
      rawParams["properties"] !== null &&
      !Array.isArray(rawParams["properties"]) &&
      Array.isArray(rawParams["required"])
    const normalizedParams = paramsValid
      ? (tool.parameters as Record<string, unknown>)
      : {
          type: "object",
          properties:
            rawParams &&
            typeof rawParams["properties"] === "object" &&
            rawParams["properties"] !== null &&
            !Array.isArray(rawParams["properties"])
              ? rawParams["properties"]
              : {},
          required: Array.isArray(rawParams?.["required"])
            ? rawParams["required"].filter((r): r is string => typeof r === "string")
            : [],
          ...(rawParams && rawParams["additionalProperties"] !== undefined
            ? { additionalProperties: rawParams["additionalProperties"] }
            : {})
        }
    const emitStrict = shouldEmitToolStrictFlag(tool, options)
    out.push({
      type: "function",
      name,
      description: typeof tool.description === "string" ? tool.description : "",
      parameters: normalizedParams,
      ...(emitStrict ? { strict: true } : {})
    })
  }
  return out
}

export function serializeResponsesInput(
  messages: ReadonlyArray<ResponsesWireMessageLike>,
  options: {
    readonly tools?: ReadonlyArray<ResponsesSerializableTool> | undefined
    readonly preserveReasoning?: boolean | undefined
    readonly includeImages?: boolean | undefined
    readonly deltaFromIndex?: number | undefined
  } = {}
): {
  readonly instructions: string | undefined
  readonly input: ReadonlyArray<Record<string, unknown>>
} {
  const preserveReasoning = options.preserveReasoning !== false
  const includeImages = options.includeImages === true
  const deltaStart =
    options.deltaFromIndex !== undefined &&
    Number.isFinite(options.deltaFromIndex) &&
    options.deltaFromIndex > 0
      ? Math.floor(options.deltaFromIndex)
      : 0
  const customToolNames = new Set<string>()
  for (const tool of options.tools ?? []) {
    if ((tool as { readonly kind?: string | undefined }).kind === "custom") {
      customToolNames.add(tool.name)
    }
  }

  const systemParts: Array<string> = []
  const input: Array<Record<string, unknown>> = []
  const customCallIds = new Set<string>()
  let reasoningSeq = 0
  let pendingToolImages: Array<{
    readonly toolName: string
    readonly image: ResponsesWireImageLike
  }> = []

  const flushPendingToolImages = (): void => {
    if (pendingToolImages.length === 0) return
    const parts: Array<Record<string, unknown>> = []
    for (const entry of pendingToolImages) {
      const label = entry.image.label?.trim() || entry.toolName
      parts.push({ type: "input_text", text: `[Attached image from ${entry.toolName}: ${label}]` })
      parts.push({
        type: "input_image",
        image_url: `data:${entry.image.mediaType};base64,${entry.image.dataBase64}`,
        detail: "auto"
      })
    }
    input.push({ type: "message", role: "user", content: parts })
    pendingToolImages = []
  }

  for (let msgIdx = 0; msgIdx < messages.length; msgIdx += 1) {
    const m = messages[msgIdx]!
    if (msgIdx < deltaStart) {
      if (m.role === "system") {
        const cleaned = stripDynamicBoundary(m.content).trim()
        if (cleaned.length > 0) systemParts.push(cleaned)
      } else if (m.role === "assistant" && m.toolCalls) {
        for (const tc of m.toolCalls) {
          if (tc.kind === "custom" || customToolNames.has(tc.name)) {
            customCallIds.add(tc.id)
          }
        }
      }
      continue
    }

    if (m.role !== "tool" && m.role !== "user" && pendingToolImages.length > 0) {
      flushPendingToolImages()
    }

    if (m.role === "system") {
      const cleaned = stripDynamicBoundary(m.content).trim()
      if (cleaned.length > 0) systemParts.push(cleaned)
      continue
    }

    if (m.role === "user") {
      if (pendingToolImages.length > 0) flushPendingToolImages()
      if (includeImages && m.images && m.images.length > 0) {
        const parts: Array<Record<string, unknown>> = []
        if (m.content.length > 0) {
          parts.push({ type: "input_text", text: m.content })
        }
        for (const img of m.images) {
          const hasPath = typeof img.sourcePath === "string" && img.sourcePath.trim().length > 0
          const hasDims =
            typeof img.width === "number" &&
            img.width > 0 &&
            typeof img.height === "number" &&
            img.height > 0
          if (hasPath || hasDims) {
            const labelPrefix =
              img.label && img.label.trim().length > 0 ? `${img.label.trim()} ` : ""
            const dimsText = hasDims ? `${Math.round(img.width!)}x${Math.round(img.height!)}` : ""
            const metaText =
              hasPath && hasDims
                ? `[${labelPrefix}Image source: ${img.sourcePath!.trim()} (${dimsText})]`
                : hasPath
                  ? `[${labelPrefix}Image source: ${img.sourcePath!.trim()}]`
                  : `[${labelPrefix}Image dimensions: ${dimsText}]`
            parts.push({ type: "input_text", text: metaText })
          }
          parts.push({
            type: "input_image",
            image_url: `data:${img.mediaType};base64,${img.dataBase64}`,
            detail: "auto"
          })
        }
        input.push({ type: "message", role: "user", content: parts })
      } else {
        input.push({ type: "message", role: "user", content: m.content })
      }
      continue
    }

    if (m.role === "assistant") {
      const hasReasoningText =
        preserveReasoning && typeof m.reasoningContent === "string" && m.reasoningContent.length > 0
      const hasEncrypted =
        typeof m.reasoningEncryptedContent === "string" && m.reasoningEncryptedContent.length > 0
      const hasToolCalls = Boolean(m.toolCalls && m.toolCalls.length > 0)

      if (hasReasoningText || hasEncrypted) {
        const itemId =
          typeof m.reasoningItemId === "string" && m.reasoningItemId.length > 0
            ? m.reasoningItemId
            : `rs_${reasoningSeq}`
        reasoningSeq += 1
        input.push({
          type: "reasoning",
          id: itemId,
          summary: hasReasoningText ? [{ type: "summary_text", text: m.reasoningContent! }] : [],
          ...(hasEncrypted ? { encrypted_content: m.reasoningEncryptedContent } : {})
        })
      }

      if (m.content.length > 0 || (!hasToolCalls && !hasReasoningText && !hasEncrypted)) {
        input.push({
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: m.content }]
        })
      }

      if (m.toolCalls && m.toolCalls.length > 0) {
        for (const tc of m.toolCalls) {
          const isCustom = tc.kind === "custom" || customToolNames.has(tc.name)
          if (isCustom) {
            customCallIds.add(tc.id)
            input.push({
              type: "custom_tool_call",
              call_id: tc.id,
              name: tc.name,
              input: extractCustomToolInput(tc.arguments)
            })
          } else {
            input.push({
              type: "function_call",
              call_id: tc.id,
              name: tc.name,
              arguments: tc.arguments.trim().length > 0 ? tc.arguments : "{}"
            })
          }
        }
      }
      continue
    }

    if (m.role === "tool") {
      const callId = m.toolCallId && m.toolCallId.length > 0 ? m.toolCallId : "call_0"
      const isCustom =
        customCallIds.has(callId) ||
        (typeof m.toolName === "string" && customToolNames.has(m.toolName))
      input.push({
        type: isCustom ? "custom_tool_call_output" : "function_call_output",
        call_id: callId,
        output: m.content
      })
      if (includeImages && m.images && m.images.length > 0) {
        for (const image of m.images) {
          pendingToolImages.push({ toolName: m.toolName ?? "read_image", image })
        }
      }
    }
  }

  if (pendingToolImages.length > 0) {
    flushPendingToolImages()
  }

  const instructions = systemParts.length > 0 ? systemParts.join("\n\n") : undefined
  return { instructions, input }
}

export function serializeResponsesToolChoice(
  toolChoice: ResponsesToolChoiceInput | undefined,
  serializedTools: ReadonlyArray<ResponsesWireTool> | undefined
): ResponsesWireToolChoice | undefined {
  if (toolChoice === undefined || !serializedTools || serializedTools.length === 0) {
    return undefined
  }
  if (toolChoice === "auto" || toolChoice === "none" || toolChoice === "required") {
    return toolChoice
  }
  const rawName =
    "name" in toolChoice && typeof toolChoice.name === "string"
      ? toolChoice.name.trim()
      : "function" in toolChoice && typeof toolChoice.function?.name === "string"
        ? toolChoice.function.name.trim()
        : ""
  if (rawName.length === 0) return undefined
  const exists = serializedTools.some((t) => t.type === "function" && t.name === rawName)
  return exists ? { type: "function", name: rawName } : "auto"
}

export interface BuildResponsesRequestInput {
  readonly model: string
  readonly messages: ReadonlyArray<ResponsesWireMessageLike>
  readonly tools?: ReadonlyArray<ResponsesSerializableTool> | undefined
  readonly toolChoice?: ResponsesToolChoiceInput | undefined
  readonly reasoningEffort?:
    | ReasoningEffortProfileLike
    | ResponsesReasoningEffort
    | "auto"
    | undefined
  readonly stream?: boolean | undefined
  readonly store?: boolean | undefined
  readonly previousResponseId?: string | undefined
  readonly deltaFromIndex?: number | undefined
  readonly preserveReasoning?: boolean | undefined
  readonly includeImages?: boolean | undefined
  readonly maxOutputTokens?: number | undefined
  readonly temperature?: number | undefined
  readonly topP?: number | undefined
  readonly strictTools?: boolean | undefined
  readonly structuralTag?: StructuralTagSpec | undefined
}

export function buildResponsesRequestBody(
  options: BuildResponsesRequestInput
): ResponsesRequestPayload {
  const tools = options.tools ?? []
  const trimmedPrevId =
    typeof options.previousResponseId === "string" && options.previousResponseId.trim().length > 0
      ? options.previousResponseId.trim()
      : undefined
  const effectiveDeltaFrom =
    trimmedPrevId !== undefined &&
    options.deltaFromIndex !== undefined &&
    options.deltaFromIndex > 0
      ? options.deltaFromIndex
      : undefined
  const { instructions, input } = serializeResponsesInput(options.messages, {
    tools,
    preserveReasoning: options.preserveReasoning,
    includeImages: options.includeImages,
    ...(effectiveDeltaFrom !== undefined ? { deltaFromIndex: effectiveDeltaFrom } : {})
  })
  const normalizedEffort = normalizeResponsesReasoningEffort(options.reasoningEffort)
  const validStructuralTag = isValidStructuralTagSpec(options.structuralTag)
    ? options.structuralTag
    : undefined
  // Avoid HTTP 400 conflict on `qwen4-serve` when both `structural_tag` and `strict` tools are active.
  const effectiveStrictTools = validStructuralTag ? false : options.strictTools
  const serializedTools =
    tools.length > 0
      ? serializeResponsesTools(tools, { strictTools: effectiveStrictTools })
      : undefined
  const emitInstructions = effectiveDeltaFrom === undefined ? instructions : undefined
  const effectiveToolChoice = serializeResponsesToolChoice(options.toolChoice, serializedTools)
  const isNamedChoice =
    typeof effectiveToolChoice === "object" && effectiveToolChoice !== null

  return {
    model: options.model,
    store: options.store === true,
    ...(trimmedPrevId !== undefined ? { previous_response_id: trimmedPrevId } : {}),
    stream: options.stream ?? true,
    include: ["reasoning.encrypted_content"],
    ...(emitInstructions !== undefined ? { instructions: emitInstructions } : {}),
    input,
    ...(serializedTools !== undefined
      ? {
          tools: serializedTools,
          ...(effectiveToolChoice !== undefined ? { tool_choice: effectiveToolChoice } : {}),
          parallel_tool_calls: effectiveToolChoice === "none" || isNamedChoice ? false : true
        }
      : {}),
    ...(normalizedEffort !== undefined
      ? { reasoning: { effort: normalizedEffort, summary: "auto" as const } }
      : {}),
    ...(options.maxOutputTokens !== undefined
      ? { max_output_tokens: options.maxOutputTokens }
      : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.topP !== undefined ? { top_p: options.topP } : {}),
    ...(validStructuralTag !== undefined ? { structural_tag: validStructuralTag } : {})
  }
}

export function extractCachedTokensDetailsFromRecord(
  rawDetails: unknown
): CachedTokensDetails | undefined {
  const rec = asRecord(rawDetails)
  if (!rec) return undefined
  const device = nonNegInt(rec["device"])
  const host = nonNegInt(rec["host"])
  const l3 = nonNegInt(rec["l3"])
  if (device === undefined && host === undefined && l3 === undefined) return undefined
  return {
    device: device ?? 0,
    host: host ?? 0,
    l3: l3 ?? 0
  }
}

export function extractUsageWithCacheTelemetry(
  rawUsageValue: unknown,
  rawMetaInfoValue?: unknown
): ResponsesParsedUsage | undefined {
  const rawUsage = asRecord(rawUsageValue)
  const rawMetaInfo = asRecord(rawMetaInfoValue)
  const inputDetails = asRecord(rawUsage?.["input_tokens_details"])
  const promptDetails = asRecord(rawUsage?.["prompt_tokens_details"])

  const inputTokens = nonNegInt(rawUsage?.["input_tokens"] ?? rawUsage?.["prompt_tokens"])
  const outputTokens = nonNegInt(rawUsage?.["output_tokens"] ?? rawUsage?.["completion_tokens"])
  const cachedDetails =
    extractCachedTokensDetailsFromRecord(inputDetails?.["cached_tokens_details"]) ??
    extractCachedTokensDetailsFromRecord(promptDetails?.["cached_tokens_details"]) ??
    extractCachedTokensDetailsFromRecord(rawMetaInfo?.["cached_tokens_details"])
  const explicitCached =
    nonNegInt(inputDetails?.["cached_tokens"]) ??
    nonNegInt(promptDetails?.["cached_tokens"]) ??
    nonNegInt(rawMetaInfo?.["cached_tokens"])
  const cachedInputTokens =
    explicitCached ??
    (cachedDetails !== undefined
      ? cachedDetails.device + cachedDetails.host + cachedDetails.l3
      : undefined)
  const numRetractions =
    nonNegInt(rawMetaInfo?.["num_retractions"]) ?? nonNegInt(rawUsage?.["num_retractions"])

  if (inputTokens === undefined || outputTokens === undefined) {
    if (
      cachedDetails === undefined &&
      numRetractions === undefined &&
      cachedInputTokens === undefined
    ) {
      return undefined
    }
    return {
      inputTokens: inputTokens ?? 0,
      outputTokens: outputTokens ?? 0,
      ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
      ...(cachedDetails !== undefined ? { cachedTokensDetails: cachedDetails } : {}),
      ...(numRetractions !== undefined ? { numRetractions } : {})
    }
  }

  return {
    inputTokens,
    outputTokens,
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cachedDetails !== undefined ? { cachedTokensDetails: cachedDetails } : {}),
    ...(numRetractions !== undefined ? { numRetractions } : {})
  }
}

export function extractPsionicTelemetry(
  rec: Record<string, unknown>,
  nestedResp?: Record<string, unknown> | undefined
): {
  readonly serverTokPerSec?: number | undefined
  readonly serverTtftMs?: number | undefined
  readonly serverAvgAccept?: number | undefined
  readonly harness?: ResponsesParsedHarnessMetrics | undefined
} {
  const metricsRec = asRecord(nestedResp?.["psionic_metrics"]) ?? asRecord(rec["psionic_metrics"])
  const timingsRec = asRecord(nestedResp?.["timings"]) ?? asRecord(rec["timings"])
  const rawTokPerSec = metricsRec?.["decodeTokPerSec"] ?? timingsRec?.["predicted_per_second"]
  const serverTokPerSec =
    typeof rawTokPerSec === "number" && Number.isFinite(rawTokPerSec) ? rawTokPerSec : undefined
  const rawTtft = metricsRec?.["ttftMs"]
  const serverTtftMs = typeof rawTtft === "number" && Number.isFinite(rawTtft) ? rawTtft : undefined
  const rawAvgAccept = metricsRec?.["avgAccept"]
  const serverAvgAccept =
    typeof rawAvgAccept === "number" && Number.isFinite(rawAvgAccept) ? rawAvgAccept : undefined

  const rawHarness = asRecord(nestedResp?.["psionic_harness"]) ?? asRecord(rec["psionic_harness"])
  const profile = nonEmptyString(rawHarness?.["profile"])
  const steps = nonNegInt(rawHarness?.["steps"])
  const harness: ResponsesParsedHarnessMetrics | undefined =
    rawHarness && profile
      ? {
          profile,
          loopsCaught: nonNegInt(rawHarness["loops_caught"]) ?? 0,
          rewinds: nonNegInt(rawHarness["rewinds"]) ?? 0,
          indentMasks: nonNegInt(rawHarness["indent_masks"]) ?? 0,
          closeNudges: nonNegInt(rawHarness["close_nudges"]) ?? 0,
          ...(steps !== undefined ? { steps } : {}),
          ...(typeof rawHarness["min_p_active"] === "boolean"
            ? { minPActive: rawHarness["min_p_active"] }
            : {}),
          ...(typeof rawHarness["close_peak_prob"] === "number"
            ? { closePeakProb: rawHarness["close_peak_prob"] }
            : {}),
          ...(typeof rawHarness["margin_ema"] === "number"
            ? { marginEma: rawHarness["margin_ema"] }
            : {}),
          ...(typeof rawHarness["gdn_min_rank"] === "number"
            ? { gdnMinRank: rawHarness["gdn_min_rank"] }
            : {}),
          ...(typeof rawHarness["gdn_osc_max"] === "number"
            ? { gdnOscMax: rawHarness["gdn_osc_max"] }
            : {})
        }
      : undefined

  return {
    ...(serverTokPerSec !== undefined ? { serverTokPerSec } : {}),
    ...(serverTtftMs !== undefined ? { serverTtftMs } : {}),
    ...(serverAvgAccept !== undefined ? { serverAvgAccept } : {}),
    ...(harness !== undefined ? { harness } : {})
  }
}

export function collectPartsText(parts: unknown, allowedTypes?: ReadonlySet<string>): string {
  if (!Array.isArray(parts)) return ""
  let out = ""
  for (const entry of parts) {
    const rec = asRecord(entry)
    if (!rec) continue
    const partType = nonEmptyString(rec["type"])
    if (allowedTypes && partType && !allowedTypes.has(partType)) continue
    const text = rec["text"]
    if (typeof text === "string" && text.length > 0) {
      out += text
    }
  }
  return out
}

const REASONING_SUMMARY_TYPES: ReadonlySet<string> = new Set(["summary_text"])
const REASONING_CONTENT_TYPES: ReadonlySet<string> = new Set(["reasoning_text", "text"])
export const OUTPUT_TEXT_TYPES: ReadonlySet<string> = new Set(["output_text", "text"])

export function extractReasoningItemText(item: Record<string, unknown>): string {
  const fromSummary = collectPartsText(item["summary"], REASONING_SUMMARY_TYPES)
  if (fromSummary.length > 0) return fromSummary
  const fromContent = collectPartsText(item["content"], REASONING_CONTENT_TYPES)
  if (fromContent.length > 0) return fromContent
  return typeof item["text"] === "string" ? item["text"] : ""
}

export function parseStreamErrorRecord(
  errObj: Record<string, unknown> | undefined,
  outerRec: Record<string, unknown>
): ResponsesParsedSseError {
  const errType =
    nonEmptyString(errObj?.["type"]) ??
    nonEmptyString(errObj?.["code"]) ??
    nonEmptyString(outerRec["error_type"])
  const rawCode = errObj?.["status"] ?? errObj?.["code"] ?? outerRec["status"] ?? outerRec["code"]
  const numericStatus =
    typeof rawCode === "number" && Number.isFinite(rawCode)
      ? Math.floor(rawCode)
      : typeof rawCode === "string" && /^\d{3}$/.test(rawCode)
        ? Number.parseInt(rawCode, 10)
        : errType === "overloaded_error"
          ? 529
          : undefined
  const errMessage =
    (typeof errObj?.["message"] === "string" && errObj["message"].trim()) ||
    (typeof outerRec["message"] === "string" && outerRec["message"].trim()) ||
    errType ||
    "Stream error"
  const overloaded =
    numericStatus === 529 ||
    numericStatus === 503 ||
    numericStatus === 429 ||
    errType === "overloaded_error" ||
    /overload|529|temporarily unavailable|server busy|capacity/i.test(errMessage)

  return {
    ...(errType !== undefined ? { type: errType } : {}),
    message: errMessage,
    ...(numericStatus !== undefined ? { status: numericStatus } : {}),
    overloaded
  }
}
