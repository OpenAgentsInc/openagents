/**
 * Pure OpenAI `/v1/chat/completions` & `/v1/responses` wire serializers, `#14824` / `#14957`
 * `tools[].strict` + `structural_tag` constrained-decoding helpers, `/server_info` capability
 * cache, `<think>` tag splitter, and usage extractor for `LocalPsionicProviderLayer`.
 *
 * Pure local core — zero cloud URLs, hosted auth, or third-party provider literals.
 */
import * as Effect from "effect/Effect"
import { isStrictLoopbackUrl } from "../../protocol/loopback.ts"
import type { EngineCachedTokensDetails, EngineChatMessage, EngineUsage } from "../contracts.ts"
import type { EngineInferenceStreamRequest } from "../SessionRunner.ts"

export interface LocalStructuralTagStructure {
  readonly begin: string
  readonly schema: Readonly<Record<string, unknown>>
  readonly end: string
}

export interface LocalStructuralTagSpec {
  readonly type: "structural_tag"
  readonly structures: ReadonlyArray<LocalStructuralTagStructure>
  readonly triggers: ReadonlyArray<string>
}

export interface LocalPsionicServerCapabilities {
  readonly strictTools?: boolean | undefined
  readonly structuralTag?: boolean | undefined
  readonly psionicWireVersions?: ReadonlyArray<number> | undefined
}

export interface LocalPsionicInferenceStreamRequest extends EngineInferenceStreamRequest {
  readonly structuralTag?: LocalStructuralTagSpec | undefined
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
const MAX_CAPABILITY_CACHE_ENTRIES = 64

const serverCapabilitiesCache = new Map<string, LocalPsionicServerCapabilities>()
const rejectedStrictToolsEndpoints = new Set<string>()

function asPlainRecord(val: unknown): Record<string, unknown> | undefined {
  if (typeof val !== "object" || val === null || Array.isArray(val)) return undefined
  return val as Record<string, unknown>
}

export function normalizeLocalPsionicCapabilityKey(baseUrl: string): string {
  return baseUrl
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/v1\/(?:chat\/completions|responses|prefix\/prewarm)$/i, "")
    .replace(/\/v1$/i, "")
    .toLowerCase()
}

export function setCachedLocalPsionicServerCapabilities(
  baseUrl: string,
  capabilities: LocalPsionicServerCapabilities
): void {
  const key = normalizeLocalPsionicCapabilityKey(baseUrl)
  if (!key) return
  if (serverCapabilitiesCache.has(key)) {
    serverCapabilitiesCache.delete(key)
  }
  serverCapabilitiesCache.set(key, capabilities)
  while (serverCapabilitiesCache.size > MAX_CAPABILITY_CACHE_ENTRIES) {
    const oldest = serverCapabilitiesCache.keys().next().value
    if (oldest === undefined) break
    serverCapabilitiesCache.delete(oldest)
  }
}

export function getCachedLocalPsionicServerCapabilities(
  baseUrl: string
): LocalPsionicServerCapabilities | undefined {
  return serverCapabilitiesCache.get(normalizeLocalPsionicCapabilityKey(baseUrl))
}

export function markLocalStrictToolsUnsupported(baseUrl: string): void {
  const key = normalizeLocalPsionicCapabilityKey(baseUrl)
  if (!key) return
  if (rejectedStrictToolsEndpoints.has(key)) {
    rejectedStrictToolsEndpoints.delete(key)
  }
  rejectedStrictToolsEndpoints.add(key)
  while (rejectedStrictToolsEndpoints.size > MAX_CAPABILITY_CACHE_ENTRIES) {
    const oldest = rejectedStrictToolsEndpoints.keys().next().value
    if (oldest === undefined) break
    rejectedStrictToolsEndpoints.delete(oldest)
  }
}

export function isLocalStrictToolsRejected(baseUrl: string): boolean {
  return rejectedStrictToolsEndpoints.has(normalizeLocalPsionicCapabilityKey(baseUrl))
}

export function clearLocalPsionicCapabilityCachesForTests(): void {
  serverCapabilitiesCache.clear()
  rejectedStrictToolsEndpoints.clear()
}

