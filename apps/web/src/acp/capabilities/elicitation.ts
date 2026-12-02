/**
 * ACP Client Capability: Structured Elicitation (`elicitation/create` & `elicitation/complete`).
 *
 * Implements the official ACP Elicitation RFD (aligned with MCP 2026-07-28):
 *   - Advertises `elicitation: { form: {}, url: {} }` explicitly per enabled mode
 *   - `mode: "form"`:
 *       - Validates restricted flat JSON Schema properties (`string`, `number`, `integer`,
 *         `boolean`, single-select `enum`/`oneOf`, multi-select `array` with `enum`/`anyOf`,
 *         safe bounded `pattern`, known formats, forward-compatible unknown property types)
 *       - Automatically detects sensitive/secret fields (`format: "password"` or field names
 *         matching `/api.?key|token|secret|password|credential|passphrase/i`) and upgrades
 *         the UI bridge descriptor to OpenAgents' ephemeral RAM-only `SecretRequestCard`
 *         (`targetCard: "secret_request"` vs `"mcp_elicitation"`)
 *       - Strictly redacts secret values from ALL emitted canonical transcript/audit events
 *         so raw secrets NEVER touch `SessionEventStore`, logs, or persisted history
 *   - `mode: "url"`:
 *       - Enforces HTTPS-only URLs (`https://`) — strictly rejects `javascript:`, `data:`,
 *         `file:`, non-HTTPS `http://`, embedded credentials, loopback, RFC1918 private,
 *         link-local, and cloud metadata SSRF hosts (e.g. `169.254.169.254`, `metadata.google.internal`)
 *       - Bridges to a safe clickable out-of-band auth card descriptor (`McpElicitationCardProps`)
 *       - Tracks outstanding `elicitationId`s and cleanly handles `elicitation/complete`
 *         notifications (ignoring unknown/already-completed IDs per spec)
 */
import { randomUUID } from "node:crypto"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import type * as Scope from "effect/Scope"

import { CLIENT_METHODS } from "../_generated/meta.gen.ts"
import type { AcpClient } from "../client.ts"
import type { AcpClientElicitationCapabilities, AcpMeta } from "../compat.ts"
import { AcpProtocolError, type AcpError, type AcpRequestId } from "../errors.ts"
import { CC_EV_UNKNOWN, type CanonicalCloudEventInput } from "@openagentsinc/shared/provider-adapter-core.ts"
import { redactProviderSecrets } from "@openagentsinc/shared/provider-security.ts"
import type { SecretRequestField, SecretRequestItem } from "@openagentsinc/shared/secrets.ts"
import type {
  McpElicitationCardProps,
  McpElicitationFieldProp
} from "@openagentsinc/ui/ai/McpElicitationCard.ts"

// ---- Constants & Security Patterns ----

export const SENSITIVE_ELICITATION_FIELD_RE =
  /api.?key|token|secret|password|passwd|credential|passphrase|private.?key|auth.?key|bearer/i

const MAX_PATTERN_LENGTH = 256
const MAX_PATTERN_INPUT_LENGTH = 4096
const NESTED_QUANTIFIER_RE = /\([^)]*[+*][^)]*\)[+*?]|\(\?[^)]*[+*]\)[+*]/

const METADATA_AND_INTERNAL_HOSTS = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "instance-data.ec2.internal"
])

// ---- Types ----

export interface AcpElicitationCapabilityOptions {
  readonly form?: boolean | undefined
  readonly url?: boolean | undefined
}

export interface AcpElicitationTitledOption {
  readonly const: string
  readonly title: string
  readonly description?: string | undefined
}

export interface AcpElicitationFieldDescriptor {
  readonly name: string
  readonly type: "string" | "number" | "integer" | "boolean" | "array" | "unknown"
  readonly originalType: string
  readonly title?: string | undefined
  readonly description?: string | undefined
  readonly required: boolean
  readonly sensitive: boolean
  readonly defaultValue?: string | number | boolean | ReadonlyArray<string> | undefined
  readonly enumValues?: ReadonlyArray<string> | undefined
  readonly enumOptions?: ReadonlyArray<AcpElicitationTitledOption> | undefined
  readonly format?: string | undefined
  readonly minLength?: number | undefined
  readonly maxLength?: number | undefined
  readonly pattern?: string | undefined
  readonly minimum?: number | undefined
  readonly maximum?: number | undefined
  readonly minItems?: number | undefined
  readonly maxItems?: number | undefined
  readonly raw: Readonly<Record<string, unknown>>
}

export interface AcpElicitationFormSchema {
  readonly type: "object"
  readonly title?: string | undefined
  readonly description?: string | undefined
  readonly properties: Readonly<Record<string, AcpElicitationFieldDescriptor>>
  readonly required: ReadonlyArray<string>
  readonly raw: Readonly<Record<string, unknown>>
}

export type AcpElicitationScope =
  | {
      readonly kind: "session"
      readonly sessionId: string
      readonly toolCallId?: string | undefined
    }
  | {
      readonly kind: "request"
      readonly requestId: AcpRequestId
    }

export interface AcpFormElicitationCardBridge {
  readonly mode: "form"
  readonly targetCard: "mcp_elicitation" | "secret_request"
  readonly requestKey: string
  readonly scope: AcpElicitationScope
  readonly message: string
  readonly title?: string | undefined
  readonly schema: AcpElicitationFormSchema
  readonly fields: ReadonlyArray<AcpElicitationFieldDescriptor>
  readonly containsSensitiveFields: boolean
  readonly sensitiveFieldNames: ReadonlyArray<string>
  readonly mcpElicitationCardProps?: McpElicitationCardProps | undefined
  readonly secretRequestCardProps?: { readonly item: SecretRequestItem } | undefined
  readonly _meta?: AcpMeta | null | undefined
}

export interface AcpUrlElicitationCardBridge {
  readonly mode: "url"
  readonly targetCard: "mcp_elicitation"
  readonly requestKey: string
  readonly scope: AcpElicitationScope
  readonly elicitationId: string
  readonly url: string
  readonly host: string
  readonly hasPunycodeWarning: boolean
  readonly message: string
  readonly toolCallId?: string | undefined
  readonly mcpElicitationCardProps: McpElicitationCardProps
  readonly _meta?: AcpMeta | null | undefined
}

