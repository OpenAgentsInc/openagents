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
} from "@openagentsinc/agent/psionic-engine/contracts.ts"
import { isCloudFeatureEnabled } from "../features.ts"
import {
  CloudEndpointBlockedError,
  assertLocalPsionicEndpointUrl,
  isForbiddenCloudEndpointUrl
} from "../runtime/localInferenceGuard.ts"
import type { ToolWireDefinition, WorkspaceToolParameters } from "../tools/workspaceTools.ts"
import type { ReasoningEffortProfile } from "./preferences.ts"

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

export interface ResponsesRequestPayload {
  readonly model: string
  readonly store: boolean
  readonly previous_response_id?: string | undefined
  readonly stream: boolean
  readonly include: readonly ["reasoning.encrypted_content"]
  readonly instructions?: string | undefined
  readonly input: ReadonlyArray<Record<string, unknown>>
  readonly tools?: ReadonlyArray<ResponsesWireTool> | undefined
  readonly tool_choice?: "auto" | "none" | "required" | undefined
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
const decodeUnknownJsonString = Schema.decodeUnknownOption(UnknownJsonFromString)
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

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function nonNegInt(value: unknown): number | undefined {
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
  effort: ReasoningEffortProfile | ResponsesReasoningEffort | "auto" | undefined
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
    if (
      typeof addProps !== "boolean" &&
      !isStrictCompatibleJsonSchema(addProps, depth + 1)
    ) {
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
  if (tool.kind === "custom") return false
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
  const propsRec =
    paramsRec["properties"] === undefined ? {} : asRecord(paramsRec["properties"])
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
  if (tool.kind === "custom" || tool.strict === false) return false
  if (options?.strictTools === false) return false
  if (options?.strictTools === true || tool.strict === true) {
    return isStrictEligibleToolDefinition(tool)
  }
  return false
}

export function isValidStructuralTagSpec(spec: StructuralTagSpec | undefined): spec is StructuralTagSpec {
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
  return tools.map((tool): ResponsesWireTool => {
    if (tool.kind === "custom") {
      return {
        type: "custom",
        name: tool.name,
        ...(tool.description && tool.description.length > 0 ? { description: tool.description } : {}),
        ...(tool.format ? { format: tool.format } : {})
      }
    }
    const emitStrict = shouldEmitToolStrictFlag(tool, options)
    return {
      type: "function",
      name: tool.name,
      description: tool.description ?? "",
      parameters: tool.parameters ?? { type: "object", properties: {}, required: [] },
      ...(emitStrict ? { strict: true } : {})
    }
  })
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
    if (tool.kind === "custom") {
      customToolNames.add(tool.name)
    }
  }

  const systemParts: Array<string> = []
  const input: Array<Record<string, unknown>> = []
  const customCallIds = new Set<string>()
  let reasoningSeq = 0
  let pendingToolImages: Array<{ readonly toolName: string; readonly image: ResponsesWireImageLike }> = []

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
            const labelPrefix = img.label && img.label.trim().length > 0 ? `${img.label.trim()} ` : ""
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
          summary: hasReasoningText
            ? [{ type: "summary_text", text: m.reasoningContent! }]
            : [],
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

export interface BuildResponsesRequestInput {
  readonly model: string
  readonly messages: ReadonlyArray<ResponsesWireMessageLike>
  readonly tools?: ReadonlyArray<ResponsesSerializableTool> | undefined
  readonly toolChoice?: "auto" | "none" | "required" | undefined
  readonly reasoningEffort?: ReasoningEffortProfile | ResponsesReasoningEffort | "auto" | undefined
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
          ...(options.toolChoice !== undefined ? { tool_choice: options.toolChoice } : {}),
          parallel_tool_calls: options.toolChoice === "none" ? false : true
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
    if (cachedDetails === undefined && numRetractions === undefined && cachedInputTokens === undefined) {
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

function extractPsionicTelemetry(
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
  const serverTtftMs =
    typeof rawTtft === "number" && Number.isFinite(rawTtft) ? rawTtft : undefined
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

function collectPartsText(parts: unknown, allowedTypes?: ReadonlySet<string>): string {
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
const OUTPUT_TEXT_TYPES: ReadonlySet<string> = new Set(["output_text", "text"])

function extractReasoningItemText(item: Record<string, unknown>): string {
  const fromSummary = collectPartsText(item["summary"], REASONING_SUMMARY_TYPES)
  if (fromSummary.length > 0) return fromSummary
  const fromContent = collectPartsText(item["content"], REASONING_CONTENT_TYPES)
  if (fromContent.length > 0) return fromContent
  return typeof item["text"] === "string" ? item["text"] : ""
}

function parseStreamErrorRecord(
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

interface TrackedResponsesToolCall {
  readonly slot: number
  itemId?: string | undefined
  outputIndex?: number | undefined
  callId: string
  name: string
  kind: ResponsesToolKind
  streamedRawArgs: string
  openedCustomJsonWrapper: boolean
  closed: boolean
}

export interface ResponsesSseStateMachine {
  push(rawData: string, sseEventType?: string): ResponsesParsedSseChunk | undefined
  parseJson(rawJson: unknown, sseEventType?: string): ResponsesParsedSseChunk | undefined
  hasCompletedItems(): boolean
  getResponseId(): string | undefined
}

export function createResponsesSseStateMachine(
  options: {
    readonly customToolNames?: ReadonlySet<string> | undefined
  } = {}
): ResponsesSseStateMachine {
  const customToolNames = options.customToolNames ?? new Set<string>()
  let nextSlot = 0
  const callsBySlot = new Map<number, TrackedResponsesToolCall>()
  const slotByItemId = new Map<string, number>()
  const slotByOutputIndex = new Map<number, number>()
  const slotByCallId = new Map<string, number>()
  let sawTextDeltas = false
  let sawReasoningDeltas = false
  let completedItemCount = 0
  let latestResponseId: string | undefined
  let latestReasoningItemId: string | undefined
  let latestEncryptedContent: string | undefined

  const lookupOrCreateCall = (input: {
    readonly itemId?: string | undefined
    readonly outputIndex?: number | undefined
    readonly callId?: string | undefined
    readonly name?: string | undefined
    readonly kind?: ResponsesToolKind | undefined
  }): TrackedResponsesToolCall => {
    let slot: number | undefined
    if (input.itemId !== undefined) slot = slotByItemId.get(input.itemId)
    if (slot === undefined && input.callId !== undefined) slot = slotByCallId.get(input.callId)
    if (slot === undefined && input.outputIndex !== undefined) {
      slot = slotByOutputIndex.get(input.outputIndex)
    }

    const inferredKind: ResponsesToolKind =
      input.kind ??
      (input.name && customToolNames.has(input.name) ? "custom" : "function")

    if (slot !== undefined) {
      const existing = callsBySlot.get(slot)!
      if (input.itemId) {
        existing.itemId = input.itemId
        slotByItemId.set(input.itemId, slot)
      }
      if (input.outputIndex !== undefined) {
        existing.outputIndex = input.outputIndex
        slotByOutputIndex.set(input.outputIndex, slot)
      }
      if (input.callId) {
        existing.callId = input.callId
        slotByCallId.set(input.callId, slot)
      }
      if (input.name) {
        existing.name = input.name
      }
      if (input.kind) {
        existing.kind = input.kind
      } else if (existing.name && customToolNames.has(existing.name)) {
        existing.kind = "custom"
      }
      return existing
    }

    const freshSlot = nextSlot
    nextSlot += 1
    const callId = input.callId ?? input.itemId ?? `call_${freshSlot}`
    const created: TrackedResponsesToolCall = {
      slot: freshSlot,
      itemId: input.itemId,
      outputIndex: input.outputIndex,
      callId,
      name: input.name ?? "",
      kind: inferredKind,
      streamedRawArgs: "",
      openedCustomJsonWrapper: false,
      closed: false
    }
    callsBySlot.set(freshSlot, created)
    if (input.itemId) slotByItemId.set(input.itemId, freshSlot)
    if (input.outputIndex !== undefined) slotByOutputIndex.set(input.outputIndex, freshSlot)
    slotByCallId.set(callId, freshSlot)
    return created
  }

  const finalizeFunctionCall = (
    call: TrackedResponsesToolCall,
    finalArgsRaw: string | undefined
  ): ResponsesParsedToolCallDelta => {
    const finalArgs =
      finalArgsRaw !== undefined
        ? finalArgsRaw
        : call.streamedRawArgs.length > 0
          ? call.streamedRawArgs
          : "{}"
    let argumentsDelta: string | undefined
    let argumentsReplace: string | undefined
    if (call.streamedRawArgs.length === 0) {
      const normalized = finalArgs.length > 0 ? finalArgs : "{}"
      call.streamedRawArgs = normalized
      argumentsDelta = normalized
    } else if (finalArgs.startsWith(call.streamedRawArgs)) {
      const rem = finalArgs.slice(call.streamedRawArgs.length)
      call.streamedRawArgs = finalArgs
      if (rem.length > 0) argumentsDelta = rem
    } else if (finalArgs.length > 0 && finalArgs !== call.streamedRawArgs) {
      call.streamedRawArgs = finalArgs
      argumentsReplace = finalArgs
    }
    call.closed = true
    return {
      index: call.slot,
      id: call.callId,
      ...(call.name ? { name: call.name } : {}),
      kind: "function",
      ...(argumentsDelta !== undefined ? { argumentsDelta } : {}),
      ...(argumentsReplace !== undefined ? { argumentsReplace } : {})
    }
  }

  const finalizeCustomCall = (
    call: TrackedResponsesToolCall,
    finalInputRaw: string | undefined
  ): ResponsesParsedToolCallDelta => {
    const finalInput = finalInputRaw !== undefined ? finalInputRaw : call.streamedRawArgs
    let argumentsDelta: string | undefined
    let argumentsReplace: string | undefined
    if (!call.openedCustomJsonWrapper) {
      call.openedCustomJsonWrapper = true
      call.streamedRawArgs = finalInput
      argumentsDelta = wrapCustomToolInputAsArgumentsJson(finalInput)
    } else if (finalInput.startsWith(call.streamedRawArgs)) {
      const rem = finalInput.slice(call.streamedRawArgs.length)
      call.streamedRawArgs = finalInput
      const escapedRem = JSON.stringify(rem).slice(1, -1)
      argumentsDelta = `${escapedRem}"}`
    } else {
      call.streamedRawArgs = finalInput
      argumentsReplace = wrapCustomToolInputAsArgumentsJson(finalInput)
    }
    call.closed = true
    return {
      index: call.slot,
      id: call.callId,
      ...(call.name ? { name: call.name } : {}),
      kind: "custom",
      ...(argumentsDelta !== undefined ? { argumentsDelta } : {}),
      ...(argumentsReplace !== undefined ? { argumentsReplace } : {})
    }
  }

  const parseJson = (rawJson: unknown, sseEventType?: string): ResponsesParsedSseChunk | undefined => {
    const rec = asRecord(rawJson)
    if (!rec) return undefined

    const eventType = nonEmptyString(rec["type"]) ?? nonEmptyString(sseEventType)

    if (eventType === "error" || (rec["error"] !== undefined && rec["error"] !== null && eventType !== "response.completed" && eventType !== "response.incomplete" && eventType !== "response.created" && eventType !== "response.in_progress")) {
      return {
        streamError: parseStreamErrorRecord(asRecord(rec["error"]), rec)
      }
    }

    if (eventType === "response.failed") {
      const resp = asRecord(rec["response"])
      const errObj = asRecord(resp?.["error"]) ?? asRecord(rec["error"])
      return {
        streamError: parseStreamErrorRecord(errObj, resp ?? rec),
        finishReason: "error",
        done: true
      }
    }

    if (
      eventType === "response.created" ||
      eventType === "response.in_progress" ||
      eventType === "response.queued"
    ) {
      const respObj = asRecord(rec["response"])
      const rid = nonEmptyString(respObj?.["id"]) ?? nonEmptyString(rec["response_id"])
      if (rid) latestResponseId = rid
      return undefined
    }

    if (eventType === "response.output_text.delta") {
      const delta = typeof rec["delta"] === "string" ? rec["delta"] : undefined
      if (!delta || delta.length === 0) return undefined
      sawTextDeltas = true
      return { delta }
    }

    if (eventType === "response.output_text.done") {
      completedItemCount += 1
      if (sawTextDeltas) return undefined
      const text = nonEmptyString(rec["text"])
      if (!text) return undefined
      sawTextDeltas = true
      return { delta: text }
    }

    if (
      eventType === "response.reasoning_summary_text.delta" ||
      eventType === "response.reasoning_text.delta"
    ) {
      const itemId = nonEmptyString(rec["item_id"])
      if (itemId) latestReasoningItemId = itemId
      const delta = typeof rec["delta"] === "string" ? rec["delta"] : undefined
      if (!delta || delta.length === 0) return undefined
      sawReasoningDeltas = true
      return {
        reasoningDelta: delta,
        ...(latestReasoningItemId ? { reasoningItemId: latestReasoningItemId } : {})
      }
    }

    if (
      eventType === "response.reasoning_summary_text.done" ||
      eventType === "response.reasoning_text.done"
    ) {
      const itemId = nonEmptyString(rec["item_id"])
      if (itemId) latestReasoningItemId = itemId
      if (sawReasoningDeltas) {
        return latestReasoningItemId ? { reasoningItemId: latestReasoningItemId } : undefined
      }
      const text = nonEmptyString(rec["text"])
      if (!text) return undefined
      sawReasoningDeltas = true
      return {
        reasoningDelta: text,
        ...(latestReasoningItemId ? { reasoningItemId: latestReasoningItemId } : {})
      }
    }

    if (eventType === "response.output_item.added") {
      const item = asRecord(rec["item"])
      if (!item) return undefined
      const outputIndex = nonNegInt(rec["output_index"])
      const itemType = nonEmptyString(item["type"])

      if (itemType === "reasoning") {
        const id = nonEmptyString(item["id"])
        const enc = nonEmptyString(item["encrypted_content"])
        if (id) latestReasoningItemId = id
        if (enc) latestEncryptedContent = enc
        if (!id && !enc) return undefined
        return {
          ...(id ? { reasoningItemId: id } : {}),
          ...(enc ? { reasoningEncryptedContent: enc } : {})
        }
      }

      if (itemType === "function_call" || itemType === "custom_tool_call") {
        const kind: ResponsesToolKind = itemType === "custom_tool_call" ? "custom" : "function"
        const call = lookupOrCreateCall({
          itemId: nonEmptyString(item["id"]),
          outputIndex,
          callId: nonEmptyString(item["call_id"]),
          name: nonEmptyString(item["name"]),
          kind
        })
        let argumentsDelta: string | undefined
        if (kind === "function") {
          const initArgs = nonEmptyString(item["arguments"])
          if (initArgs && call.streamedRawArgs.length === 0) {
            call.streamedRawArgs = initArgs
            argumentsDelta = initArgs
          }
        } else {
          const initInput = nonEmptyString(item["input"])
          if (initInput && !call.openedCustomJsonWrapper) {
            call.openedCustomJsonWrapper = true
            call.streamedRawArgs = initInput
            argumentsDelta = `{"input":${JSON.stringify(initInput).slice(0, -1)}`
          }
        }
        return {
          toolCallDeltas: [
            {
              index: call.slot,
              id: call.callId,
              ...(call.name ? { name: call.name } : {}),
              kind,
              ...(argumentsDelta !== undefined ? { argumentsDelta } : {})
            }
          ]
        }
      }
      return undefined
    }

    if (eventType === "response.function_call_arguments.delta") {
      const call = lookupOrCreateCall({
        itemId: nonEmptyString(rec["item_id"]),
        outputIndex: nonNegInt(rec["output_index"]),
        callId: nonEmptyString(rec["call_id"]),
        name: nonEmptyString(rec["name"]),
        kind: "function"
      })
      const deltaStr = typeof rec["delta"] === "string" ? rec["delta"] : ""
      if (deltaStr.length > 0) {
        call.streamedRawArgs += deltaStr
      }
      return {
        toolCallDeltas: [
          {
            index: call.slot,
            id: call.callId,
            ...(call.name ? { name: call.name } : {}),
            kind: "function",
            ...(deltaStr.length > 0 ? { argumentsDelta: deltaStr } : {})
          }
        ]
      }
    }

    if (eventType === "response.function_call_arguments.done") {
      completedItemCount += 1
      const call = lookupOrCreateCall({
        itemId: nonEmptyString(rec["item_id"]),
        outputIndex: nonNegInt(rec["output_index"]),
        callId: nonEmptyString(rec["call_id"]),
        name: nonEmptyString(rec["name"])
      })
      const wasClosed = call.closed
      if (wasClosed) return undefined
      const delta =
        call.kind === "custom"
          ? finalizeCustomCall(
              call,
              typeof rec["arguments"] === "string"
                ? extractCustomToolInput(rec["arguments"])
                : undefined
            )
          : finalizeFunctionCall(
              call,
              typeof rec["arguments"] === "string" ? rec["arguments"] : undefined
            )
      return {
        toolCallDeltas: [delta],
        toolCallBlockStoppedIndex: call.slot
      }
    }

    if (eventType === "response.custom_tool_call_input.delta") {
      const call = lookupOrCreateCall({
        itemId: nonEmptyString(rec["item_id"]),
        outputIndex: nonNegInt(rec["output_index"]),
        callId: nonEmptyString(rec["call_id"]),
        name: nonEmptyString(rec["name"]),
        kind: "custom"
      })
      const deltaStr = typeof rec["delta"] === "string" ? rec["delta"] : ""
      let argumentsDelta: string | undefined
      if (deltaStr.length > 0) {
        call.streamedRawArgs += deltaStr
        if (!call.openedCustomJsonWrapper) {
          call.openedCustomJsonWrapper = true
          argumentsDelta = `{"input":${JSON.stringify(deltaStr).slice(0, -1)}`
        } else {
          argumentsDelta = JSON.stringify(deltaStr).slice(1, -1)
        }
      }
      return {
        toolCallDeltas: [
          {
            index: call.slot,
            id: call.callId,
            ...(call.name ? { name: call.name } : {}),
            kind: "custom",
            ...(argumentsDelta !== undefined ? { argumentsDelta } : {})
          }
        ]
      }
    }

    if (eventType === "response.custom_tool_call_input.done") {
      completedItemCount += 1
      const call = lookupOrCreateCall({
        itemId: nonEmptyString(rec["item_id"]),
        outputIndex: nonNegInt(rec["output_index"]),
        callId: nonEmptyString(rec["call_id"]),
        name: nonEmptyString(rec["name"]),
        kind: "custom"
      })
      if (call.closed) return undefined
      const delta = finalizeCustomCall(
        call,
        typeof rec["input"] === "string" ? rec["input"] : undefined
      )
      return {
        toolCallDeltas: [delta],
        toolCallBlockStoppedIndex: call.slot
      }
    }

    if (eventType === "response.output_item.done") {
      completedItemCount += 1
      const item = asRecord(rec["item"])
      if (!item) return undefined
      const outputIndex = nonNegInt(rec["output_index"])
      const itemType = nonEmptyString(item["type"])

      if (itemType === "reasoning") {
        const id = nonEmptyString(item["id"])
        const enc = nonEmptyString(item["encrypted_content"])
        if (id) latestReasoningItemId = id
        if (enc) latestEncryptedContent = enc
        let reasoningDelta: string | undefined
        if (!sawReasoningDeltas) {
          const fullReasoning = extractReasoningItemText(item)
          if (fullReasoning.length > 0) {
            sawReasoningDeltas = true
            reasoningDelta = fullReasoning
          }
        }
        if (!id && !enc && !reasoningDelta) return undefined
        return {
          ...(reasoningDelta ? { reasoningDelta } : {}),
          ...(latestReasoningItemId ? { reasoningItemId: latestReasoningItemId } : {}),
          ...(latestEncryptedContent ? { reasoningEncryptedContent: latestEncryptedContent } : {})
        }
      }

      if (itemType === "message") {
        if (sawTextDeltas) return undefined
        const fullText = collectPartsText(item["content"], OUTPUT_TEXT_TYPES)
        if (fullText.length === 0) return undefined
        sawTextDeltas = true
        return { delta: fullText }
      }

      if (itemType === "function_call" || itemType === "custom_tool_call") {
        const kind: ResponsesToolKind = itemType === "custom_tool_call" ? "custom" : "function"
        const call = lookupOrCreateCall({
          itemId: nonEmptyString(item["id"]),
          outputIndex,
          callId: nonEmptyString(item["call_id"]),
          name: nonEmptyString(item["name"]),
          kind
        })
        if (call.closed) return undefined
        const delta =
          kind === "custom"
            ? finalizeCustomCall(
                call,
                typeof item["input"] === "string" ? item["input"] : undefined
              )
            : finalizeFunctionCall(
                call,
                typeof item["arguments"] === "string" ? item["arguments"] : undefined
              )
        return {
          toolCallDeltas: [delta],
          toolCallBlockStoppedIndex: call.slot
        }
      }

      return undefined
    }

    if (eventType === "response.completed" || eventType === "response.incomplete") {
      const resp = asRecord(rec["response"]) ?? rec
      const metaInfo = asRecord(resp["meta_info"]) ?? asRecord(rec["meta_info"])
      const usage = extractUsageWithCacheTelemetry(resp["usage"] ?? rec["usage"], metaInfo)
      const telemetry = extractPsionicTelemetry(rec, resp)

      let fallbackDelta = ""
      let fallbackReasoning = ""
      const pendingDeltas: Array<ResponsesParsedToolCallDelta> = []
      const stoppedSlots: Array<number> = []

      if (Array.isArray(resp["output"])) {
        for (let idx = 0; idx < resp["output"].length; idx += 1) {
          const item = asRecord(resp["output"][idx])
          if (!item) continue
          const itemType = nonEmptyString(item["type"])
          if (itemType === "reasoning") {
            const id = nonEmptyString(item["id"])
            const enc = nonEmptyString(item["encrypted_content"])
            if (id) latestReasoningItemId = id
            if (enc) latestEncryptedContent = enc
            if (!sawReasoningDeltas) {
              const rText = extractReasoningItemText(item)
              if (rText.length > 0) fallbackReasoning += rText
            }
          } else if (itemType === "message" && !sawTextDeltas) {
            const mText = collectPartsText(item["content"], OUTPUT_TEXT_TYPES)
            if (mText.length > 0) fallbackDelta += mText
          } else if (itemType === "function_call" || itemType === "custom_tool_call") {
            const kind: ResponsesToolKind = itemType === "custom_tool_call" ? "custom" : "function"
            const call = lookupOrCreateCall({
              itemId: nonEmptyString(item["id"]),
              outputIndex: idx,
              callId: nonEmptyString(item["call_id"]),
              name: nonEmptyString(item["name"]),
              kind
            })
            if (!call.closed) {
              const d =
                kind === "custom"
                  ? finalizeCustomCall(
                      call,
                      typeof item["input"] === "string" ? item["input"] : undefined
                    )
                  : finalizeFunctionCall(
                      call,
                      typeof item["arguments"] === "string" ? item["arguments"] : undefined
                    )
              pendingDeltas.push(d)
              stoppedSlots.push(call.slot)
            }
          }
        }
      }

      // Close any unclosed open calls before marking the stream done
      for (const call of callsBySlot.values()) {
        if (!call.closed) {
          const d =
            call.kind === "custom"
              ? finalizeCustomCall(call, undefined)
              : finalizeFunctionCall(call, undefined)
          pendingDeltas.push(d)
          stoppedSlots.push(call.slot)
        }
      }

      if (fallbackReasoning.length > 0) sawReasoningDeltas = true
      if (fallbackDelta.length > 0) sawTextDeltas = true

      const respId = nonEmptyString(resp["id"])
      if (respId) latestResponseId = respId
      const respStatus = nonEmptyString(resp["status"])
      const stopDetail = nonEmptyString(resp["stop_detail"]) ?? nonEmptyString(rec["stop_detail"])
      const finishReason =
        eventType === "response.incomplete" || respStatus === "incomplete"
          ? "length"
          : callsBySlot.size > 0
            ? "tool_calls"
            : "stop"

      return {
        ...(latestResponseId ? { responseId: latestResponseId } : {}),
        ...(fallbackDelta.length > 0 ? { delta: fallbackDelta } : {}),
        ...(fallbackReasoning.length > 0 ? { reasoningDelta: fallbackReasoning } : {}),
        ...(latestReasoningItemId ? { reasoningItemId: latestReasoningItemId } : {}),
        ...(latestEncryptedContent ? { reasoningEncryptedContent: latestEncryptedContent } : {}),
        ...(pendingDeltas.length > 0 ? { toolCallDeltas: pendingDeltas } : {}),
        ...(stoppedSlots.length > 0
          ? {
              toolCallBlockStoppedIndex: stoppedSlots[0],
              ...(stoppedSlots.length > 1
                ? { additionalStoppedToolIndices: stoppedSlots.slice(1) }
                : {})
            }
          : {}),
        ...(usage !== undefined ? { usage } : {}),
        ...telemetry,
        finishReason,
        ...(stopDetail !== undefined ? { stopDetail } : {}),
        done: true
      }
    }

    return undefined
  }

  return {
    push(rawData: string, sseEventType?: string): ResponsesParsedSseChunk | undefined {
      const trimmed = rawData.trim()
      if (trimmed.length === 0) return undefined
      if (trimmed === "[DONE]") return { done: true }
      const decoded = decodeUnknownJsonString(trimmed)
      if (Option.isNone(decoded)) return undefined
      return parseJson(decoded.value, sseEventType)
    },
    parseJson,
    hasCompletedItems(): boolean {
      return completedItemCount > 0
    },
    getResponseId(): string | undefined {
      return latestResponseId
    }
  }
}

export function parseResponsesSsePayload(
  rawJson: unknown,
  sseEventType?: string
): ResponsesParsedSseChunk | undefined {
  return createResponsesSseStateMachine().parseJson(rawJson, sseEventType)
}

export function parseResponsesNonStreamingPayload(
  rec: Record<string, unknown>,
  tools?: ReadonlyArray<ToolWireDefinition> | undefined
): ResponsesNonStreamingParsedResult | undefined {
  const resp = asRecord(rec["response"]) ?? rec
  if (resp["object"] !== "response" && !Array.isArray(resp["output"])) {
    return undefined
  }

  const customToolNames = new Set<string>()
  for (const tool of tools ?? []) {
    if (tool.kind === "custom") customToolNames.add(tool.name)
  }

  let text = ""
  let reasoning = ""
  let reasoningItemId: string | undefined
  let reasoningEncryptedContent: string | undefined
  const toolCalls: Array<{
    readonly id: string
    readonly name: string
    readonly arguments: string
    readonly kind?: ResponsesToolKind | undefined
  }> = []

  if (Array.isArray(resp["output"])) {
    for (let i = 0; i < resp["output"].length; i += 1) {
      const item = asRecord(resp["output"][i])
      if (!item) continue
      const itemType = nonEmptyString(item["type"])
      if (itemType === "reasoning") {
        const id = nonEmptyString(item["id"])
        const enc = nonEmptyString(item["encrypted_content"])
        if (id) reasoningItemId = id
        if (enc) reasoningEncryptedContent = enc
        const rText = extractReasoningItemText(item)
        if (rText.length > 0) {
          reasoning = reasoning.length > 0 ? `${reasoning}\n${rText}` : rText
        }
      } else if (itemType === "message") {
        const mText = collectPartsText(item["content"], OUTPUT_TEXT_TYPES)
        if (mText.length > 0) {
          text = text.length > 0 ? `${text}\n\n${mText}` : mText
        }
      } else if (itemType === "function_call") {
        const name = nonEmptyString(item["name"])
        if (!name) continue
        const callId =
          nonEmptyString(item["call_id"]) ?? nonEmptyString(item["id"]) ?? `call_${toolCalls.length}`
        const args = nonEmptyString(item["arguments"]) ?? "{}"
        const isCustom = customToolNames.has(name)
        toolCalls.push({
          id: callId,
          name,
          arguments: isCustom ? wrapCustomToolInputAsArgumentsJson(extractCustomToolInput(args)) : args,
          kind: isCustom ? "custom" : "function"
        })
      } else if (itemType === "custom_tool_call") {
        const name = nonEmptyString(item["name"])
        if (!name) continue
        const callId =
          nonEmptyString(item["call_id"]) ?? nonEmptyString(item["id"]) ?? `call_${toolCalls.length}`
        const rawInput = typeof item["input"] === "string" ? item["input"] : ""
        toolCalls.push({
          id: callId,
          name,
          arguments: wrapCustomToolInputAsArgumentsJson(rawInput),
          kind: "custom"
        })
      }
    }
  }

  if (text.length === 0 && typeof resp["output_text"] === "string" && resp["output_text"].length > 0) {
    text = resp["output_text"]
  }

  // `qwen4-serve.c` non-streaming `/v1/responses` emits top-level `tool_calls` array
  if (toolCalls.length === 0 && Array.isArray(resp["tool_calls"])) {
    for (let i = 0; i < resp["tool_calls"].length; i += 1) {
      const tc = asRecord(resp["tool_calls"][i])
      if (!tc) continue
      const fn = asRecord(tc["function"])
      const name = nonEmptyString(fn?.["name"]) ?? nonEmptyString(tc["name"])
      if (!name) continue
      const id = nonEmptyString(tc["id"]) ?? nonEmptyString(tc["call_id"]) ?? `call_${i}`
      const args = nonEmptyString(fn?.["arguments"]) ?? nonEmptyString(tc["arguments"]) ?? "{}"
      const isCustom = customToolNames.has(name)
      toolCalls.push({
        id,
        name,
        arguments: isCustom ? wrapCustomToolInputAsArgumentsJson(extractCustomToolInput(args)) : args,
        kind: isCustom ? "custom" : "function"
      })
    }
  }

  const responseId = nonEmptyString(resp["id"])
  const metaInfo = asRecord(resp["meta_info"]) ?? asRecord(rec["meta_info"])
  const usage = extractUsageWithCacheTelemetry(resp["usage"] ?? rec["usage"], metaInfo)
  const telemetry = extractPsionicTelemetry(rec, resp)
  const status = nonEmptyString(resp["status"])
  const stopDetail = nonEmptyString(resp["stop_detail"]) ?? nonEmptyString(rec["stop_detail"])
  const finishReason =
    status === "incomplete"
      ? "length"
      : status === "failed"
        ? "error"
        : toolCalls.length > 0
          ? "tool_calls"
          : "stop"

  return {
    ...(responseId !== undefined ? { responseId } : {}),
    text,
    reasoning,
    ...(reasoningEncryptedContent !== undefined ? { reasoningEncryptedContent } : {}),
    ...(reasoningItemId !== undefined ? { reasoningItemId } : {}),
    toolCalls,
    ...(usage !== undefined ? { usage } : {}),
    ...telemetry,
    finishReason,
    ...(stopDetail !== undefined ? { stopDetail } : {})
  }
}

export function extractServerInfoSummary(rawJson: unknown): ProbedServerInfoSummary | undefined {
  const rec = asRecord(rawJson)
  if (!rec) return undefined

  const defaultGen = asRecord(rec["default_generation_settings"])
  const capacities = asRecord(rec["capacities"])
  const rawCaps = asRecord(rec["capabilities"])
  const modelLoad = asRecord(rec["model_load"])

  const candidateCtxValues = [
    rec["max_ctx"],
    rec["maxCtx"],
    rec["max_ctx_tokens"],
    rec["context_length"],
    rec["max_context_length"],
    rec["max_model_len"],
    rec["n_ctx"],
    rec["max_seq"],
    rec["max_total_tokens"],
    capacities?.["max_ctx"],
    defaultGen?.["max_ctx"],
    defaultGen?.["n_ctx"],
    modelLoad?.["context_length"]
  ]

  let contextLimit: number | undefined
  for (const val of candidateCtxValues) {
    if (typeof val === "number" && Number.isFinite(val) && val >= 2_048) {
      contextLimit = Math.floor(val)
      break
    }
  }

  const rawSlots =
    rec["max_slots"] ??
    rec["total_slots"] ??
    rec["maxSlots"] ??
    capacities?.["max_slots"]
  const maxSlots =
    typeof rawSlots === "number" && Number.isFinite(rawSlots) && rawSlots >= 1
      ? Math.floor(rawSlots)
      : undefined

  const modelId = nonEmptyString(rec["model_id"]) ?? nonEmptyString(rec["model"])
  const activeBackend = nonEmptyString(rec["active_backend"]) ?? nonEmptyString(rec["backend"])
  const zdr = typeof rec["zdr"] === "boolean" ? rec["zdr"] : undefined
  const rawWireVersions = Array.isArray(rec["psionic_wire_versions"])
    ? rec["psionic_wire_versions"].filter(
        (v): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1
      )
    : undefined
  const psionicWireVersions =
    rawWireVersions && rawWireVersions.length > 0 ? rawWireVersions : undefined
  const psionicWireV2 =
    psionicWireVersions !== undefined
      ? psionicWireVersions.includes(2)
      : typeof rawCaps?.["psionic_wire_v2"] === "boolean"
        ? rawCaps["psionic_wire_v2"]
        : undefined

  const strictTools =
    typeof rawCaps?.["strict_tools"] === "boolean" ? rawCaps["strict_tools"] : undefined
  const structuralTag =
    typeof rawCaps?.["structural_tag"] === "boolean" ? rawCaps["structural_tag"] : undefined
  const externalCorpus =
    typeof rawCaps?.["external_corpus"] === "boolean" ? rawCaps["external_corpus"] : undefined
  const maxNewTokensZero =
    typeof rawCaps?.["max_new_tokens_zero"] === "boolean"
      ? rawCaps["max_new_tokens_zero"]
      : undefined
  const responsesApi =
    typeof rawCaps?.["responses_api"] === "boolean" ? rawCaps["responses_api"] : undefined
  const rawResponsesStore =
    typeof rawCaps?.["responses_store"] === "boolean"
      ? rawCaps["responses_store"]
      : typeof rec["responses_store"] === "boolean"
        ? rec["responses_store"]
        : undefined
  const responsesStore =
    rawResponsesStore !== undefined ? (zdr === true ? false : rawResponsesStore) : undefined
  const rawResponsesCompact =
    typeof rawCaps?.["responses_compact"] === "boolean"
      ? rawCaps["responses_compact"]
      : typeof rec["responses_compact"] === "boolean"
        ? rec["responses_compact"]
        : undefined
  const responsesCompact =
    rawResponsesCompact !== undefined ? (zdr === true ? false : rawResponsesCompact) : undefined
  const healthGenerate =
    typeof rawCaps?.["health_generate"] === "boolean" ? rawCaps["health_generate"] : undefined
  const tieredCacheTelemetry =
    typeof rawCaps?.["tiered_cache_telemetry"] === "boolean"
      ? rawCaps["tiered_cache_telemetry"]
      : undefined
  const vision =
    typeof rawCaps?.["vision"] === "boolean"
      ? rawCaps["vision"]
      : typeof rec["vision_ready"] === "boolean"
        ? rec["vision_ready"]
        : undefined
  const speculativeDecoding =
    typeof rawCaps?.["speculative_decoding"] === "boolean"
      ? rawCaps["speculative_decoding"]
      : typeof rec["dflash_ready"] === "boolean" || typeof rec["mtp_ready"] === "boolean"
        ? rec["dflash_ready"] === true || rec["mtp_ready"] === true
        : undefined

  const hasAnyCapability =
    strictTools !== undefined ||
    structuralTag !== undefined ||
    externalCorpus !== undefined ||
    maxNewTokensZero !== undefined ||
    responsesApi !== undefined ||
    responsesStore !== undefined ||
    responsesCompact !== undefined ||
    healthGenerate !== undefined ||
    tieredCacheTelemetry !== undefined ||
    vision !== undefined ||
    speculativeDecoding !== undefined ||
    psionicWireV2 !== undefined

  const capabilities: ProbedEndpointCapabilities | undefined = hasAnyCapability
    ? {
        ...(strictTools !== undefined ? { strictTools } : {}),
        ...(structuralTag !== undefined ? { structuralTag } : {}),
        ...(externalCorpus !== undefined ? { externalCorpus } : {}),
        ...(maxNewTokensZero !== undefined ? { maxNewTokensZero } : {}),
        ...(responsesApi !== undefined ? { responsesApi } : {}),
        ...(responsesStore !== undefined ? { responsesStore } : {}),
        ...(responsesCompact !== undefined ? { responsesCompact } : {}),
        ...(healthGenerate !== undefined ? { healthGenerate } : {}),
        ...(tieredCacheTelemetry !== undefined ? { tieredCacheTelemetry } : {}),
        ...(vision !== undefined ? { vision } : {}),
        ...(speculativeDecoding !== undefined ? { speculativeDecoding } : {}),
        ...(psionicWireV2 !== undefined ? { psionicWireV2 } : {})
      }
    : undefined

  if (
    modelId === undefined &&
    contextLimit === undefined &&
    maxSlots === undefined &&
    activeBackend === undefined &&
    zdr === undefined &&
    psionicWireVersions === undefined &&
    capabilities === undefined
  ) {
    return undefined
  }

  return {
    ...(modelId !== undefined ? { modelId } : {}),
    ...(contextLimit !== undefined ? { contextLimit } : {}),
    ...(maxSlots !== undefined ? { maxSlots } : {}),
    ...(activeBackend !== undefined ? { activeBackend } : {}),
    ...(zdr !== undefined ? { zdr } : {}),
    ...(psionicWireVersions !== undefined ? { psionicWireVersions } : {}),
    ...(capabilities !== undefined ? { capabilities } : {})
  }
}

export function buildServerInfoCandidateUrls(baseUrl: string): ReadonlyArray<string> {
  const clean = baseUrl.trim().replace(/\/+$/, "")
  const strippedV1 = clean.replace(/\/v1$/i, "")
  let origin: string | undefined
  try {
    origin = new URL(clean).origin
  } catch {
    origin = undefined
  }
  const roots = Array.from(
    new Set([strippedV1, ...(origin ? [origin] : [])].filter((u) => u.length > 0))
  )
  const candidates: Array<string> = []
  for (const root of roots) {
    candidates.push(`${root}/server_info`)
  }
  for (const root of roots) {
    candidates.push(`${root}/props`)
  }
  return candidates
}

const MAX_RESPONSES_SERVER_INFO_CACHE = 64
const cachedResponsesServerInfoByKey = new Map<string, ProbedServerInfoSummary>()

function normalizeResponsesServerInfoKey(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, "").replace(/\/v1$/i, "")
  try {
    return new URL(clean).origin.toLowerCase()
  } catch {
    return clean.toLowerCase()
  }
}

export function getCachedResponsesServerInfoSummary(
  baseUrl: string
): ProbedServerInfoSummary | undefined {
  return cachedResponsesServerInfoByKey.get(normalizeResponsesServerInfoKey(baseUrl))
}

export function clearResponsesServerInfoCache(): void {
  cachedResponsesServerInfoByKey.clear()
}

export function isResponsesPreviousNotFoundError(status: number, bodyText: string): boolean {
  if (status !== 404) return false
  const trimmed = bodyText.trim()
  if (trimmed.length === 0) return true
  if (/unknown route/i.test(trimmed)) return false
  return /response_not_found|previous_response_id|not[_\s-]?found|no such response|unknown response/i.test(
    trimmed
  )
}

export async function probeServerInfoEndpoints(
  baseUrl: string,
  options: {
    readonly apiKey?: string | undefined
    readonly extraHeaders?: Readonly<Record<string, string>> | undefined
    readonly fetchImpl?: typeof fetch | undefined
    readonly timeoutMs?: number | undefined
    readonly enforceLocalOnly?: boolean | undefined
  } = {}
): Promise<ProbedServerInfoSummary | undefined> {
  const enforceLocalOnly = options.enforceLocalOnly ?? !isCloudFeatureEnabled()
  const trimmedBaseUrl = baseUrl.trim()
  if (trimmedBaseUrl.length === 0) return undefined

  assertLocalPsionicEndpointUrl(trimmedBaseUrl, {
    context: "server_info discovery",
    enforceLocalOnly
  })
  if (isForbiddenCloudEndpointUrl(trimmedBaseUrl)) {
    if (enforceLocalOnly) {
      throw new CloudEndpointBlockedError(trimmedBaseUrl, "forbidden-cloud-host")
    }
    return undefined
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 1000
  const candidates = buildServerInfoCandidateUrls(trimmedBaseUrl)
  if (candidates.length === 0) return undefined

  for (const candidateUrl of candidates) {
    assertLocalPsionicEndpointUrl(candidateUrl, {
      context: "server_info discovery",
      enforceLocalOnly
    })
    if (isForbiddenCloudEndpointUrl(candidateUrl)) {
      if (enforceLocalOnly) {
        throw new CloudEndpointBlockedError(candidateUrl, "forbidden-cloud-host")
      }
      return undefined
    }
  }

  const headers = new Headers({ accept: "application/json" })
  if (options.extraHeaders) {
    for (const [k, v] of Object.entries(options.extraHeaders)) {
      headers.set(k, v)
    }
  }
  if (options.apiKey) {
    headers.set("authorization", `Bearer ${options.apiKey}`)
  }

  for (const url of candidates) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetchImpl(url, {
        method: "GET",
        headers,
        signal: controller.signal
      })
      if (!response.ok) continue
      const parsed = extractServerInfoSummary(await response.json())
      if (parsed) {
        const cacheKey = normalizeResponsesServerInfoKey(baseUrl)
        if (cachedResponsesServerInfoByKey.has(cacheKey)) {
          cachedResponsesServerInfoByKey.delete(cacheKey)
        }
        cachedResponsesServerInfoByKey.set(cacheKey, parsed)
        while (cachedResponsesServerInfoByKey.size > MAX_RESPONSES_SERVER_INFO_CACHE) {
          const oldest = cachedResponsesServerInfoByKey.keys().next().value
          if (oldest === undefined) break
          cachedResponsesServerInfoByKey.delete(oldest)
        }
        return parsed
      }
    } catch (err) {
      if (err instanceof CloudEndpointBlockedError) throw err
    } finally {
      clearTimeout(timer)
    }
  }

  return undefined
}