export function parseLocalStrictToolsEnvOverride(
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean | undefined {
  const raw = (env["PSIONIC_STRICT_TOOLS"] ?? env["OA_PSIONIC_STRICT_TOOLS"])?.trim().toLowerCase()
  if (!raw) return undefined
  if (raw === "0" || raw === "false" || raw === "off" || raw === "no") return false
  if (raw === "1" || raw === "true" || raw === "on" || raw === "yes") return true
  return undefined
}

export function isStrictOrStructuralTagHttp400(errorText: string): boolean {
  const lower = errorText.toLowerCase()
  return (
    lower.includes("strict") ||
    lower.includes("structural_tag") ||
    lower.includes("q4tooltag") ||
    lower.includes("parameter schema")
  )
}

export function extractCapabilitiesFromServerInfoBody(
  body: unknown
): LocalPsionicServerCapabilities | undefined {
  const rec = asPlainRecord(body)
  if (!rec) return undefined
  const capsRec = asPlainRecord(rec["capabilities"])
  const strictTools =
    typeof capsRec?.["strict_tools"] === "boolean"
      ? capsRec["strict_tools"]
      : typeof rec["strict_tools"] === "boolean"
        ? rec["strict_tools"]
        : undefined
  const structuralTag =
    typeof capsRec?.["structural_tag"] === "boolean"
      ? capsRec["structural_tag"]
      : typeof rec["structural_tag"] === "boolean"
        ? rec["structural_tag"]
        : undefined
  const rawWire = rec["psionic_wire_versions"]
  const psionicWireVersions = Array.isArray(rawWire)
    ? rawWire.filter((v): v is number => typeof v === "number" && Number.isInteger(v))
    : undefined
  if (
    strictTools === undefined &&
    structuralTag === undefined &&
    psionicWireVersions === undefined
  ) {
    return undefined
  }
  return {
    ...(strictTools !== undefined ? { strictTools } : {}),
    ...(structuralTag !== undefined ? { structuralTag } : {}),
    ...(psionicWireVersions !== undefined ? { psionicWireVersions } : {})
  }
}

export const probeLocalPsionicServerCapabilities = Effect.fn(
  "PsionicEngine.LocalPsionicProvider.probeServerCapabilities"
)(function* (
  baseUrl: string,
  options: {
    readonly strictLoopback?: boolean | undefined
    readonly fetchImpl?:
      | ((input: string | URL | Request, init?: RequestInit) => Promise<Response>)
      | undefined
    readonly timeoutMs?: number | undefined
    readonly headers?: Readonly<Record<string, string>> | undefined
  } = {}
) {
  if (options.strictLoopback !== false && !isStrictLoopbackUrl(baseUrl)) {
    return undefined
  }
  const root = baseUrl
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/v1\/(?:chat\/completions|responses|prefix\/prewarm)$/i, "")
    .replace(/\/v1$/i, "")
  if (!root) return undefined
  const executeFetch = options.fetchImpl ?? globalThis.fetch
  const timeoutMs = Math.max(100, options.timeoutMs ?? 600)

  for (const suffix of ["/server_info", "/props"] as const) {
    const resOpt = yield* Effect.tryPromise({
      try: () =>
        executeFetch(`${root}${suffix}`, {
          method: "GET",
          headers: { accept: "application/json", ...(options.headers ?? {}) },
          signal: AbortSignal.timeout(timeoutMs)
        }),
      catch: () => undefined
    }).pipe(Effect.orElseSucceed(() => undefined))

    if (!resOpt || !resOpt.ok) continue
    const text = yield* Effect.tryPromise({
      try: () => resOpt.text(),
      catch: () => ""
    }).pipe(Effect.orElseSucceed(() => ""))
    if (!text) continue
    try {
      const parsed: unknown = JSON.parse(text)
      const extracted = extractCapabilitiesFromServerInfoBody(parsed) ?? {}
      setCachedLocalPsionicServerCapabilities(root, extracted)
      return extracted
    } catch {
      continue
    }
  }
  return undefined
})