export type AcpElicitationBridgeDescriptor =
  | AcpFormElicitationCardBridge
  | AcpUrlElicitationCardBridge

export type AcpElicitationContentValue = string | number | boolean | ReadonlyArray<string>

export type AcpElicitationDecision =
  | {
      readonly action: "accept"
      readonly content?: Readonly<Record<string, AcpElicitationContentValue>> | undefined
      readonly _meta?: AcpMeta | undefined
    }
  | {
      readonly action: "decline"
      readonly _meta?: AcpMeta | undefined
    }
  | {
      readonly action: "cancel"
      readonly _meta?: AcpMeta | undefined
    }

export interface AcpElicitationAuditEvent {
  readonly phase: "requested" | "resolved" | "completed"
  readonly mode: "form" | "url"
  readonly targetCard: "mcp_elicitation" | "secret_request"
  readonly requestKey: string
  readonly scope: AcpElicitationScope
  readonly elicitationId?: string | undefined
  readonly action?: "accept" | "decline" | "cancel" | undefined
  readonly containsSensitiveFields: boolean
  readonly fieldNames?: ReadonlyArray<string> | undefined
  readonly redactedContent?: Readonly<Record<string, unknown>> | undefined
  readonly host?: string | undefined
  readonly canonicalEvent: CanonicalCloudEventInput
  readonly timestampMs: number
}

export interface AcpElicitationHandlerOptions {
  readonly form?: boolean | undefined
  readonly url?: boolean | undefined
  readonly serverName?: string | undefined
  /**
   * Prompt callback that presents the bridged UI card (`McpElicitationCard` or
   * ephemeral `SecretRequestCard`) to the user and resolves with their decision.
   */
  readonly onElicitation: (
    descriptor: AcpElicitationBridgeDescriptor
  ) => Effect.Effect<AcpElicitationDecision, AcpError>
  /**
   * Optional callback invoked when `elicitation/complete` arrives for a tracked
   * URL-mode elicitation.
   */
  readonly onUrlComplete?: ((elicitationId: string, meta?: AcpMeta | null) => void) | undefined
  /**
   * Optional audit / canonical transcript observer. Secret values are ALWAYS
   * stripped/redacted before this callback is called.
   */
  readonly onAuditEvent?: ((event: AcpElicitationAuditEvent) => void) | undefined
  /**
   * When true (default), if `elicitation/complete` arrives while a URL-mode prompt
   * is still awaiting user confirmation, automatically resolves it with `accept`.
   */
  readonly resolvePendingUrlOnComplete?: boolean | undefined
  readonly now?: (() => number) | undefined
}

export interface AcpElicitationAttachment {
  readonly capability: AcpClientElicitationCapabilities | undefined
  readonly awaitUrlCompletion: (elicitationId: string) => Effect.Effect<boolean>
  readonly isUrlCompleted: (elicitationId: string) => boolean
  readonly listActiveUrlElicitations: () => ReadonlyArray<string>
  readonly dispose: Effect.Effect<void>
}

// ---- Helpers ----

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/

/**
 * Builds the official ACP `initialize` client capability fragment for elicitation.
 * Per ACP Elicitation RFD: `{}` with omitted/null mode keys advertises NO modes,
 * so modes must be explicitly included as `{}` when enabled.
 */
export const buildElicitationClientCapability = (
  options?: AcpElicitationCapabilityOptions
): AcpClientElicitationCapabilities | undefined => {
  const formEnabled = options?.form !== false
  const urlEnabled = options?.url !== false
  if (!formEnabled && !urlEnabled) return undefined
  return {
    ...(formEnabled ? { form: {} } : {}),
    ...(urlEnabled ? { url: {} } : {})
  }
}

// ---- Strict HTTPS + SSRF URL Validation ----

const isPrivateOrReservedIpv4 = (host: string): boolean => {
  const parts = host.split(".")
  if (parts.length !== 4) return false
  const nums: Array<number> = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false
    const n = Number(part)
    if (!Number.isInteger(n) || n < 0 || n > 255) return false
    nums.push(n)
  }
  const [a, b] = [nums[0]!, nums[1]!]
  if (a === 0) return true // 0.0.0.0/8 ("this" network)
  if (a === 10) return true // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 CGNAT
  if (a === 127) return true // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true // 169.254.0.0/16 link-local / cloud IMDS
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 168) return true // 192.168.0.0/16 RFC1918
  if (a === 192 && b === 0 && (nums[2] === 0 || nums[2] === 2)) return true
  if (a === 198 && (b === 18 || b === 19)) return true // benchmark
  if (a >= 224) return true // multicast / reserved
  return false
}

const isPrivateOrReservedIpv6 = (rawHost: string): boolean => {
  const host = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost
  if (!host.includes(":")) return false
  const lower = host.toLowerCase()
  if (lower === "::1" || lower === "::" || lower === "0:0:0:0:0:0:0:1" || lower === "0:0:0:0:0:0:0:0") {
    return true
  }
  // IPv4-mapped IPv6 (`::ffff:127.0.0.1` or WHATWG normalized `::ffff:7f00:1` / `::ffff:a9fe:a9fe`)
  if (lower.startsWith("::ffff:")) {
    const tail = lower.slice("::ffff:".length)
    if (tail.includes(".")) {
      return isPrivateOrReservedIpv4(tail)
    }
    const hexParts = tail.split(":")
    if (hexParts.length === 2) {
      const hi = Number.parseInt(hexParts[0]!, 16)
      const lo = Number.parseInt(hexParts[1]!, 16)
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        const ipv4 = `${(hi >>> 8) & 0xff}.${hi & 0xff}.${(lo >>> 8) & 0xff}.${lo & 0xff}`
        return isPrivateOrReservedIpv4(ipv4)
      }
    }
  }
  // Link-local fe80::/10, unique-local fc00::/7 (fc.. / fd..), multicast ff00::/8
  const firstHextet = lower.split(":")[0] ?? ""
  if (/^fe[89ab][0-9a-f]?$/i.test(firstHextet)) return true
  if (/^f[cd][0-9a-f]{0,2}$/i.test(firstHextet)) return true
  if (/^ff[0-9a-f]{0,2}$/i.test(firstHextet)) return true
  return false
}

/**
 * Strictly validates an ACP URL-mode elicitation target:
 *   - MUST be `https://` only (rejects `javascript:`, `data:`, `file:`, `http://`, etc.)
 *   - MUST NOT include embedded userinfo credentials
 *   - MUST NOT target loopback, RFC1918 private networks, link-local, or cloud metadata hosts
 */
