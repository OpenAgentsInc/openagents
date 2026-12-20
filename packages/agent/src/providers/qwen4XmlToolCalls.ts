// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14338)
/**
 * Quarantined compatibility-fallback Qwen4 `<tool_call>` XML / JSON facade (`#14338`, `#14914`, `#14957`).
 *
 * Retained strictly for third-party non-Psionic OpenAI-compatible servers or legacy `v1` responses
 * where `X-Psionic-Wire: v2` is absent (`isPsionicQwen4WireV2Response(res) === false`).
 * When `X-Psionic-Wire: v2` is negotiated, `PsionicEngine` and `psionic-code` bypass this module
 * completely (`0` client XML/regex scans) and consume token-ID-authenticated `: oa-decoder` frames.
 *
 * NOTE: Every runtime export is declared as a thin delegating `export function ...` wrapper
 * (never bare `export { ... } from` live bindings) so `vi.spyOn(qwen4XmlToolCalls, ...)` remains
 * configurable in Vitest ESM suites.
 */
import {
  isPsionicQwen4WireV2Response as isPsionicQwen4WireV2ResponseImpl,
  parsePsionicQwen4SseStatusLine as parsePsionicQwen4SseStatusLineImpl,
  type PsionicQwen4SseStatus
} from "./qwen4SseStatus.ts"
import {
  normalizePsionicQwen4ChatCompletionPayloadImpl,
  parsePsionicQwen4XmlToolCallsImpl,
  wrapPsionicQwen4ResponseForToolCallsImpl
} from "./qwen4XmlBatchFallback.ts"
import {
  coerceQwen4XmlParameterValueImpl,
  decodeQwen4XmlEntitiesImpl,
  extractQwen4ToolParamTypesImpl,
  QWEN4_XML_PROSE_DOMINANCE_MAX_RATIO,
  stripTrailingOrphanQwen4ThinkCloseImpl,
  type ParsedQwen4XmlToolCall,
  type ParseQwen4XmlToolCallsResult,
  type ProtectedSpan,
  type Qwen4ParamPrimitiveType,
  type Qwen4ToolParamSchemaMap
} from "./qwen4XmlEntityAndCoerce.ts"
import {
  createQwen4XmlToolCallStreamNormalizerImpl,
  type Qwen4XmlToolCallStreamDrainResult,
  type Qwen4XmlToolCallStreamNormalizer
} from "./qwen4XmlStreamFallback.ts"

export {
  QWEN4_XML_PROSE_DOMINANCE_MAX_RATIO,
  type ParsedQwen4XmlToolCall,
  type ParseQwen4XmlToolCallsResult,
  type PsionicQwen4SseStatus,
  type Qwen4ParamPrimitiveType,
  type Qwen4ToolParamSchemaMap,
  type Qwen4XmlToolCallStreamDrainResult,
  type Qwen4XmlToolCallStreamNormalizer
}

export function decodeQwen4XmlEntities(value: string): string {
  return decodeQwen4XmlEntitiesImpl(value)
}

export function extractQwen4ToolParamTypes(rawTools: unknown): Qwen4ToolParamSchemaMap {
  return extractQwen4ToolParamTypesImpl(rawTools)
}

export function coerceQwen4XmlParameterValue(
  rawValue: string,
  expectedType?: Qwen4ParamPrimitiveType | undefined
): unknown {
  return coerceQwen4XmlParameterValueImpl(rawValue, expectedType)
}

export function stripTrailingOrphanQwen4ThinkClose(
  text: string,
  precomputedSpans?: ReadonlyArray<ProtectedSpan> | undefined
): string {
  return stripTrailingOrphanQwen4ThinkCloseImpl(text, precomputedSpans)
}

export function parsePsionicQwen4XmlToolCalls(
  rawContent: string,
  toolParamTypes?: Qwen4ToolParamSchemaMap | undefined,
  startIndex = 0
): ParseQwen4XmlToolCallsResult {
  return parsePsionicQwen4XmlToolCallsImpl(rawContent, toolParamTypes, startIndex)
}

export function normalizePsionicQwen4ChatCompletionPayload(
  payload: Record<string, unknown>,
  toolParamTypes?: Qwen4ToolParamSchemaMap | undefined
): { readonly payload: Record<string, unknown>; readonly mutated: boolean } {
  return normalizePsionicQwen4ChatCompletionPayloadImpl(payload, toolParamTypes)
}

export function createQwen4XmlToolCallStreamNormalizer(
  toolParamTypes?: Qwen4ToolParamSchemaMap | undefined
): Qwen4XmlToolCallStreamNormalizer {
  return createQwen4XmlToolCallStreamNormalizerImpl(
    toolParamTypes,
    parsePsionicQwen4XmlToolCallsImpl
  )
}

export function isPsionicQwen4WireV2Response(response: Pick<Response, "headers">): boolean {
  return isPsionicQwen4WireV2ResponseImpl(response)
}

export function parsePsionicQwen4SseStatusLine(line: string): PsionicQwen4SseStatus | null {
  return parsePsionicQwen4SseStatusLineImpl(line)
}

export function wrapPsionicQwen4ResponseForToolCalls(
  response: Response,
  opts?: {
    readonly toolParamTypes?: Qwen4ToolParamSchemaMap | undefined
    readonly onStatus?: ((status: PsionicQwen4SseStatus) => void) | undefined
  }
): Response {
  return wrapPsionicQwen4ResponseForToolCallsImpl(response, opts)
}