export function isStrictCompatibleLocalJsonSchema(rawSchema: unknown, depth = 0): boolean {
  if (depth > MAX_STRICT_SCHEMA_DEPTH) return false
  const rec = asPlainRecord(rawSchema)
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
        if (!isStrictCompatibleLocalJsonSchema(branch, depth + 1)) return false
      }
    }
  }

  if ("items" in rec && rec["items"] !== undefined) {
    if (!isStrictCompatibleLocalJsonSchema(rec["items"], depth + 1)) return false
  }

  let propsRec: Record<string, unknown> | undefined
  if ("properties" in rec && rec["properties"] !== undefined) {
    propsRec = asPlainRecord(rec["properties"])
    if (!propsRec) return false
    for (const [propKey, propVal] of Object.entries(propsRec)) {
      if (
        propKey.length === 0 ||
        propKey.length > 128 ||
        INVALID_XML_TAG_IDENT_RE.test(propKey) ||
        !isStrictCompatibleLocalJsonSchema(propVal, depth + 1)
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
    if (typeof addProps !== "boolean" && !isStrictCompatibleLocalJsonSchema(addProps, depth + 1)) {
      return false
    }
  }

  return true
}

export function isStrictEligibleLocalToolDefinition(tool: {
  readonly name: string
  readonly kind?: string | undefined
  readonly strict?: boolean | undefined
  readonly parameters?: unknown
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
  const paramsRec = asPlainRecord(tool.parameters)
  if (!paramsRec || paramsRec["type"] !== "object") return false
  if (
    ("anyOf" in paramsRec && paramsRec["anyOf"] !== undefined) ||
    ("oneOf" in paramsRec && paramsRec["oneOf"] !== undefined)
  ) {
    return false
  }
  const propsRec =
    paramsRec["properties"] === undefined ? {} : asPlainRecord(paramsRec["properties"])
  if (!propsRec) return false
  const propKeys = Object.keys(propsRec)
  const addProps = paramsRec["additionalProperties"]
  if (propKeys.length === 0 && (addProps === true || asPlainRecord(addProps) !== undefined)) {
    return false
  }
  return isStrictCompatibleLocalJsonSchema(paramsRec, 0)
}

export function shouldEmitLocalToolStrictFlag(
  tool: {
    readonly name: string
    readonly kind?: string | undefined
    readonly strict?: boolean | undefined
    readonly parameters?: unknown
  },
  strictTools?: boolean
): boolean {
  if (tool.kind === "custom" || tool.strict === false) return false
  if (strictTools === false) return false
  if (strictTools === true || tool.strict === true) {
    return isStrictEligibleLocalToolDefinition(tool)
  }
  return false
}

export function isValidLocalStructuralTagSpec(
  spec: LocalStructuralTagSpec | undefined
): spec is LocalStructuralTagSpec {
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
    if (!isStrictCompatibleLocalJsonSchema(st.schema, 0)) return false
  }
  return true
}

export function resolveEffectiveLocalConstrainedDecoding(
  request: {
    readonly baseUrl: string
    readonly protocol?: string | undefined
    readonly strictTools?: boolean | undefined
    readonly structuralTag?: LocalStructuralTagSpec | undefined
  },
  options: {
    readonly capabilities?: LocalPsionicServerCapabilities | undefined
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
  } = {}
): {
  readonly strictTools: boolean
  readonly structuralTag: LocalStructuralTagSpec | undefined
} {
  if (request.protocol === "anthropic" || isLocalStrictToolsRejected(request.baseUrl)) {
    return { strictTools: false, structuralTag: undefined }
  }
  const envOverride = parseLocalStrictToolsEnvOverride(options.env)
  if (request.strictTools === false || envOverride === false) {
    return { strictTools: false, structuralTag: undefined }
  }
  const caps = options.capabilities ?? getCachedLocalPsionicServerCapabilities(request.baseUrl)
  const structuralTagSupported = caps?.structuralTag === true || request.strictTools === true
  const effectiveStructuralTag =
    request.structuralTag !== undefined &&
    structuralTagSupported &&
    isValidLocalStructuralTagSpec(request.structuralTag)
      ? request.structuralTag
      : undefined

  // Top-level `structural_tag` suppresses conflicting per-function `strict: true` (#14824 / qwen4-serve.c:2760).
  const strictTools =
    effectiveStructuralTag === undefined &&
    (request.strictTools === true || envOverride === true || caps?.strictTools === true)

  return {
    strictTools,
    structuralTag: effectiveStructuralTag
  }
}

export interface ThinkSplitter {
  readonly push: (chunk: string) => { readonly reasoning: string; readonly content: string }
  readonly flush: () => { readonly reasoning: string; readonly content: string }
}

export function makeLocalThinkTagSplitter(): ThinkSplitter {
  let inThink = false
  let pending = ""
  const OPEN = "<think>"
  const CLOSE = "</think>"

  const drain = (finalFlush: boolean): { readonly reasoning: string; readonly content: string } => {
    let reasoning = ""
    let content = ""
    while (pending.length > 0) {
      if (!inThink) {
        const openIdx = pending.indexOf(OPEN)
        if (openIdx >= 0) {
          content += pending.slice(0, openIdx)
          pending = pending.slice(openIdx + OPEN.length)
          inThink = true
          continue
        }
        if (!finalFlush) {
          let hold = 0
          for (let k = Math.min(OPEN.length - 1, pending.length); k >= 1; k -= 1) {
            if (OPEN.startsWith(pending.slice(-k))) {
              hold = k
              break
            }
          }
          if (hold > 0) {
            content += pending.slice(0, pending.length - hold)
            pending = pending.slice(pending.length - hold)
            break
          }
        }
        content += pending
        pending = ""
      } else {
        const closeIdx = pending.indexOf(CLOSE)
        if (closeIdx >= 0) {
          reasoning += pending.slice(0, closeIdx)
          pending = pending.slice(closeIdx + CLOSE.length)
          inThink = false
          continue
        }
        if (!finalFlush) {
          let hold = 0
          for (let k = Math.min(CLOSE.length - 1, pending.length); k >= 1; k -= 1) {
            if (CLOSE.startsWith(pending.slice(-k))) {
              hold = k
              break
            }
          }
          if (hold > 0) {
            reasoning += pending.slice(0, pending.length - hold)
            pending = pending.slice(pending.length - hold)
            break
          }
        }
        reasoning += pending
        pending = ""
      }
    }
    return { reasoning, content }
  }

  return {
    push: (chunk: string) => {
      if (chunk.length === 0) return { reasoning: "", content: "" }
      pending += chunk
      return drain(false)
    },
    flush: () => drain(true)
  }
}

export type LocalWireToolChoice =
  | "auto"
  | "none"
  | "required"
  | { readonly type: "function"; readonly function: { readonly name: string } }

export function serializeLocalOpenAiToolChoice(
  toolChoice: LocalWireToolChoice | undefined,
  wireTools: ReadonlyArray<Record<string, unknown>> | undefined
): LocalWireToolChoice | undefined {
  if (toolChoice === undefined || !wireTools || wireTools.length === 0) return undefined
  if (toolChoice === "auto" || toolChoice === "none" || toolChoice === "required") {
    return toolChoice
  }
  if (
    typeof toolChoice === "object" &&
    toolChoice !== null &&
    toolChoice.type === "function" &&
    typeof toolChoice.function?.name === "string"
  ) {
    const requestedName = toolChoice.function.name.trim()
    if (requestedName.length === 0) return undefined
    const exists = wireTools.some((t) => {
      const fn = asPlainRecord(t["function"])
      return fn?.["name"] === requestedName
    })
    return exists ? { type: "function", function: { name: requestedName } } : "auto"
  }
  return undefined
}

export function serializeLocalResponsesToolChoice(
  toolChoice: LocalWireToolChoice | undefined,
  wireTools: ReadonlyArray<Record<string, unknown>> | undefined
):
  | "auto"
  | "none"
  | "required"
  | { readonly type: "function"; readonly name: string }
  | undefined {
  if (toolChoice === undefined || !wireTools || wireTools.length === 0) return undefined
  if (toolChoice === "auto" || toolChoice === "none" || toolChoice === "required") {
    return toolChoice
  }
  if (
    typeof toolChoice === "object" &&
    toolChoice !== null &&
    toolChoice.type === "function" &&
    typeof toolChoice.function?.name === "string"
  ) {
    const requestedName = toolChoice.function.name.trim()
    if (requestedName.length === 0) return undefined
    const exists = wireTools.some((t) => t["type"] === "function" && t["name"] === requestedName)
    return exists ? { type: "function", name: requestedName } : "auto"
  }
  return undefined
}

export function serializeLocalOpenAiWireTools(
  rawTools: ReadonlyArray<unknown> | undefined,
  strictTools?: boolean
): ReadonlyArray<Record<string, unknown>> | undefined {
  if (!rawTools || rawTools.length === 0) return undefined
  const serialized: Array<Record<string, unknown>> = []
  for (const tool of rawTools) {
    if (typeof tool !== "object" || tool === null) continue
    const rec = tool as Record<string, unknown>
    if (rec["kind"] === "custom" || rec["type"] === "custom") {
      continue
    }
    if (
      rec["type"] === "function" &&
      typeof rec["function"] === "object" &&
      rec["function"] !== null
    ) {
      const fn = rec["function"] as Record<string, unknown>
      const fnName = typeof fn["name"] === "string" ? fn["name"] : "tool"
      const explicitStrict = typeof fn["strict"] === "boolean" ? fn["strict"] : undefined
      const emitStrict =
        strictTools === false
          ? false
          : shouldEmitLocalToolStrictFlag(
              {
                name: fnName,
                strict: explicitStrict,
                parameters: fn["parameters"]
              },
              strictTools
            )
      const { strict: _prevStrict, ...restFn } = fn
      void _prevStrict
      serialized.push({
        type: "function",
        function: {
          ...restFn,
          ...(emitStrict ? { strict: true } : {})
        }
      })
      continue
    }
    const name = typeof rec["name"] === "string" ? rec["name"] : "tool"
    const description = typeof rec["description"] === "string" ? rec["description"] : ""
    const parameters =
      typeof rec["parameters"] === "object" && rec["parameters"] !== null
        ? rec["parameters"]
        : { type: "object", properties: {} }
    const explicitStrict = typeof rec["strict"] === "boolean" ? rec["strict"] : undefined
    const emitStrict = shouldEmitLocalToolStrictFlag(
      {
        name,
        kind: typeof rec["kind"] === "string" ? rec["kind"] : undefined,
        strict: explicitStrict,
        parameters
      },
      strictTools
    )
    serialized.push({
      type: "function",
      function: {
        name,
        description,
        parameters,
        ...(emitStrict ? { strict: true } : {})
      }
    })
  }
  return serialized.length > 0 ? serialized : undefined
}

export function serializeLocalChatMessages(
  messages: ReadonlyArray<EngineChatMessage>,
  systemPrompt?: string
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  const hasLeadingSystem =
    messages.length > 0 && messages[0]?.role === "system" && messages[0].content.trim().length > 0
  if (systemPrompt && systemPrompt.trim().length > 0 && !hasLeadingSystem) {
    out.push({ role: "system", content: systemPrompt })
  }

  for (const msg of messages) {
    if (msg.role === "system" && msg.content.trim().length === 0) {
      continue
    }
    if (msg.role === "assistant") {
      const wire: Record<string, unknown> = {
        role: "assistant",
        content: msg.content
      }
      if (msg.reasoningContent !== undefined && msg.reasoningContent.length > 0) {
        wire["reasoning_content"] = msg.reasoningContent
      }
      if (msg.extraContent !== undefined) {
        wire["extra_content"] = msg.extraContent
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        wire["tool_calls"] = msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: tc.arguments
          },
          ...(tc.extraContent !== undefined ? { extra_content: tc.extraContent } : {})
        }))
      }
      out.push(wire)
      continue
    }

    if (msg.role === "tool") {
      out.push({
        role: "tool",
        tool_call_id: msg.toolCallId ?? "call_0",
        ...(msg.toolName ? { name: msg.toolName } : {}),
        content: msg.content
      })
      continue
    }

    if (msg.role === "user" && msg.images && msg.images.length > 0) {
      const contentParts: Array<Record<string, unknown>> = [{ type: "text", text: msg.content }]
      for (const img of msg.images) {
        contentParts.push({
          type: "image_url",
          image_url: {
            url: `data:${img.mediaType};base64,${img.base64Data}`
          }
        })
      }
      out.push({ role: "user", content: contentParts })
      continue
    }

    out.push({
      role: msg.role,
      content: msg.content
    })
  }
  return out
}