export const validateAcpElicitationUrl = (
  rawUrl: string
): Effect.Effect<
  { readonly url: string; readonly host: string; readonly hasPunycodeWarning: boolean },
  AcpProtocolError
> =>
  Effect.suspend(() => {
    if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
      return Effect.fail(AcpProtocolError.invalidParams("URL-mode elicitation requires a non-empty 'url'"))
    }
    if (CONTROL_CHARS_RE.test(rawUrl)) {
      return Effect.fail(AcpProtocolError.invalidParams("Elicitation URL contains invalid control characters"))
    }
    let parsed: URL
    try {
      parsed = new URL(rawUrl.trim())
    } catch {
      return Effect.fail(AcpProtocolError.invalidParams("Malformed URL in URL-mode elicitation"))
    }
    if (parsed.protocol !== "https:") {
      return Effect.fail(
        AcpProtocolError.invalidParams(
          `Disallowed URL scheme '${parsed.protocol}' in URL-mode elicitation: only 'https:' is permitted`
        )
      )
    }
    if (parsed.username.length > 0 || parsed.password.length > 0) {
      return Effect.fail(
        AcpProtocolError.invalidParams("Embedded credentials in URL-mode elicitation URL are forbidden")
      )
    }
    const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, "")
    if (hostname.length === 0) {
      return Effect.fail(AcpProtocolError.invalidParams("URL-mode elicitation URL is missing a hostname"))
    }
    if (
      METADATA_AND_INTERNAL_HOSTS.has(hostname) ||
      hostname.endsWith(".localhost") ||
      hostname.endsWith(".internal") ||
      hostname.endsWith(".local")
    ) {
      return Effect.fail(
        AcpProtocolError.invalidParams(
          `Blocked unsafe loopback or internal metadata host '${hostname}' in URL-mode elicitation`
        )
      )
    }
    if (isPrivateOrReservedIpv4(hostname) || isPrivateOrReservedIpv6(hostname)) {
      return Effect.fail(
        AcpProtocolError.invalidParams(
          `Blocked private, loopback, or cloud-metadata IP '${hostname}' in URL-mode elicitation`
        )
      )
    }

    const hasPunycodeWarning = hostname.split(".").some((label) => label.startsWith("xn--"))
    return Effect.succeed({
      url: parsed.toString(),
      host: parsed.host,
      hasPunycodeWarning
    })
  })

// ---- Sensitive Field Detection & Restricted JSON Schema Parsing ----

export const isSensitiveElicitationField = (
  fieldName: string,
  fieldDef?: { readonly format?: string | undefined; readonly title?: string | undefined }
): boolean => {
  if (fieldDef?.format?.trim().toLowerCase() === "password") return true
  if (SENSITIVE_ELICITATION_FIELD_RE.test(fieldName)) return true
  if (fieldDef?.title && SENSITIVE_ELICITATION_FIELD_RE.test(fieldDef.title)) return true
  return false
}

const parseTitledOptions = (
  rawOptions: unknown
): ReadonlyArray<AcpElicitationTitledOption> | undefined => {
  if (!Array.isArray(rawOptions)) return undefined
  const out: Array<AcpElicitationTitledOption> = []
  for (const item of rawOptions) {
    const rec = asRecord(item)
    if (!rec || typeof rec["const"] !== "string") return undefined
    const title = typeof rec["title"] === "string" ? rec["title"] : rec["const"]
    const description = typeof rec["description"] === "string" ? rec["description"] : undefined
    out.push({
      const: rec["const"],
      title,
      ...(description !== undefined ? { description } : {})
    })
  }
  return out
}

const parseStringArray = (raw: unknown): ReadonlyArray<string> | undefined => {
  if (!Array.isArray(raw)) return undefined
  if (!raw.every((x) => typeof x === "string")) return undefined
  return raw as ReadonlyArray<string>
}

const parseFiniteNumber = (raw: unknown): number | undefined =>
  typeof raw === "number" && Number.isFinite(raw) ? raw : undefined

/**
 * Parses and validates an ACP restricted `requestedSchema` (flat object with primitive
 * and enum/multi-select enum properties; rejects nested objects and arbitrary arrays).
 */