export function serializeLocalResponsesPayload(
  request: LocalPsionicInferenceStreamRequest,
  messages: ReadonlyArray<EngineChatMessage>,
  resolvedConstrained?: {
    readonly strictTools?: boolean | undefined
    readonly structuralTag?: LocalStructuralTagSpec | undefined
  }
): Record<string, unknown> {
  const instructionsParts: Array<string> = []
  if (request.systemPrompt && request.systemPrompt.trim().length > 0) {
    instructionsParts.push(request.systemPrompt.trim())
  }
  const inputItems: Array<Record<string, unknown>> = []
  for (const msg of messages) {
    if (msg.role === "system") {
      if (msg.content.trim().length > 0) instructionsParts.push(msg.content.trim())
      continue
    }
    if (msg.role === "user") {
      const userParts: Array<Record<string, unknown>> = [{ type: "input_text", text: msg.content }]
      if (msg.images && msg.images.length > 0) {
        for (const img of msg.images) {
          userParts.push({
            type: "input_image",
            image_url: `data:${img.mediaType};base64,${img.base64Data}`
          })
        }
      }
      inputItems.push({
        type: "message",
        role: "user",
        content: userParts
      })
      continue
    }
    if (msg.role === "assistant") {
      if (msg.reasoningEncryptedContent) {
        inputItems.push({
          type: "reasoning",
          ...(msg.reasoningId ? { id: msg.reasoningId } : {}),
          summary: msg.reasoningContent
            ? [{ type: "summary_text", text: msg.reasoningContent }]
            : [],
          encrypted_content: msg.reasoningEncryptedContent
        })
      }
      if (msg.content.length > 0) {
        inputItems.push({
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: msg.content }]
        })
      }
      if (msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          if (tc.callType === "custom") {
            inputItems.push({
              type: "custom_tool_call",
              call_id: tc.id,
              name: tc.name,
              input: tc.arguments
            })
          } else {
            inputItems.push({
              type: "function_call",
              call_id: tc.id,
              name: tc.name,
              arguments: tc.arguments
            })
          }
        }
      }
      continue
    }
    if (msg.role === "tool") {
      inputItems.push({
        type: "function_call_output",
        call_id: msg.toolCallId ?? "call_0",
        output: msg.content
      })
    }
  }

  const effectiveStructuralTag =
    resolvedConstrained?.structuralTag ??
    (isValidLocalStructuralTagSpec(request.structuralTag) ? request.structuralTag : undefined)
  const effectiveStrictTools =
    effectiveStructuralTag !== undefined
      ? false
      : (resolvedConstrained?.strictTools ?? request.strictTools)

  const tools = request.tools?.map((raw): Record<string, unknown> => {
    const rec = raw as Record<string, unknown>
    if (rec["kind"] === "custom" || rec["type"] === "custom") {
      return {
        type: "custom",
        name: rec["name"],
        ...(typeof rec["description"] === "string" && rec["description"].length > 0
          ? { description: rec["description"] }
          : {}),
        ...(typeof rec["format"] === "object" && rec["format"] !== null
          ? { format: rec["format"] }
          : {})
      }
    }
    const fn =
      rec["type"] === "function" && typeof rec["function"] === "object" && rec["function"] !== null
        ? (rec["function"] as Record<string, unknown>)
        : rec
    const name = typeof fn["name"] === "string" ? fn["name"] : "tool"
    const parameters = fn["parameters"] ?? { type: "object", properties: {} }
    const explicitStrict = typeof fn["strict"] === "boolean" ? fn["strict"] : undefined
    const emitStrict =
      effectiveStructuralTag === undefined &&
      shouldEmitLocalToolStrictFlag(
        {
          name,
          strict: explicitStrict,
          parameters
        },
        effectiveStrictTools
      )
    return {
      type: "function",
      name,
      description: fn["description"] ?? "",
      parameters,
      ...(emitStrict ? { strict: true } : {})
    }
  })

  const effectiveToolChoice = serializeLocalResponsesToolChoice(request.toolChoice, tools)
  const isNamedChoice =
    typeof effectiveToolChoice === "object" && effectiveToolChoice !== null

  return {
    model: request.model,
    stream: true,
    store: false,
    include: ["reasoning.encrypted_content"],
    ...(instructionsParts.length > 0 ? { instructions: instructionsParts.join("\n\n") } : {}),
    input: inputItems,
    ...(tools && tools.length > 0
      ? {
          tools,
          ...(effectiveToolChoice !== undefined ? { tool_choice: effectiveToolChoice } : {}),
          parallel_tool_calls: effectiveToolChoice === "none" || isNamedChoice ? false : true
        }
      : {}),
    ...(effectiveStructuralTag !== undefined ? { structural_tag: effectiveStructuralTag } : {}),
    ...(request.reasoningEffort ? { reasoning: { effort: request.reasoningEffort } } : {}),
    ...(request.maxTokens !== undefined ? { max_output_tokens: request.maxTokens } : {})
  }
}

export function extractUsageFromOpenAiPayload(
  raw: Record<string, unknown>
): EngineUsage | undefined {
  const usageObj =
    typeof raw["usage"] === "object" && raw["usage"] !== null
      ? (raw["usage"] as Record<string, unknown>)
      : undefined
  if (!usageObj) return undefined
  const inputTokens = Number(usageObj["prompt_tokens"] ?? usageObj["input_tokens"] ?? 0)
  const outputTokens = Number(usageObj["completion_tokens"] ?? usageObj["output_tokens"] ?? 0)
  const promptDetails =
    (usageObj["prompt_tokens_details"] as Record<string, unknown> | undefined) ??
    (usageObj["input_tokens_details"] as Record<string, unknown> | undefined)
  const cachedInputTokens =
    promptDetails && typeof promptDetails["cached_tokens"] === "number"
      ? promptDetails["cached_tokens"]
      : typeof usageObj["cached_tokens"] === "number"
        ? usageObj["cached_tokens"]
        : undefined
  const rawTiered =
    (promptDetails?.["cached_tokens_details"] as Record<string, unknown> | undefined) ??
    (usageObj["cached_tokens_details"] as Record<string, unknown> | undefined)
  const cachedTokensDetails: EngineCachedTokensDetails | undefined = rawTiered
    ? {
        ...(typeof rawTiered["device"] === "number" ? { device: rawTiered["device"] } : {}),
        ...(typeof rawTiered["host"] === "number" ? { host: rawTiered["host"] } : {}),
        ...(typeof rawTiered["l3"] === "number" ? { l3: rawTiered["l3"] } : {})
      }
    : undefined
  const metaInfo =
    typeof raw["meta_info"] === "object" && raw["meta_info"] !== null
      ? (raw["meta_info"] as Record<string, unknown>)
      : undefined
  const numRetractions =
    metaInfo && typeof metaInfo["num_retractions"] === "number"
      ? metaInfo["num_retractions"]
      : undefined

  return {
    inputTokens: Number.isFinite(inputTokens) ? Math.max(0, Math.floor(inputTokens)) : 0,
    outputTokens: Number.isFinite(outputTokens) ? Math.max(0, Math.floor(outputTokens)) : 0,
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cachedTokensDetails !== undefined ? { cachedTokensDetails } : {}),
    ...(numRetractions !== undefined ? { numRetractions } : {})
  }
}