export const parseAcpElicitationFormSchema = (
  raw: unknown
): Effect.Effect<AcpElicitationFormSchema, AcpProtocolError> =>
  Effect.suspend(() => {
    const rec = asRecord(raw)
    if (!rec) {
      return Effect.fail(AcpProtocolError.invalidParams("requestedSchema must be an object"))
    }
    if (rec["type"] !== "object") {
      return Effect.fail(AcpProtocolError.invalidParams('requestedSchema.type must be "object"'))
    }
    const rawProps = asRecord(rec["properties"])
    if (!rawProps) {
      return Effect.fail(AcpProtocolError.invalidParams("requestedSchema.properties must be an object"))
    }
    const requiredRaw = rec["required"]
    let required: ReadonlyArray<string> = []
    if (requiredRaw !== undefined && requiredRaw !== null) {
      const parsedReq = parseStringArray(requiredRaw)
      if (!parsedReq) {
        return Effect.fail(AcpProtocolError.invalidParams("requestedSchema.required must be an array of strings"))
      }
      required = parsedReq
    }
    const requiredSet = new Set(required)
    const properties: Record<string, AcpElicitationFieldDescriptor> = {}

    for (const [fieldName, rawProp] of Object.entries(rawProps)) {
      const propRec = asRecord(rawProp)
      if (!propRec) {
        return Effect.fail(
          AcpProtocolError.invalidParams(`Property schema '${fieldName}' must be an object`)
        )
      }
      const rawType = typeof propRec["type"] === "string" ? propRec["type"] : ""
      if (rawType === "object") {
        return Effect.fail(
          AcpProtocolError.invalidParams(
            `Nested object property '${fieldName}' is not permitted in restricted ACP elicitation schema`
          )
        )
      }
      if (rawType.length === 0) {
        return Effect.fail(
          AcpProtocolError.invalidParams(`Property '${fieldName}' is missing a string 'type'`)
        )
      }

      const title = typeof propRec["title"] === "string" ? propRec["title"] : undefined
      const description = typeof propRec["description"] === "string" ? propRec["description"] : undefined
      const format = typeof propRec["format"] === "string" ? propRec["format"] : undefined
      const sensitive = isSensitiveElicitationField(fieldName, { format, title })

      if (rawType === "string") {
        const enumValues = parseStringArray(propRec["enum"])
        const oneOfOptions = parseTitledOptions(propRec["oneOf"])
        const pattern = typeof propRec["pattern"] === "string" ? propRec["pattern"] : undefined
        if (pattern !== undefined) {
          if (pattern.length > MAX_PATTERN_LENGTH || NESTED_QUANTIFIER_RE.test(pattern)) {
            return Effect.fail(
              AcpProtocolError.invalidParams(
                `Property '${fieldName}' has an unsafe or overly complex regex pattern`
              )
            )
          }
          try {
            new RegExp(pattern)
          } catch {
            return Effect.fail(
              AcpProtocolError.invalidParams(`Property '${fieldName}' has an invalid regex pattern`)
            )
          }
        }
        const defaultValue = typeof propRec["default"] === "string" ? propRec["default"] : undefined
        const minLength = parseFiniteNumber(propRec["minLength"])
        const maxLength = parseFiniteNumber(propRec["maxLength"])

        properties[fieldName] = {
          name: fieldName,
          type: "string",
          originalType: rawType,
          required: requiredSet.has(fieldName),
          sensitive,
          ...(title !== undefined ? { title } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(format !== undefined ? { format } : {}),
          ...(defaultValue !== undefined ? { defaultValue } : {}),
          ...(enumValues !== undefined ? { enumValues } : {}),
          ...(oneOfOptions !== undefined
            ? {
                enumOptions: oneOfOptions,
                enumValues: oneOfOptions.map((o) => o.const)
              }
            : {}),
          ...(minLength !== undefined ? { minLength } : {}),
          ...(maxLength !== undefined ? { maxLength } : {}),
          ...(pattern !== undefined ? { pattern } : {}),
          raw: propRec
        }
        continue
      }

      if (rawType === "number" || rawType === "integer") {
        const defaultValue = parseFiniteNumber(propRec["default"])
        const minimum = parseFiniteNumber(propRec["minimum"])
        const maximum = parseFiniteNumber(propRec["maximum"])
        properties[fieldName] = {
          name: fieldName,
          type: rawType,
          originalType: rawType,
          required: requiredSet.has(fieldName),
          sensitive,
          ...(title !== undefined ? { title } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(defaultValue !== undefined ? { defaultValue } : {}),
          ...(minimum !== undefined ? { minimum } : {}),
          ...(maximum !== undefined ? { maximum } : {}),
          raw: propRec
        }
        continue
      }

      if (rawType === "boolean") {
        const defaultValue = typeof propRec["default"] === "boolean" ? propRec["default"] : undefined
        properties[fieldName] = {
          name: fieldName,
          type: "boolean",
          originalType: rawType,
          required: requiredSet.has(fieldName),
          sensitive,
          ...(title !== undefined ? { title } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(defaultValue !== undefined ? { defaultValue } : {}),
          raw: propRec
        }
        continue
      }

      if (rawType === "array") {
        const items = asRecord(propRec["items"])
        if (!items) {
          return Effect.fail(
            AcpProtocolError.invalidParams(
              `Array property '${fieldName}' must declare an 'items' schema for multi-select enum`
            )
          )
        }
        const itemEnum = parseStringArray(items["enum"])
        const itemAnyOf = parseTitledOptions(items["anyOf"])
        const itemType = typeof items["type"] === "string" ? items["type"] : undefined
        // Preserve extension item types starting with `_` without treating as string multi-select;
        // reject non-enum complex object/array item types.
        if (itemEnum === undefined && itemAnyOf === undefined) {
          if (itemType && itemType.startsWith("_")) {
            properties[fieldName] = {
              name: fieldName,
              type: "unknown",
              originalType: rawType,
              required: requiredSet.has(fieldName),
              sensitive,
              ...(title !== undefined ? { title } : {}),
              ...(description !== undefined ? { description } : {}),
              raw: propRec
            }
            continue
          }
          return Effect.fail(
            AcpProtocolError.invalidParams(
              `Array property '${fieldName}' only supports string enum or anyOf titled choices`
            )
          )
        }
        const defaultValue = parseStringArray(propRec["default"])
        const minItems = parseFiniteNumber(propRec["minItems"])
        const maxItems = parseFiniteNumber(propRec["maxItems"])
        properties[fieldName] = {
          name: fieldName,
          type: "array",
          originalType: rawType,
          required: requiredSet.has(fieldName),
          sensitive,
          ...(title !== undefined ? { title } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(defaultValue !== undefined ? { defaultValue } : {}),
          ...(itemEnum !== undefined ? { enumValues: itemEnum } : {}),
          ...(itemAnyOf !== undefined
            ? {
                enumOptions: itemAnyOf,
                enumValues: itemAnyOf.map((o) => o.const)
              }
            : {}),
          ...(minItems !== undefined ? { minItems } : {}),
          ...(maxItems !== undefined ? { maxItems } : {}),
          raw: propRec
        }
        continue
      }

      // Forward compatibility per ACP Elicitation RFD: preserve unknown property schema types
      properties[fieldName] = {
        name: fieldName,
        type: "unknown",
        originalType: rawType,
        required: requiredSet.has(fieldName),
        sensitive,
        ...(title !== undefined ? { title } : {}),
        ...(description !== undefined ? { description } : {}),
        raw: propRec
      }
    }

    const title = typeof rec["title"] === "string" ? rec["title"] : undefined
    const description = typeof rec["description"] === "string" ? rec["description"] : undefined
    return Effect.succeed({
      type: "object",
      ...(title !== undefined ? { title } : {}),
      ...(description !== undefined ? { description } : {}),
      properties,
      required,
      raw: rec
    })
  })

/**
 * Validates submitted form values against an ACP restricted elicitation schema.
 */
export const validateAcpElicitationFormContent = (
  schema: AcpElicitationFormSchema,
  rawValues: Readonly<Record<string, unknown>>
): Effect.Effect<Record<string, AcpElicitationContentValue>, AcpProtocolError> =>
  Effect.suspend(() => {
    const out: Record<string, AcpElicitationContentValue> = {}

    for (const [fieldName, field] of Object.entries(schema.properties)) {
      if (field.type === "unknown") continue
      const raw = rawValues[fieldName]
      const isMissing =
        raw === undefined ||
        raw === null ||
        (field.type !== "boolean" && field.type !== "array" && raw === "")

      if (isMissing) {
        if (field.defaultValue !== undefined && !field.sensitive) {
          out[fieldName] = field.defaultValue
          continue
        }
        if (field.required) {
          return Effect.fail(
            AcpProtocolError.invalidParams(
              `Required elicitation field '${field.title ?? fieldName}' is missing`
            )
          )
        }
        continue
      }

      if (field.type === "string") {
        if (typeof raw !== "string") {
          return Effect.fail(AcpProtocolError.invalidParams(`Field '${fieldName}' must be a string`))
        }
        if (field.minLength !== undefined && raw.length < field.minLength) {
          return Effect.fail(
            AcpProtocolError.invalidParams(
              `Field '${fieldName}' must be at least ${field.minLength} characters`
            )
          )
        }
        if (field.maxLength !== undefined && raw.length > field.maxLength) {
          return Effect.fail(
            AcpProtocolError.invalidParams(
              `Field '${fieldName}' must be at most ${field.maxLength} characters`
            )
          )
        }
        if (field.enumValues && !field.enumValues.includes(raw)) {
          return Effect.fail(
            AcpProtocolError.invalidParams(
              `Field '${fieldName}' must be one of: ${field.enumValues.join(", ")}`
            )
          )
        }
        if (field.pattern !== undefined) {
          if (raw.length > MAX_PATTERN_INPUT_LENGTH) {
            return Effect.fail(
              AcpProtocolError.invalidParams(
                `Field '${fieldName}' exceeds maximum length for pattern validation`
              )
            )
          }
          const regex = new RegExp(field.pattern)
          if (!regex.test(raw)) {
            return Effect.fail(
              AcpProtocolError.invalidParams(`Field '${fieldName}' does not match required pattern`)
            )
          }
        }
        if (field.format === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) {
          return Effect.fail(
            AcpProtocolError.invalidParams(`Field '${fieldName}' must be a valid email address`)
          )
        }
        if (field.format === "uri") {
          try {
            new URL(raw)
          } catch {
            return Effect.fail(
              AcpProtocolError.invalidParams(`Field '${fieldName}' must be a valid URI`)
            )
          }
        }
        out[fieldName] = raw
        continue
      }

      if (field.type === "number" || field.type === "integer") {
        const num = typeof raw === "number" ? raw : Number(raw)
        if (!Number.isFinite(num)) {
          return Effect.fail(AcpProtocolError.invalidParams(`Field '${fieldName}' must be a number`))
        }
        if (field.type === "integer" && !Number.isInteger(num)) {
          return Effect.fail(AcpProtocolError.invalidParams(`Field '${fieldName}' must be an integer`))
        }
        if (field.minimum !== undefined && num < field.minimum) {
          return Effect.fail(
            AcpProtocolError.invalidParams(`Field '${fieldName}' must be >= ${field.minimum}`)
          )
        }
        if (field.maximum !== undefined && num > field.maximum) {
          return Effect.fail(
            AcpProtocolError.invalidParams(`Field '${fieldName}' must be <= ${field.maximum}`)
          )
        }
        out[fieldName] = num
        continue
      }

      if (field.type === "boolean") {
        if (typeof raw !== "boolean") {
          return Effect.fail(AcpProtocolError.invalidParams(`Field '${fieldName}' must be a boolean`))
        }
        out[fieldName] = raw
        continue
      }

      if (field.type === "array") {
        if (!Array.isArray(raw) || !raw.every((x) => typeof x === "string")) {
          return Effect.fail(
            AcpProtocolError.invalidParams(`Field '${fieldName}' must be an array of strings`)
          )
        }
        const arr = raw as ReadonlyArray<string>
        if (field.minItems !== undefined && arr.length < field.minItems) {
          return Effect.fail(
            AcpProtocolError.invalidParams(
              `Field '${fieldName}' requires at least ${field.minItems} selection(s)`
            )
          )
        }
        if (field.maxItems !== undefined && arr.length > field.maxItems) {
          return Effect.fail(
            AcpProtocolError.invalidParams(
              `Field '${fieldName}' allows at most ${field.maxItems} selection(s)`
            )
          )
        }
        if (field.enumValues) {
          for (const item of arr) {
            if (!field.enumValues.includes(item)) {
              return Effect.fail(
                AcpProtocolError.invalidParams(
                  `Field '${fieldName}' contains invalid option '${item}'`
                )
              )
            }
          }
        }
        out[fieldName] = arr
      }
    }

    return Effect.succeed(out)
  })

// ---- Redaction & Canonical Transcript Helpers ----

/**
 * Redacts all sensitive field values from an elicitation response before emitting
 * any audit log or canonical transcript event. Never preserves raw secret values.
 */
export const redactElicitationContent = (
  content: Readonly<Record<string, AcpElicitationContentValue>> | undefined,
  sensitiveFieldNames: ReadonlySet<string>
): Readonly<Record<string, unknown>> | undefined => {
  if (!content) return undefined
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(content)) {
    if (sensitiveFieldNames.has(key) || isSensitiveElicitationField(key)) {
      out[key] = "[REDACTED]"
    } else if (typeof value === "string") {
      out[key] = redactProviderSecrets(value)
    } else if (Array.isArray(value)) {
      out[key] = value.map((item) => redactProviderSecrets(item))
    } else {
      out[key] = value
    }
  }
  return out
}

const buildCanonicalAuditEvent = (input: {
  readonly phase: "requested" | "resolved" | "completed"
  readonly mode: "form" | "url"
  readonly targetCard: "mcp_elicitation" | "secret_request"
  readonly requestKey: string
  readonly message?: string | undefined
  readonly action?: "accept" | "decline" | "cancel" | undefined
  readonly elicitationId?: string | undefined
  readonly containsSensitiveFields: boolean
  readonly fieldNames?: ReadonlyArray<string> | undefined
  readonly redactedContent?: Readonly<Record<string, unknown>> | undefined
  readonly host?: string | undefined
  readonly nowMs: number
}): CanonicalCloudEventInput => {
  const safeMessage = input.message ? redactProviderSecrets(input.message) : ""
  const summary =
    input.phase === "requested"
      ? safeMessage || `ACP ${input.mode} elicitation requested`
      : input.phase === "completed"
        ? `ACP URL elicitation '${input.elicitationId ?? input.requestKey}' completed`
        : `ACP ${input.mode} elicitation ${input.action ?? "resolved"}`

  const metadata: Record<string, unknown> = {
    phase: input.phase,
    mode: input.mode,
    targetCard: input.targetCard,
    requestKey: input.requestKey,
    containsSensitiveFields: input.containsSensitiveFields,
    ...(input.elicitationId !== undefined ? { elicitationId: input.elicitationId } : {}),
    ...(input.action !== undefined ? { action: input.action } : {}),
    ...(input.fieldNames !== undefined ? { fieldNames: input.fieldNames } : {}),
    ...(input.host !== undefined ? { host: input.host } : {}),
    // Never include even redacted content values if the form was upgraded to SecretRequestCard;
    // only report which field keys were provided.
    ...(input.redactedContent !== undefined && !input.containsSensitiveFields
      ? { content: input.redactedContent }
      : input.redactedContent !== undefined
        ? {
            redactedFields: Object.keys(input.redactedContent)
          }
        : {})
  }

  return {
    kind: CC_EV_UNKNOWN,
    toolName:
      input.targetCard === "secret_request" ? "acp.elicitation.secret" : "acp.elicitation",
    text: redactProviderSecrets(summary),
    toolArgs: JSON.stringify(metadata),
    stopReason: input.action ?? input.phase,
    createdAtMs: input.nowMs
  }
}

// ---- UI Card DTO Builders (1:1 with `McpElicitationCard` & `SecretRequestCard`) ----

const toMcpElicitationFields = (
  fields: ReadonlyArray<AcpElicitationFieldDescriptor>
): ReadonlyArray<McpElicitationFieldProp> => {
  const out: Array<McpElicitationFieldProp> = []
  for (const field of fields) {
    if (
      field.type !== "string" &&
      field.type !== "number" &&
      field.type !== "integer" &&
      field.type !== "boolean"
    ) {
      continue
    }
    const defaultStr =
      field.defaultValue !== undefined && !Array.isArray(field.defaultValue)
        ? String(field.defaultValue)
        : undefined
    const enumLabels = field.enumOptions?.map((o) => o.title)
    out.push({
      name: field.name,
      type: field.type,
      ...(field.title !== undefined ? { title: field.title } : {}),
      ...(field.description !== undefined ? { description: field.description } : {}),
      ...(field.required ? { required: true } : {}),
      ...(defaultStr !== undefined ? { defaultValue: defaultStr } : {}),
      ...(field.enumValues !== undefined ? { enumValues: [...field.enumValues] } : {}),
      ...(enumLabels !== undefined ? { enumLabels } : {}),
      ...(field.format !== undefined ? { format: field.format } : {})
    })
  }
  return out
}

const toSecretRequestItem = (input: {
  readonly requestKey: string
  readonly sessionId: string
  readonly title?: string | undefined
  readonly message: string
  readonly fields: ReadonlyArray<AcpElicitationFieldDescriptor>
  readonly createdAtMs: number
}): SecretRequestItem => {
  const secretFields: Array<SecretRequestField> = input.fields
    .filter((f) => f.type !== "unknown")
    .map((f) => ({
      name: f.name,
      label: f.title ?? f.name,
      ...(f.description !== undefined ? { placeholder: f.description } : {}),
      secret: f.sensitive
    }))

  return {
    id: input.requestKey,
    sessionId: input.sessionId,
    label: input.title ?? secretFields[0]?.label ?? "Credential Required",
    reason: redactProviderSecrets(input.message),
    delivery: "memory",
    ...(secretFields.length > 0 ? { fields: secretFields } : {}),
    status: "pending",
    createdAtMs: input.createdAtMs
  }
}

// ---- Request Parsing ----

const parseScope = (
  rec: Record<string, unknown>
): Effect.Effect<AcpElicitationScope, AcpProtocolError> =>
  Effect.suspend((): Effect.Effect<AcpElicitationScope, AcpProtocolError> => {
    const hasSessionId = typeof rec["sessionId"] === "string" && rec["sessionId"].trim().length > 0
    const hasRequestId =
      typeof rec["requestId"] === "string" ||
      (typeof rec["requestId"] === "number" && Number.isInteger(rec["requestId"]))

    if (hasSessionId && !hasRequestId) {
      const toolCallId =
        typeof rec["toolCallId"] === "string" && rec["toolCallId"].trim().length > 0
          ? rec["toolCallId"]
          : undefined
      return Effect.succeed({
        kind: "session" as const,
        sessionId: rec["sessionId"] as string,
        ...(toolCallId !== undefined ? { toolCallId } : {})
      })
    }
    if (hasRequestId && !hasSessionId) {
      return Effect.succeed({
        kind: "request" as const,
        requestId: rec["requestId"] as AcpRequestId
      })
    }
    if (hasSessionId && hasRequestId) {
      return Effect.fail(
        AcpProtocolError.invalidParams(
          "elicitation/create must specify either 'sessionId' or 'requestId', not both"
        )
      )
    }
    return Effect.fail(
      AcpProtocolError.invalidParams("elicitation/create requires either 'sessionId' or 'requestId'")
    )
  })

// ---- Attachment Factory ----

interface TrackedUrlElicitation {
  readonly elicitationId: string
  readonly requestKey: string
  readonly scope: AcpElicitationScope
  readonly host: string
  readonly completionDeferred: Deferred.Deferred<boolean>
  readonly promptRaceDeferred: Deferred.Deferred<AcpElicitationDecision>
  promptSettled: boolean
}

/**
 * Attaches ACP Elicitation (`elicitation/create` + `elicitation/complete`) handling
 * to an `AcpClient` within the current `Scope`.
 */
export const attachAcpElicitationHandler = (
  client: AcpClient,
  options: AcpElicitationHandlerOptions
): Effect.Effect<AcpElicitationAttachment, never, Scope.Scope> =>
  Effect.gen(function* () {
    const formEnabled = options.form !== false
    const urlEnabled = options.url !== false
    const capability = buildElicitationClientCapability({ form: formEnabled, url: urlEnabled })
    const resolvePendingUrlOnComplete = options.resolvePendingUrlOnComplete !== false
    const getNow = (): number => options.now?.() ?? Date.now()

    const activeUrls = new Map<string, TrackedUrlElicitation>()
    const completedUrls = new Set<string>()

    const emitAudit = (event: AcpElicitationAuditEvent): void => {
      if (!options.onAuditEvent) return
      try {
        options.onAuditEvent(event)
      } catch {
        // Isolate audit observer failures
      }
    }

    const detachNotification = client.rpc.addNotificationListener((notification) => {
      if (notification.method !== CLIENT_METHODS.elicitation_complete) return
      const rec = asRecord(notification.params)
      const elicitationId =
        typeof rec?.["elicitationId"] === "string" ? rec["elicitationId"].trim() : ""
      if (elicitationId.length === 0) return

      // Per ACP Elicitation RFD: MUST ignore unknown or already-completed IDs
      if (completedUrls.has(elicitationId)) return
      const tracked = activeUrls.get(elicitationId)
      if (!tracked) return

      activeUrls.delete(elicitationId)
      completedUrls.add(elicitationId)

      Deferred.doneUnsafe(tracked.completionDeferred, Exit.succeed(true))
      if (resolvePendingUrlOnComplete && !tracked.promptSettled) {
        tracked.promptSettled = true
        Deferred.doneUnsafe(tracked.promptRaceDeferred, Exit.succeed({ action: "accept" }))
      }

      const meta = asRecord(rec?.["_meta"])
      const nowMs = getNow()
      emitAudit({
        phase: "completed",
        mode: "url",
        targetCard: "mcp_elicitation",
        requestKey: tracked.requestKey,
        scope: tracked.scope,
        elicitationId,
        containsSensitiveFields: false,
        host: tracked.host,
        canonicalEvent: buildCanonicalAuditEvent({
          phase: "completed",
          mode: "url",
          targetCard: "mcp_elicitation",
          requestKey: tracked.requestKey,
          elicitationId,
          containsSensitiveFields: false,
          host: tracked.host,
          nowMs
        }),
        timestampMs: nowMs
      })

      if (options.onUrlComplete) {
        try {
          options.onUrlComplete(elicitationId, meta)
        } catch {
          // Isolate callback failures
        }
      }
    })

    const handleCreate = (
      params: unknown,
      rpcCtx: { readonly requestId: AcpRequestId; readonly method: string }
    ): Effect.Effect<unknown, AcpError> =>
      Effect.gen(function* () {
        if (!formEnabled && !urlEnabled) {
          // Per ACP Elicitation RFD: v2 returns -32601 when no elicitation capability is declared; v1 returns -32602
          return yield* Effect.fail(
            client.getProtocolGeneration() === 2
              ? AcpProtocolError.methodNotFound(rpcCtx.method)
              : AcpProtocolError.invalidParams("Client does not support elicitation")
          )
        }

        const rec = asRecord(params)
        if (!rec) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams("elicitation/create params must be an object")
          )
        }

        const mode = typeof rec["mode"] === "string" ? rec["mode"] : ""
        if (mode !== "form" && mode !== "url") {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams(
              `Unsupported or missing elicitation mode '${mode || "<empty>"}'`
            )
          )
        }
        if (mode === "form" && !formEnabled) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams("Form-mode elicitation is not supported by this client")
          )
        }
        if (mode === "url" && !urlEnabled) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams("URL-mode elicitation is not supported by this client")
          )
        }

        const message = typeof rec["message"] === "string" ? rec["message"] : ""
        if (message.trim().length === 0) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams("elicitation/create requires a non-empty 'message'")
          )
        }

        const scope = yield* parseScope(rec)
        const meta = asRecord(rec["_meta"])
        const nowMs = getNow()
        const requestKey = `acp_elicit_${String(rpcCtx.requestId)}_${randomUUID().slice(0, 8)}`

        if (mode === "form") {
          const schema = yield* parseAcpElicitationFormSchema(rec["requestedSchema"])
          const fields = Object.values(schema.properties)
          const sensitiveFieldNames = fields.filter((f) => f.sensitive).map((f) => f.name)
          const sensitiveSet = new Set(sensitiveFieldNames)
          const containsSensitiveFields = sensitiveFieldNames.length > 0
          const targetCard: "mcp_elicitation" | "secret_request" = containsSensitiveFields
            ? "secret_request"
            : "mcp_elicitation"

          const scopeSessionId =
            scope.kind === "session" ? scope.sessionId : `request:${String(scope.requestId)}`

          const descriptor: AcpFormElicitationCardBridge = {
            mode: "form",
            targetCard,
            requestKey,
            scope,
            message,
            ...(schema.title !== undefined ? { title: schema.title } : {}),
            schema,
            fields,
            containsSensitiveFields,
            sensitiveFieldNames,
            ...(targetCard === "secret_request"
              ? {
                  secretRequestCardProps: {
                    item: toSecretRequestItem({
                      requestKey,
                      sessionId: scopeSessionId,
                      title: schema.title,
                      message,
                      fields,
                      createdAtMs: nowMs
                    })
                  }
                }
              : {
                  mcpElicitationCardProps: {
                    requestKey,
                    mode: "form",
                    ...(schema.title !== undefined ? { title: schema.title } : {}),
                    ...(options.serverName !== undefined ? { serverName: options.serverName } : {}),
                    message,
                    fields: [...toMcpElicitationFields(fields)]
                  }
                }),
            ...(meta !== null ? { _meta: meta } : {})
          }

          emitAudit({
            phase: "requested",
            mode: "form",
            targetCard,
            requestKey,
            scope,
            containsSensitiveFields,
            fieldNames: fields.map((f) => f.name),
            canonicalEvent: buildCanonicalAuditEvent({
              phase: "requested",
              mode: "form",
              targetCard,
              requestKey,
              message,
              containsSensitiveFields,
              fieldNames: fields.map((f) => f.name),
              nowMs
            }),
            timestampMs: nowMs
          })

          const decision = yield* options.onElicitation(descriptor)
          const resolvedAtMs = getNow()

          if (decision.action !== "accept") {
            emitAudit({
              phase: "resolved",
              mode: "form",
              targetCard,
              requestKey,
              scope,
              action: decision.action,
              containsSensitiveFields,
              fieldNames: fields.map((f) => f.name),
              canonicalEvent: buildCanonicalAuditEvent({
                phase: "resolved",
                mode: "form",
                targetCard,
                requestKey,
                action: decision.action,
                containsSensitiveFields,
                fieldNames: fields.map((f) => f.name),
                nowMs: resolvedAtMs
              }),
              timestampMs: resolvedAtMs
            })
            return {
              action: decision.action,
              ...(decision._meta !== undefined ? { _meta: decision._meta } : {})
            }
          }

          const validatedContent = yield* validateAcpElicitationFormContent(
            schema,
            decision.content ?? {}
          )
          const redactedContent = redactElicitationContent(validatedContent, sensitiveSet)

          emitAudit({
            phase: "resolved",
            mode: "form",
            targetCard,
            requestKey,
            scope,
            action: "accept",
            containsSensitiveFields,
            fieldNames: fields.map((f) => f.name),
            redactedContent,
            canonicalEvent: buildCanonicalAuditEvent({
              phase: "resolved",
              mode: "form",
              targetCard,
              requestKey,
              action: "accept",
              containsSensitiveFields,
              fieldNames: fields.map((f) => f.name),
              redactedContent,
              nowMs: resolvedAtMs
            }),
            timestampMs: resolvedAtMs
          })

          return {
            action: "accept",
            content: validatedContent,
            ...(decision._meta !== undefined ? { _meta: decision._meta } : {})
          }
        }

        // URL mode
        const elicitationId =
          typeof rec["elicitationId"] === "string" ? rec["elicitationId"].trim() : ""
        if (elicitationId.length === 0) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams("URL-mode elicitation requires a non-empty 'elicitationId'")
          )
        }
        if (activeUrls.has(elicitationId)) {
          return yield* Effect.fail(
            AcpProtocolError.invalidParams(
              `Duplicate outstanding URL elicitationId '${elicitationId}'`
            )
          )
        }

        const safeTarget = yield* validateAcpElicitationUrl(
          typeof rec["url"] === "string" ? rec["url"] : ""
        )
        const toolCallId = scope.kind === "session" ? scope.toolCallId : undefined

        const descriptor: AcpUrlElicitationCardBridge = {
          mode: "url",
          targetCard: "mcp_elicitation",
          requestKey,
          scope,
          elicitationId,
          url: safeTarget.url,
          host: safeTarget.host,
          hasPunycodeWarning: safeTarget.hasPunycodeWarning,
          message,
          ...(toolCallId !== undefined ? { toolCallId } : {}),
          mcpElicitationCardProps: {
            requestKey,
            mode: "url",
            ...(options.serverName !== undefined ? { serverName: options.serverName } : {}),
            message,
            url: safeTarget.url,
            elicitationId
          },
          ...(meta !== null ? { _meta: meta } : {})
        }

        const completionDeferred = yield* Deferred.make<boolean>()
        const promptRaceDeferred = yield* Deferred.make<AcpElicitationDecision>()
        const tracked: TrackedUrlElicitation = {
          elicitationId,
          requestKey,
          scope,
          host: safeTarget.host,
          completionDeferred,
          promptRaceDeferred,
          promptSettled: false
        }
        activeUrls.set(elicitationId, tracked)

        emitAudit({
          phase: "requested",
          mode: "url",
          targetCard: "mcp_elicitation",
          requestKey,
          scope,
          elicitationId,
          containsSensitiveFields: false,
          host: safeTarget.host,
          canonicalEvent: buildCanonicalAuditEvent({
            phase: "requested",
            mode: "url",
            targetCard: "mcp_elicitation",
            requestKey,
            message,
            elicitationId,
            containsSensitiveFields: false,
            host: safeTarget.host,
            nowMs
          }),
          timestampMs: nowMs
        })

        const decision = yield* Effect.raceFirst(
          options.onElicitation(descriptor),
          Deferred.await(promptRaceDeferred)
        ).pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              tracked.promptSettled = true
              activeUrls.delete(elicitationId)
              Deferred.doneUnsafe(completionDeferred, Exit.succeed(false))
            })
          )
        )

        tracked.promptSettled = true
        const resolvedAtMs = getNow()

        if (decision.action !== "accept") {
          activeUrls.delete(elicitationId)
          Deferred.doneUnsafe(completionDeferred, Exit.succeed(false))
        }

        emitAudit({
          phase: "resolved",
          mode: "url",
          targetCard: "mcp_elicitation",
          requestKey,
          scope,
          elicitationId,
          action: decision.action,
          containsSensitiveFields: false,
          host: safeTarget.host,
          canonicalEvent: buildCanonicalAuditEvent({
            phase: "resolved",
            mode: "url",
            targetCard: "mcp_elicitation",
            requestKey,
            elicitationId,
            action: decision.action,
            containsSensitiveFields: false,
            host: safeTarget.host,
            nowMs: resolvedAtMs
          }),
          timestampMs: resolvedAtMs
        })

        // Per ACP Elicitation RFD: URL mode accept omits `content` (out-of-band interaction)
        return {
          action: decision.action,
          ...(decision._meta !== undefined ? { _meta: decision._meta } : {})
        }
      })

    const unregisterCreate = yield* client.registerRequestHandler(
      CLIENT_METHODS.elicitation_create,
      handleCreate
    )
    const unregisterLegacy1 = yield* client.registerRequestHandler("session/elicitation", handleCreate)
    const unregisterLegacy2 = yield* client.registerRequestHandler("_session/elicitation", handleCreate)

    const dispose: Effect.Effect<void> = Effect.sync(() => {
      detachNotification()
      unregisterCreate()
      unregisterLegacy1()
      unregisterLegacy2()
      for (const tracked of activeUrls.values()) {
        tracked.promptSettled = true
        Deferred.doneUnsafe(tracked.completionDeferred, Exit.succeed(false))
        Deferred.doneUnsafe(tracked.promptRaceDeferred, Exit.succeed({ action: "cancel" }))
      }
      activeUrls.clear()
    })

    yield* Effect.addFinalizer(() => dispose)

    return {
      capability,
      awaitUrlCompletion: (elicitationId: string) =>
        Effect.suspend(() => {
          if (completedUrls.has(elicitationId)) return Effect.succeed(true)
          const tracked = activeUrls.get(elicitationId)
          if (!tracked) return Effect.succeed(false)
          return Deferred.await(tracked.completionDeferred)
        }),
      isUrlCompleted: (elicitationId: string) => completedUrls.has(elicitationId),
      listActiveUrlElicitations: () => Array.from(activeUrls.keys()),
      dispose
    }
  })
